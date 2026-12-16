import { supabase } from '../supabaseClient';
import {
  CustomerReturn,
  InventoryTransaction,
  TransactionType,
  Item,
  Purchase,
  Sale,
  StockSummary,
  InventoryLocation,
  ItemCategory,
} from '../types';
import { generateId, stripUndefined, notifyDataChanged } from './dbUtils';
import { escapeLikePattern } from '../utils/customers';
import { reconcileInventoryState, ReconciledStockResult } from '../utils/stockReconciliation';

function buildBarcodeValue(itemId: string) {
  const prefix = itemId.replace(/[^a-zA-Z0-9]/g, '').slice(-4).toUpperCase() || 'ITEM';
  const rand = Math.floor(100000 + Math.random() * 900000);
  return `PRD-${prefix}-${rand}`;
}

async function fetchAllOrgRows<T>(
  table: string,
  orgId: string,
  orderBy?: { column: string; ascending?: boolean }
): Promise<T[]> {
  const pageSize = 1000;
  const rows: T[] = [];
  let offset = 0;
  const pattern = escapeLikePattern(orgId);

  while (true) {
    let query = supabase
      .from(table)
      .select('*')
      .ilike('orgId', pattern);

    if (orderBy) {
      query = query.order(orderBy.column, { ascending: orderBy.ascending ?? true });
    }
    query = query.order('id', { ascending: true }).range(offset, offset + pageSize - 1);

    const { data, error } = await query;
    if (error) {
      console.error(`Error fetching ${table}:`, error);
      throw new Error(error.message);
    }

    const batch = (data || []) as T[];
    if (batch.length === 0) break;
    rows.push(...batch);
    if (batch.length < pageSize) break;
    offset += batch.length;
  }

  return rows;
}

export interface ReconciledInventorySnapshot extends ReconciledStockResult {
  rawItems: Item[];
  locations: InventoryLocation[];
  purchases: Purchase[];
  sales: Sale[];
  customerReturns: CustomerReturn[];
  transactions: InventoryTransaction[];
}

const pendingSnapshots = new Map<string, Promise<ReconciledInventorySnapshot>>();

