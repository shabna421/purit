import {
  CustomerReturn,
  InventoryLocation,
  InventoryTransaction,
  Item,
  Purchase,
  Sale,
  StockSummary,
} from '../types';
import { getValidUniqueSales } from './salesMetrics';

export interface StockReconciliationInput {
  items: Item[];
  purchases: Purchase[];
  sales: Sale[];
  customerReturns: CustomerReturn[];
  transactions: InventoryTransaction[];
  stockSummaries?: StockSummary[];
  locations?: InventoryLocation[];
}

export interface ReconciledStockResult {
  items: Item[];
  stockByItem: Map<string, number>;
  stockByItemLocation: Map<string, Map<string, number>>;
  stockSummaries: Array<StockSummary & { id: string; orgId: string }>;
  mismatchedItemIds: string[];
  mismatchedSummaryKeys: string[];
}

function roundQuantity(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
}

function resolveDefaultLocationId(locations?: InventoryLocation[]): string {
  if (!locations || locations.length === 0) return '';
  return (
    locations.find((loc) => loc.isDefault || loc.type === 'warehouse')?.id ||
    locations[0]?.id ||
    ''
  );
}

function addToMap(map: Map<string, number>, key: string, delta: number) {
  if (!key || !Number.isFinite(delta) || delta === 0) return;
  map.set(key, roundQuantity((map.get(key) || 0) + delta));
}

function addToLocationMap(
  map: Map<string, Map<string, number>>,
  itemId: string,
  locationId: string,
  delta: number
) {
  if (!itemId || !locationId || !Number.isFinite(delta) || delta === 0) return;
  let locMap = map.get(itemId);
  if (!locMap) {
    locMap = new Map<string, number>();
    map.set(itemId, locMap);
  }
  locMap.set(locationId, roundQuantity((locMap.get(locationId) || 0) + delta));
}

/**
 * Dynamically derives real-time item stock and location-wise stock balances from
 * cumulative stock-in sources (Purchases, Adjustments In, Customer Returns)
 * minus cumulative stock-out sources (Active Sales, Adjustments Out, Damages Out)
 * plus inter-location transfers (Transfer, Truck Assignment, Truck Return).
 *
 * Uses `sales` (via `getValidUniqueSales`) as the authoritative source for sold
 * quantities so failed/partial `SALE_OUT` transactions or orphan rows cannot
 * cause missing deductions or double-counting.
 */