export const inventoryService = {
  /**
   * Fetches the full inventory ledger for an organization and derives exact,
   * real-time stock totals per item and per location.
   */
  async getReconciledInventorySnapshot(orgId: string): Promise<ReconciledInventorySnapshot> {
    const cacheKey = orgId.toLowerCase();
    const existingPending = pendingSnapshots.get(cacheKey);
    if (existingPending) {
      return existingPending;
    }

    const promise = (async () => {
      const [
        rawItems,
        locations,
        purchases,
        sales,
        customerReturns,
        transactions,
        stockSummaries,
      ] = await Promise.all([
        fetchAllOrgRows<Item>('items', orgId, { column: 'name', ascending: true }),
        fetchAllOrgRows<InventoryLocation>('locations', orgId, { column: 'name', ascending: true }),
        fetchAllOrgRows<Purchase>('purchases', orgId, { column: 'timestamp', ascending: false }),
        fetchAllOrgRows<Sale>('sales', orgId, { column: 'timestamp', ascending: false }),
        fetchAllOrgRows<CustomerReturn>('customer_returns', orgId, { column: 'timestamp', ascending: false }),
        fetchAllOrgRows<InventoryTransaction>('transactions', orgId, { column: 'timestamp', ascending: false }),
        fetchAllOrgRows<StockSummary>('stock_summaries', orgId),
      ]);

      const reconciled = reconcileInventoryState({
        items: rawItems,
        purchases,
        sales,
        customerReturns,
        transactions,
        stockSummaries,
        locations,
      });

      return {
        ...reconciled,
        rawItems,
        locations,
        purchases,
        sales,
        customerReturns,
        transactions,
      };
    })();

    pendingSnapshots.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      pendingSnapshots.delete(cacheKey);
    }
  },

  /**
   * Reconciles `items.currentStock` and `stock_summaries.quantity` in Supabase
   * against the derived real-time balance from purchases, sales, returns, and transactions.
   */
  async reconcileOrgStock(
    orgId: string,
    options?: { itemIds?: string[]; emitEvents?: boolean }
  ): Promise<ReconciledInventorySnapshot> {
    const snapshot = await this.getReconciledInventorySnapshot(orgId);
    const targetItemSet = options?.itemIds?.length ? new Set(options.itemIds) : null;

    const itemIdsToUpdate = snapshot.mismatchedItemIds.filter(
      (id) => !targetItemSet || targetItemSet.has(id)
    );

    if (itemIdsToUpdate.length > 0) {
      await Promise.all(
        itemIdsToUpdate.map(async (itemId) => {
          const nextStock = snapshot.stockByItem.get(itemId) ?? 0;
          const { error } = await supabase
            .from('items')
            .update({ currentStock: nextStock })
            .eq('id', itemId)
            .ilike('orgId', escapeLikePattern(orgId));

          if (error) {
            console.error(`Error reconciling item ${itemId} stock:`, error);
            throw new Error(error.message);
          }
        })
      );
    }

    const mismatchedKeySet = new Set(snapshot.mismatchedSummaryKeys);
    const summariesToUpsert = snapshot.stockSummaries.filter((summary) => {
      if (!mismatchedKeySet.has(summary.id)) return false;
      if (targetItemSet && !targetItemSet.has(summary.itemId)) return false;
      return true;
    });

    if (summariesToUpsert.length > 0) {
      const payload = summariesToUpsert.map((summary) => ({
        id: summary.id,
        orgId: summary.orgId || orgId,
        itemId: summary.itemId,
        locationId: summary.locationId,
        quantity: summary.quantity,
      }));

      const { error } = await supabase.from('stock_summaries').upsert(payload);
      if (error) {
        console.error('Error reconciling stock_summaries:', error);
        throw new Error(error.message);
      }
    }

    if (options?.emitEvents && (itemIdsToUpdate.length > 0 || summariesToUpsert.length > 0)) {
      notifyDataChanged('items', orgId, 'recalculate');
      notifyDataChanged('stock_summaries', orgId, 'recalculate');
    }

    return snapshot;
  },

  /**
   * Core Transaction Engine
   * Handles all stock movements and ensures item currentStock and location-wise stock are reconciled.
   */
  async createTransaction(
    orgId: string,
    userId: string,
    params: {
      itemId: string;
      type: TransactionType;
      quantity: number;
      sourceLocationId?: string;
      destinationLocationId?: string;
      unitCost?: number;
      unitSellPrice?: number;
      referenceId?: string;
      notes?: string;
    }
  ): Promise<InventoryTransaction> {
    if (!params.itemId) {
      throw new Error('Item is required');
    }
    if (!Number.isFinite(params.quantity) || params.quantity <= 0) {
      throw new Error('Quantity must be greater than zero');
    }

    // 1. Fetch reconciled snapshot so validation uses real-time stock
    const snapshot = await this.getReconciledInventorySnapshot(orgId);
    const itemData = snapshot.items.find((entry) => entry.id === params.itemId);
    if (!itemData) {
      throw new Error('Item not found');
    }

    let stockChange = 0;
    let sourceDelta = 0;
    let destinationDelta = 0;

    switch (params.type) {
      case 'PURCHASE_IN':
      case 'ADJUSTMENT_IN':
      case 'CUSTOMER_RETURN':
        stockChange = params.quantity;
        destinationDelta = params.quantity;
        break;
      case 'SALE_OUT':
      case 'ADJUSTMENT_OUT':
      case 'DAMAGE_OUT':
        stockChange = -params.quantity;
        sourceDelta = -params.quantity;
        break;
      case 'TRANSFER':
      case 'TRUCK_ASSIGNMENT':
      case 'TRUCK_RETURN':
        stockChange = 0;
        sourceDelta = -params.quantity;
        destinationDelta = params.quantity;
        break;
    }

    if (sourceDelta !== 0 && !params.sourceLocationId) {
      throw new Error('A source location is required for this stock movement');
    }
    if (destinationDelta !== 0 && !params.destinationLocationId) {
      throw new Error('A destination location is required for this stock movement');
    }
    if (
      params.sourceLocationId &&
      params.destinationLocationId &&
      params.sourceLocationId === params.destinationLocationId &&
      sourceDelta !== 0 &&
      destinationDelta !== 0
    ) {
      throw new Error('Source and destination locations must be different');
    }

    // Guard against negative total stock (unless adjustment)
    if (params.type !== 'ADJUSTMENT_IN' && params.type !== 'ADJUSTMENT_OUT') {
      if ((itemData.currentStock || 0) + stockChange < 0) {
        throw new Error('Insufficient stock for this operation');
      }
    }

    // Check location stock if taking from a source location (unless adjustment out)
    if (sourceDelta < 0 && params.sourceLocationId && params.type !== 'ADJUSTMENT_OUT') {
      const sourceStock =
        snapshot.stockByItemLocation.get(params.itemId)?.get(params.sourceLocationId) ?? 0;
      if (sourceStock < params.quantity) {
        throw new Error(`Insufficient stock at the selected source location. Available: ${sourceStock}`);
      }
    }

    // Create transaction record
    const newTransactionId = generateId();
    const transactionData: InventoryTransaction = stripUndefined({
      id: newTransactionId,
      orgId,
      itemId: params.itemId,
      type: params.type,
      sourceLocationId: params.sourceLocationId,
      destinationLocationId: params.destinationLocationId,
      quantity: params.quantity,
      unitCost: params.unitCost,
      unitSellPrice: params.unitSellPrice,
      referenceId: params.referenceId,
      userId,
      timestamp: Date.now(),
      notes: params.notes,
      status: 'completed',
    });

    const { error: transInsertError } = await supabase
      .from('transactions')
      .insert(transactionData);

    if (transInsertError) {
      console.error('Error inserting inventory transaction:', transInsertError);
      throw new Error(transInsertError.message);
    }

    // Reconcile persisted currentStock & stock_summaries for this item
    await this.reconcileOrgStock(orgId, { itemIds: [params.itemId] });

    notifyDataChanged('transactions', orgId, 'insert');
    notifyDataChanged('items', orgId, 'update');
    notifyDataChanged('stock_summaries', orgId, 'update');

    return transactionData;
  },

  async getStockByLocation(orgId: string, locationId: string): Promise<StockSummary[]> {
    const snapshot = await this.getReconciledInventorySnapshot(orgId);
    return snapshot.stockSummaries.filter((s) => s.locationId === locationId);
  },

  async getStockSummary(orgId: string, itemId: string, locationId: string): Promise<StockSummary | undefined> {
    const snapshot = await this.getReconciledInventorySnapshot(orgId);
    return snapshot.stockSummaries.find(
      (s) => s.itemId === itemId && s.locationId === locationId
    );
  },

  async getTransactions(orgId: string, limitCount?: number): Promise<InventoryTransaction[]> {
    if (typeof limitCount === 'number' && limitCount > 0) {
      const { data, error } = await supabase
        .from('transactions')
        .select('*')
        .ilike('orgId', escapeLikePattern(orgId))
        .order('timestamp', { ascending: false })
        .limit(limitCount);

      if (error) {
        console.error('Error fetching transactions:', error);
        throw new Error(error.message);
      }
      return (data || []) as InventoryTransaction[];
    }

    return fetchAllOrgRows<InventoryTransaction>('transactions', orgId, {
      column: 'timestamp',
      ascending: false,
    });
  },

  async getItems(orgId: string, options?: { includeDeleted?: boolean }): Promise<Item[]> {
    const snapshot = await this.getReconciledInventorySnapshot(orgId);
    const list = options?.includeDeleted
      ? snapshot.items
      : snapshot.items.filter((item) => !item.isDeleted);
    return [...list].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  },

  async getLocations(orgId: string): Promise<InventoryLocation[]> {
    const { data, error } = await supabase
      .from('locations')
      .select('*')
      .ilike('orgId', escapeLikePattern(orgId))
      .order('name');

    if (error) {
      console.error('Error fetching locations:', error);
      throw new Error(error.message);
    }
    return (data || []) as InventoryLocation[];
  },

  async getCategories(orgId: string): Promise<ItemCategory[]> {
    const { data, error } = await supabase
      .from('categories')
      .select('*')
      .ilike('orgId', escapeLikePattern(orgId))
      .order('name');

    if (error) {
      console.error('Error fetching categories:', error);
      throw new Error(error.message);
    }
    return (data || []) as ItemCategory[];
  },

  async createItem(
    orgId: string,
    item: Partial<Item>,
    options?: { autoGenerateBarcode?: boolean; userId?: string }
  ): Promise<Item> {
    const newId = generateId();
    let barcode = item.barcode;
    if (!barcode && options?.autoGenerateBarcode) {
      barcode = buildBarcodeValue(newId);
    }

    if (barcode) {
      let attempts = 0;
      let { data: existingBarcode } = await supabase
        .from('barcode_registry')
        .select('*')
        .eq('barcode', barcode)
        .maybeSingle();

      while (existingBarcode && options?.autoGenerateBarcode && attempts < 5) {
        barcode = buildBarcodeValue(newId);
        const res = await supabase
          .from('barcode_registry')
          .select('*')
          .eq('barcode', barcode)
          .maybeSingle();
        existingBarcode = res.data;
        attempts += 1;
      }

      if (existingBarcode) {
        throw new Error('Barcode already exists. Please try again.');
      }

      await supabase.from('barcode_registry').insert({
        barcode,
        orgId,
        itemId: newId,
        createdAt: Date.now(),
      });
    }

    const initialStock = Number(item.currentStock) || 0;
    const newItem = stripUndefined({
      ...item,
      id: newId,
      orgId,
      barcode,
      currentStock: initialStock,
      createdAt: Date.now(),
      isActive: true,
      isDeleted: false,
    }) as Item;

    const { error: insertError } = await supabase
      .from('items')
      .insert(newItem);

    if (insertError) {
      console.error('Error creating item:', insertError);
      throw new Error(insertError.message);
    }

    if (initialStock > 0) {
      const locations = await this.getLocations(orgId);
      const defaultLoc =
        locations.find((loc) => loc.isDefault || loc.type === 'warehouse') || locations[0];
      if (defaultLoc) {
        await this.createTransaction(orgId, options?.userId || 'system', {
          itemId: newId,
          type: 'ADJUSTMENT_IN',
          quantity: initialStock,
          destinationLocationId: defaultLoc.id,
          notes: `Opening stock for ${newItem.name}`,
        });
      }
    }

    notifyDataChanged('items', orgId, 'insert');

    return {
      ...newItem,
      barcode,
    };
  },

  async updateItem(orgId: string, itemId: string, item: Partial<Item>): Promise<void> {
    const updates = stripUndefined(item);
    // Prevent arbitrary manual overwrites of currentStock bypassing the ledger
    delete updates.currentStock;

    // Fetch existing item
    const { data: existingItem, error: fetchError } = await supabase
      .from('items')
      .select('*')
      .eq('id', itemId)
      .eq('orgId', orgId)
      .maybeSingle();

    if (fetchError || !existingItem) {
      throw new Error('Item not found');
    }

    const nextBarcode = updates.barcode;
    if (nextBarcode && nextBarcode !== existingItem.barcode) {
      const { data: nextBarcodeRecord } = await supabase
        .from('barcode_registry')
        .select('*')
        .eq('barcode', nextBarcode)
        .maybeSingle();

      if (nextBarcodeRecord && nextBarcodeRecord.itemId !== itemId) {
        throw new Error('Barcode already exists. Please try again.');
      }

      if (existingItem.barcode) {
        await supabase
          .from('barcode_registry')
          .delete()
          .eq('barcode', existingItem.barcode);
      }

      await supabase.from('barcode_registry').upsert({
        barcode: nextBarcode,
        orgId,
        itemId,
        createdAt: Date.now(),
      });
    }

    const { error: updateError } = await supabase
      .from('items')
      .update(updates)
      .eq('id', itemId)
      .eq('orgId', orgId);

    if (updateError) {
      console.error('Error updating item:', updateError);
      throw new Error(updateError.message);
    }

    notifyDataChanged('items', orgId, 'update');
  },

  async deleteItem(orgId: string, itemId: string): Promise<void> {
    const { data: item, error: fetchError } = await supabase
      .from('items')
      .select('*')
      .eq('id', itemId)
      .eq('orgId', orgId)
      .maybeSingle();

    if (fetchError || !item) {
      throw new Error('Item not found');
    }

    const { error: updateError } = await supabase
      .from('items')
      .update({
        isDeleted: true,
        isActive: false,
        deletedAt: Date.now(),
      })
      .eq('id', itemId)
      .eq('orgId', orgId);

    if (updateError) {
      console.error('Error soft-deleting item:', updateError);
      throw new Error(updateError.message);
    }

    if (item.barcode) {
      await supabase
        .from('barcode_registry')
        .delete()
        .eq('barcode', item.barcode);
    }

    notifyDataChanged('items', orgId, 'delete');
  },

  async adjustItemStock(
    orgId: string,
    userId: string,
    params: {
      itemId: string;
      locationId: string;
      quantity: number;
      mode: 'add' | 'remove';
      notes?: string;
    }
  ): Promise<InventoryTransaction> {
    return this.createTransaction(orgId, userId, {
      itemId: params.itemId,
      type: params.mode === 'add' ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
      quantity: params.quantity,
      sourceLocationId: params.mode === 'remove' ? params.locationId : undefined,
      destinationLocationId: params.mode === 'add' ? params.locationId : undefined,
      notes: params.notes,
    });
  },

  async createCategory(orgId: string, name: string, description?: string): Promise<ItemCategory> {
    const id = generateId();
    const newCat = stripUndefined({
      id,
      orgId,
      name,
      description,
    }) as ItemCategory;

    const { error } = await supabase
      .from('categories')
      .insert(newCat);

    if (error) {
      console.error('Error creating category:', error);
      throw new Error(error.message);
    }
    notifyDataChanged('categories', orgId, 'insert');
    return newCat;
  },

  async createLocation(
    orgId: string,
    location: {
      name: string;
      type: InventoryLocation['type'];
      isDefault?: boolean;
    }
  ): Promise<InventoryLocation> {
    const id = generateId();
    const newLocation = stripUndefined({
      id,
      orgId,
      name: location.name,
      type: location.type,
      isDefault: location.isDefault ?? false,
    }) as InventoryLocation;

    const { error } = await supabase
      .from('locations')
      .insert(newLocation);

    if (error) {
      console.error('Error creating location:', error);
      throw new Error(error.message);
    }
    notifyDataChanged('locations', orgId, 'insert');
    return newLocation;
  },

  async updateLocation(
    orgId: string,
    locationId: string,
    location: Partial<InventoryLocation>
  ): Promise<void> {
    const { error } = await supabase
      .from('locations')
      .update(stripUndefined(location))
      .eq('id', locationId)
      .eq('orgId', orgId);

    if (error) {
      console.error('Error updating location:', error);
      throw new Error(error.message);
    }
    notifyDataChanged('locations', orgId, 'update');
  },
};