export function reconcileInventoryState(
  input: StockReconciliationInput
): ReconciledStockResult {
  const defaultLocationId = resolveDefaultLocationId(input.locations);
  const stockByItem = new Map<string, number>();
  const stockByItemLocation = new Map<string, Map<string, number>>();

  // Initialize every known item at 0
  for (const item of input.items || []) {
    if (item?.id && !stockByItem.has(item.id)) {
      stockByItem.set(item.id, 0);
    }
  }

  // 1. Purchases (Stock In)
  const seenPurchaseIds = new Set<string>();
  for (const purchase of input.purchases || []) {
    if (!purchase) continue;
    const status = String(purchase.status || '').trim().toLowerCase();
    if (status === 'cancelled' || status === 'canceled' || status === 'void') {
      continue;
    }
    if (purchase.id) {
      if (seenPurchaseIds.has(purchase.id)) continue;
      seenPurchaseIds.add(purchase.id);
    }
    const locId = purchase.locationId || defaultLocationId;
    for (const line of purchase.items || []) {
      const qty = Number(line?.quantity) || 0;
      if (!line?.itemId || qty <= 0) continue;
      addToMap(stockByItem, line.itemId, qty);
      addToLocationMap(stockByItemLocation, line.itemId, locId, qty);
    }
  }

  // 2. Customer Returns (Stock In)
  const seenReturnIds = new Set<string>();
  for (const ret of input.customerReturns || []) {
    if (!ret) continue;
    if (ret.id) {
      if (seenReturnIds.has(ret.id)) continue;
      seenReturnIds.add(ret.id);
    }
    const locId = ret.locationId || defaultLocationId;
    for (const line of ret.items || []) {
      const qty = Number(line?.quantity) || 0;
      if (!line?.itemId || qty <= 0) continue;
      addToMap(stockByItem, line.itemId, qty);
      addToLocationMap(stockByItemLocation, line.itemId, locId, qty);
    }
  }

  // 3. Valid Active Sales (Stock Out)
  const validSales = getValidUniqueSales(input.sales || []);
  for (const sale of validSales) {
    const locId = sale.locationId || defaultLocationId;
    for (const line of sale.items || []) {
      const qty = Number(line?.quantity) || 0;
      if (!line?.itemId || qty <= 0) continue;
      addToMap(stockByItem, line.itemId, -qty);
      addToLocationMap(stockByItemLocation, line.itemId, locId, -qty);
    }
  }

  // 4. Inventory Transactions (Adjustments, Damages, Transfers, plus unlinked Purchase/Return txs)
  const seenTxIds = new Set<string>();
  for (const tx of input.transactions || []) {
    if (!tx || !tx.itemId) continue;
    if (tx.id) {
      if (seenTxIds.has(tx.id)) continue;
      seenTxIds.add(tx.id);
    }
    const status = String(tx.status || 'completed').trim().toLowerCase();
    if (status === 'cancelled' || status === 'canceled' || status === 'void') {
      continue;
    }

    const qty = Number(tx.quantity) || 0;
    if (qty <= 0) continue;

    switch (tx.type) {
      case 'ADJUSTMENT_IN': {
        const destLoc = tx.destinationLocationId || defaultLocationId;
        addToMap(stockByItem, tx.itemId, qty);
        addToLocationMap(stockByItemLocation, tx.itemId, destLoc, qty);
        break;
      }
      case 'ADJUSTMENT_OUT':
      case 'DAMAGE_OUT': {
        const srcLoc = tx.sourceLocationId || defaultLocationId;
        addToMap(stockByItem, tx.itemId, -qty);
        addToLocationMap(stockByItemLocation, tx.itemId, srcLoc, -qty);
        break;
      }
      case 'PURCHASE_IN': {
        // Only count if not already accounted for via `purchases` table
        if (!tx.referenceId || !seenPurchaseIds.has(tx.referenceId)) {
          const destLoc = tx.destinationLocationId || defaultLocationId;
          addToMap(stockByItem, tx.itemId, qty);
          addToLocationMap(stockByItemLocation, tx.itemId, destLoc, qty);
        }
        break;
      }
      case 'CUSTOMER_RETURN': {
        // Only count if not already accounted for via `customer_returns` table
        if (!tx.referenceId || !seenReturnIds.has(tx.referenceId)) {
          const destLoc = tx.destinationLocationId || defaultLocationId;
          addToMap(stockByItem, tx.itemId, qty);
          addToLocationMap(stockByItemLocation, tx.itemId, destLoc, qty);
        }
        break;
      }
      case 'TRANSFER':
      case 'TRUCK_ASSIGNMENT':
      case 'TRUCK_RETURN': {
        if (tx.sourceLocationId) {
          addToLocationMap(stockByItemLocation, tx.itemId, tx.sourceLocationId, -qty);
        }
        if (tx.destinationLocationId) {
          addToLocationMap(stockByItemLocation, tx.itemId, tx.destinationLocationId, qty);
        }
        break;
      }
      case 'SALE_OUT':
      default:
        // `SALE_OUT` is derived directly from `sales` above to prevent missing/orphan drift
        break;
    }
  }

  // Build reconciled items list and detect DB drift
  const mismatchedItemIds: string[] = [];
  const itemsById = new Map<string, Item>();
  const reconciledItems = (input.items || []).map((item) => {
    const derived = roundQuantity(stockByItem.get(item.id) ?? 0);
    itemsById.set(item.id, item);
    if (roundQuantity(Number(item.currentStock) || 0) !== derived) {
      mismatchedItemIds.push(item.id);
    }
    return {
      ...item,
      currentStock: derived,
    };
  });

  // Build reconciled stock_summaries list and detect DB drift
  const existingSummaryMap = new Map<string, StockSummary & { orgId?: string }>();
  const keyMetaMap = new Map<string, { itemId: string; locationId: string }>();
  for (const s of input.stockSummaries || []) {
    if (!s?.itemId || !s?.locationId) continue;
    const key = `${s.itemId}_${s.locationId}`;
    existingSummaryMap.set(key, s as StockSummary & { orgId?: string });
    keyMetaMap.set(key, { itemId: s.itemId, locationId: s.locationId });
  }

  for (const [itemId, locMap] of stockByItemLocation.entries()) {
    for (const locationId of locMap.keys()) {
      const key = `${itemId}_${locationId}`;
      if (!keyMetaMap.has(key)) {
        keyMetaMap.set(key, { itemId, locationId });
      }
    }
  }

  const mismatchedSummaryKeys: string[] = [];
  const reconciledSummaries: Array<StockSummary & { id: string; orgId: string }> = [];

  for (const [key, meta] of keyMetaMap.entries()) {
    const existing = existingSummaryMap.get(key);
    const { itemId, locationId } = meta;

    const derivedQty = roundQuantity(stockByItemLocation.get(itemId)?.get(locationId) ?? 0);
    const itemOrgId = existing?.orgId || itemsById.get(itemId)?.orgId || '';

    if (
      existing === undefined ||
      roundQuantity(Number(existing.quantity) || 0) !== derivedQty
    ) {
      mismatchedSummaryKeys.push(key);
    }

    reconciledSummaries.push({
      id: key,
      orgId: itemOrgId,
      itemId,
      locationId,
      quantity: derivedQty,
    });
  }

  return {
    items: reconciledItems,
    stockByItem,
    stockByItemLocation,
    stockSummaries: reconciledSummaries,
    mismatchedItemIds,
    mismatchedSummaryKeys,
  };
}
