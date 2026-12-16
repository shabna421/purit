import { supabase } from '../supabaseClient';
import {
  Customer,
  Sale,
  InventoryTransaction,
  PaymentRecord,
  CustomerReturn,
  ReturnLine,
  CashLedgerTransaction,
  Item,
  InventoryLocation,
} from '../types';
import { isValidQuantityForUnit } from '../utils/quantity';
import {
  cacheKnownCustomerNames,
  clearDeletedCustomerCaches,
  escapeLikePattern,
  sortCustomersNewestFirst,
  syncDispenserCustomerNames,
  syncLinkedCircleRestaurantRecord,
  unlinkDeletedCircleRestaurantRecord,
} from '../utils/customers';
import { generateId, stripUndefined, notifyDataChanged } from './dbUtils';
import { orgService } from './orgService';
import { inventoryService } from './inventoryService';
import {
  getSaleHistoryTimestampMs,
  isSaleMatchingCustomer,
  SaleLike,
} from '../utils/lastSoldPrice';

export interface RealtimeInvoiceSnapshot {
  sale: Sale;
  customer: Customer | null;
  items: Item[];
  locations: InventoryLocation[];
  location: InventoryLocation | null;
  paymentRecords: PaymentRecord[];
  totalAmount: number;
  paidAmount: number;
  dueAmount: number;
  oldDueAmount: number;
  currentBillDueAmount: number;
  totalOutstanding: number;
  grandTotalPayable: number;
  paidStatus: 'PAID' | 'PARTIALLY PAID' | 'UNPAID';
}

function normalizeSaleLines(items: Sale['items']) {
  return items
    .filter((line) => line.itemId)
    .map((line) => {
      const quantity = Number(line.quantity) || 0;
      const unitPrice = Number(line.unitPrice) || 0;

      return {
        itemId: line.itemId,
        quantity,
        unitPrice,
        subtotal: quantity * unitPrice,
      };
    })
    .filter((line) => line.quantity > 0);
}

function roundCurrencyAmount(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function getCashAmountForSale(paymentType: Sale['paymentType'], totalAmount: number, paidAmount: number) {
  if (paymentType !== 'cash') return 0;
  return roundCurrencyAmount(Math.min(Math.max(paidAmount, 0), totalAmount));
}

export const saleService = {
  async getCustomers(orgId: string): Promise<Customer[]> {
    const { data, error } = await supabase
      .from('customers')
      .select('*')
      .ilike('orgId', escapeLikePattern(orgId));

    if (error) {
      console.error('Error fetching customers:', error);
      throw new Error(error.message);
    }
    const sorted = sortCustomersNewestFirst((data || []) as Customer[], { reverseInput: true });
    cacheKnownCustomerNames(orgId, sorted);
    return sorted;
  },

  async getCustomer(orgId: string, customerId: string): Promise<Customer | null> {
    const { data, error } = await supabase
      .from('customers')
      .select('*')
      .eq('id', customerId)
      .ilike('orgId', escapeLikePattern(orgId))
      .maybeSingle();

    if (error) {
      console.error('Error fetching customer:', error);
      throw new Error(error.message);
    }
    return data as Customer | null;
  },

  async getCustomerPaymentRecords(orgId: string, customerId: string): Promise<PaymentRecord[]> {
    const { data, error } = await supabase
      .from('payments')
      .select('*')
      .eq('orgId', orgId)
      .eq('entityType', 'customer')
      .eq('entityId', customerId)
      .order('timestamp', { ascending: false });

    if (error) {
      console.error('Error fetching customer payment records:', error);
      throw new Error(error.message);
    }
    return (data || []) as PaymentRecord[];
  },

  async createCustomer(orgId: string, customerData: Partial<Customer>): Promise<Customer> {
    const newId = generateId();
    const newCustomer: Customer = stripUndefined({
      ...customerData,
      id: newId,
      orgId,
      balance: customerData.balance || 0,
    }) as Customer;

    const { error } = await supabase
      .from('customers')
      .insert(newCustomer);

    if (error) {
      console.error('Error creating customer:', error);
      throw new Error(error.message);
    }
    cacheKnownCustomerNames(orgId, [newCustomer]);
    notifyDataChanged('customers', orgId, 'insert');
    return newCustomer;
  },

  async createSale(orgId: string, saleData: Omit<Sale, 'id' | 'timestamp' | 'taxAmount'>): Promise<Sale> {
    const normalizedLines = normalizeSaleLines(saleData.items || []);
    if (normalizedLines.length === 0) {
      throw new Error('Add at least one item to the sale');
    }
    if (!saleData.locationId) {
      throw new Error('Location is required');
    }

    // 1. Fetch customer, org, and reconciled inventory snapshot BEFORE any DB writes
    const [customerRes, orgRes, snapshot] = await Promise.all([
      supabase.from('customers').select('*').eq('id', saleData.customerId).ilike('orgId', escapeLikePattern(orgId)).maybeSingle(),
      supabase.from('organizations').select('*').eq('id', orgId).maybeSingle(),
      inventoryService.getReconciledInventorySnapshot(orgId),
    ]);

    if (customerRes.error || !customerRes.data) throw new Error('Customer not found');
    if (orgRes.error || !orgRes.data) throw new Error('Organization not found');

    const customer = customerRes.data;
    const orgData = orgRes.data;

    // 2. Validate every item and aggregate quantities per itemId BEFORE writing anything
    const itemsById = new Map(snapshot.items.map((entry) => [entry.id, entry]));
    const requestedQtyByItem = new Map<string, number>();

    for (const line of normalizedLines) {
      const item = itemsById.get(line.itemId);
      if (!item || item.isDeleted) {
        throw new Error(`Item ${line.itemId} not found`);
      }
      if (!isValidQuantityForUnit(line.quantity, item.unit)) {
        throw new Error(
          `Quantity for ${item.name || line.itemId} must be a valid ${item.unit || 'item'} amount`
        );
      }
      requestedQtyByItem.set(line.itemId, (requestedQtyByItem.get(line.itemId) || 0) + line.quantity);
    }

    for (const [itemId, totalQty] of requestedQtyByItem.entries()) {
      const item = itemsById.get(itemId)!;
      const currentLocStock = snapshot.stockByItemLocation.get(itemId)?.get(saleData.locationId) ?? 0;
      if (totalQty > currentLocStock) {
        throw new Error(`Insufficient stock for ${item.name || itemId} at the selected location`);
      }
    }

    const isGstBill = saleData.isGstBill || false;
    const saleSubtotal = roundCurrencyAmount(saleData.totalAmount);
    const settingsTaxRate = orgData?.settings?.taxRate ?? 0;
    const taxAmount = isGstBill ? roundCurrencyAmount((saleSubtotal * settingsTaxRate) / 100) : 0;
    const finalTotal = roundCurrencyAmount(saleSubtotal + taxAmount);
    const normalizedPaidAmount =
      saleData.paymentType === 'cash'
        ? finalTotal
        : roundCurrencyAmount(Math.min(Math.max(0, Number(saleData.paidAmount) || 0), finalTotal));

    const currentBalance = customer.balance || 0;
    const outstandingAmount = roundCurrencyAmount(Math.max(finalTotal - normalizedPaidAmount, 0));

    // 3. Create Sale record
    const saleId = generateId();
    const saleTimestamp = Date.now();
    const sale: Sale = {
      ...saleData,
      items: normalizedLines,
      id: saleId,
      previousDueAmount: Math.max(currentBalance, 0),
      taxAmount,
      totalAmount: finalTotal,
      paidAmount: normalizedPaidAmount,
      timestamp: saleTimestamp,
      isGstBill,
      gstAmount: isGstBill ? taxAmount : 0,
      taxRate: isGstBill ? settingsTaxRate : 0,
    };

    const { error: saleError } = await supabase.from('sales').insert(sale);
    if (saleError) {
      console.error('Error inserting sale:', saleError);
      throw new Error(saleError.message);
    }

    // Save sequential GST bill number in org settings
    if (isGstBill && saleData.gstBillNumber) {
      const nextSettings = {
        ...orgData?.settings,
        lastGstInvoiceNumber: saleData.gstBillNumber,
      };
      await supabase
        .from('organizations')
        .update({ settings: nextSettings })
        .eq('id', orgId);
    }

    // 4. Update Customer Balance if credit
    if (outstandingAmount > 0) {
      const nextBalance = roundCurrencyAmount(currentBalance + outstandingAmount);
      await supabase
        .from('customers')
        .update({ balance: nextBalance })
        .eq('id', saleData.customerId)
        .ilike('orgId', escapeLikePattern(orgId));

      const paymentRecord: PaymentRecord = {
        id: generateId(),
        orgId,
        entityType: 'customer',
        entityId: saleData.customerId,
        amount: outstandingAmount,
        direction: 'sale_due_added',
        balanceAfter: nextBalance,
        paymentMethod: saleData.paymentType === 'cash' ? 'cash' : 'bank',
        referenceId: sale.id,
        timestamp: saleTimestamp,
        userId: saleData.userId,
        notes: saleData.notes || 'Product sale',
      };
      await supabase.from('payments').insert(paymentRecord);
    }

    // 5. Cash ledger entry
    const initialCashAmount = getCashAmountForSale(sale.paymentType, sale.totalAmount, sale.paidAmount);
    if (initialCashAmount > 0) {
      const receiptEntry: CashLedgerTransaction = {
        id: generateId(),
        saleId: sale.id,
        type: 'receipt',
        amount: initialCashAmount,
        timestamp: sale.timestamp,
        description: `Cash received for sale ${sale.id}`,
      };
      await supabase.from('cash_ledger').insert({
        ...receiptEntry,
        orgId,
      });
    }

    // 6. Insert SALE_OUT inventory transactions and reconcile item/location stock from ledger
    const txRows: InventoryTransaction[] = normalizedLines.map((line) => ({
      id: generateId(),
      orgId,
      itemId: line.itemId,
      type: 'SALE_OUT',
      sourceLocationId: saleData.locationId,
      quantity: line.quantity,
      unitSellPrice: line.unitPrice,
      referenceId: sale.id,
      userId: saleData.userId,
      timestamp: saleTimestamp,
      status: 'completed',
    }));

    const { error: txError } = await supabase.from('transactions').insert(txRows);
    if (txError) {
      console.error('Error inserting sale inventory transactions:', txError);
      throw new Error(txError.message);
    }

    await inventoryService.reconcileOrgStock(orgId, {
      itemIds: Array.from(requestedQtyByItem.keys()),
    });

    notifyDataChanged('sales', orgId, 'insert', sale.id);
    notifyDataChanged('customers', orgId, 'update');
    notifyDataChanged('items', orgId, 'update');
    notifyDataChanged('stock_summaries', orgId, 'update');
    notifyDataChanged('transactions', orgId, 'insert');
    notifyDataChanged('payments', orgId, 'insert');

    return sale;
  },

  async getSale(orgId: string, saleId: string): Promise<Sale | null> {
    const { data, error } = await supabase
      .from('sales')
      .select('*')
      .eq('id', saleId)
      .eq('orgId', orgId)
      .maybeSingle();

    if (error) {
      console.error('Error fetching sale:', error);
      throw new Error(error.message);
    }
    return data as Sale | null;
  },

  async getSales(orgId: string): Promise<Sale[]> {
    const pageSize = 1000;
    const allRows: Sale[] = [];
    let offset = 0;

    while (true) {
      const { data, error } = await supabase
        .from('sales')
        .select('*')
        .ilike('orgId', escapeLikePattern(orgId))
        .order('timestamp', { ascending: false })
        .order('id', { ascending: true })
        .range(offset, offset + pageSize - 1);

      if (error) {
        console.error('Error fetching sales:', error);
        throw new Error(error.message);
      }

      const batch = (data || []) as Sale[];
      if (batch.length === 0) break;
      allRows.push(...batch);
      offset += batch.length;
    }

    return allRows.sort(
      (a, b) =>
        getSaleHistoryTimestampMs(b as SaleLike) - getSaleHistoryTimestampMs(a as SaleLike)
    );
  },

  async getCustomerSales(
    orgId: string,
    customerId: string,
    customerInfo?: { name?: string | null; shopName?: string | null }
  ): Promise<Sale[]> {
    const normalizedCustomerId = customerId.trim();
    const hasExplicitNames = Boolean(
      customerInfo?.name?.trim() || customerInfo?.shopName?.trim()
    );

    if (!normalizedCustomerId && !hasExplicitNames) return [];

    const [allOrgSales, fetchedCustomer] = await Promise.all([
      this.getSales(orgId),
      !hasExplicitNames && normalizedCustomerId
        ? this.getCustomer(orgId, normalizedCustomerId).catch(() => null)
        : Promise.resolve(null),
    ]);

    const customerName = customerInfo?.name ?? fetchedCustomer?.name;
    const customerShopName = customerInfo?.shopName ?? fetchedCustomer?.shopName;

    return allOrgSales.filter((entry) =>
      isSaleMatchingCustomer(
        entry as SaleLike,
        normalizedCustomerId,
        customerName,
        customerShopName
      )
    );
  },

  async getSalePaymentRecords(orgId: string, saleId: string): Promise<PaymentRecord[]> {
    const { data, error } = await supabase
      .from('payments')
      .select('*')
      .eq('orgId', orgId)
      .eq('referenceId', saleId)
      .order('timestamp', { ascending: false });

    if (error) {
      console.error('Error fetching sale payment records:', error);
      throw new Error(error.message);
    }
    return (data || []) as PaymentRecord[];
  },

  async updateCustomer(orgId: string, customerId: string, data: Partial<Customer>): Promise<void> {
    const cleanData = stripUndefined(data);

    const { data: existingCustomer } = await supabase
      .from('customers')
      .select('*')
      .eq('id', customerId)
      .ilike('orgId', escapeLikePattern(orgId))
      .maybeSingle();

    const { error } = await supabase
      .from('customers')
      .update(cleanData)
      .eq('id', customerId)
      .ilike('orgId', escapeLikePattern(orgId));

    if (error) {
      console.error('Error updating customer:', error);
      throw new Error(error.message);
    }

    const updatedCustomer: Customer = {
      ...((existingCustomer as Customer | null) || {
        id: customerId,
        orgId,
        name: '',
        balance: 0,
      }),
      ...cleanData,
    };

    cacheKnownCustomerNames(orgId, [updatedCustomer]);
    syncDispenserCustomerNames(orgId, updatedCustomer, existingCustomer as Customer | null);

    try {
      await syncLinkedCircleRestaurantRecord(existingCustomer as Customer | null, updatedCustomer);
    } catch (syncErr) {
      console.warn('Non-fatal Purit Circle restaurant sync error:', syncErr);
    }

    notifyDataChanged('customers', orgId, 'update');
  },

  async deleteCustomer(orgId: string, customerId: string): Promise<void> {
    const { data: customer, error: fetchErr } = await supabase
      .from('customers')
      .select('*')
      .eq('id', customerId)
      .ilike('orgId', escapeLikePattern(orgId))
      .maybeSingle();

    if (fetchErr) {
      console.error('Error verifying customer before delete:', fetchErr);
      throw new Error(fetchErr.message);
    }

    if (!customer) {
      // Check whether the customer belongs to another org or was already deleted on another device
      const { data: anyOrgRow, error: anyOrgErr } = await supabase
        .from('customers')
        .select('id')
        .eq('id', customerId)
        .maybeSingle();

      if (anyOrgErr) {
        throw new Error(anyOrgErr.message);
      }
      if (anyOrgRow) {
        throw new Error('Customer not found in this organization');
      }

      // Already deleted in cloud DB on another device: clear any stale local cache and sync UI
      clearDeletedCustomerCaches(orgId, { id: customerId });
      notifyDataChanged('customers', orgId, 'delete', customerId);
      return;
    }

    if ((customer.balance || 0) > 0) {
      throw new Error('Customer cannot be deleted while a pending amount exists');
    }

    const targetOrgId = customer.orgId || orgId;
    const orgPattern = escapeLikePattern(orgId);
    const originalCustomerName = (customer.name || customer.shopName || '').trim();

    if (originalCustomerName) {
      cacheKnownCustomerNames(orgId, [{ id: customerId, name: originalCustomerName }]);
      try {
        await orgService.recordDeletedCustomerName(orgId, customerId, originalCustomerName);
      } catch (recordErr) {
        console.warn('Non-fatal error recording deleted customer name:', recordErr);
      }
    }

    // 1. Clean up customer-specific payment ledger sub-records
    const { error: paymentsCleanErr } = await supabase
      .from('payments')
      .delete()
      .eq('entityType', 'customer')
      .eq('entityId', customerId)
      .ilike('orgId', orgPattern);

    if (paymentsCleanErr) {
      console.warn('Error cleaning up customer payment records:', paymentsCleanErr);
    }

    // 2. Unlink any Purit Circle restaurant references if present
    await unlinkDeletedCircleRestaurantRecord(customer as Customer);

    // 3. Delete the customer row and request returning row confirmation from Postgres
    let { data: deletedRows, error: deleteErr } = await supabase
      .from('customers')
      .delete()
      .eq('id', customerId)
      .eq('orgId', targetOrgId)
      .select('id');

    // 4. If a foreign key constraint blocks deletion, clean up linked sub-records and retry
    const isForeignKeyError =
      deleteErr &&
      (deleteErr.code === '23503' ||
        deleteErr.message?.toLowerCase().includes('foreign key'));

    if (isForeignKeyError) {
      const { error: returnsErr } = await supabase
        .from('customer_returns')
        .delete()
        .eq('customerId', customerId)
        .ilike('orgId', orgPattern);

      if (returnsErr) {
        console.warn('Error cleaning up customer returns:', returnsErr);
      }

      const { data: customerSales } = await supabase
        .from('sales')
        .select('id, items')
        .eq('customerId', customerId)
        .ilike('orgId', orgPattern);

      const saleIds = (customerSales || []).map((s: { id: string }) => s.id).filter(Boolean);
      const affectedItemIds = Array.from(
        new Set(
          (customerSales || []).flatMap((s: { items?: Array<{ itemId?: string }> }) =>
            (s.items || []).map((line) => line?.itemId).filter(Boolean) as string[]
          )
        )
      );
      if (saleIds.length > 0) {
        await supabase.from('cash_ledger').delete().in('saleId', saleIds).ilike('orgId', orgPattern);
        await supabase.from('transactions').delete().in('referenceId', saleIds).ilike('orgId', orgPattern);
        await supabase.from('payments').delete().in('referenceId', saleIds).ilike('orgId', orgPattern);
        await supabase.from('sales').delete().in('id', saleIds).ilike('orgId', orgPattern);
        if (affectedItemIds.length > 0) {
          await inventoryService.reconcileOrgStock(targetOrgId, { itemIds: affectedItemIds });
        }
        notifyDataChanged('sales', orgId, 'delete');
        notifyDataChanged('items', orgId, 'update');
        notifyDataChanged('stock_summaries', orgId, 'update');
        notifyDataChanged('transactions', orgId, 'delete');
      }

      const retryRes = await supabase
        .from('customers')
        .delete()
        .eq('id', customerId)
        .eq('orgId', targetOrgId)
        .select('id');

      deletedRows = retryRes.data;
      deleteErr = retryRes.error;
    }

    if (deleteErr) {
      console.error('Error deleting customer:', deleteErr);
      throw new Error(deleteErr.message);
    }

    // 5. Confirm permanent removal from cloud DB (catches silent 0-row deletes caused by RLS/rules)
    if (!deletedRows || deletedRows.length === 0) {
      const { data: stillExists, error: verifyErr } = await supabase
        .from('customers')
        .select('id')
        .eq('id', customerId)
        .maybeSingle();

      if (verifyErr) {
        throw new Error(verifyErr.message);
      }
      if (stillExists) {
        throw new Error('Customer deletion was blocked by database permissions or constraints.');
      }
    }

    // 6. Clear stale localStorage / dispenser caches and broadcast deletion
    clearDeletedCustomerCaches(orgId, customer as Customer);
    notifyDataChanged('customers', orgId, 'delete', customerId);
    notifyDataChanged('payments', orgId, 'delete');
  },

  async getCustomerReturnEligibility(
    orgId: string,
    customerId: string
  ): Promise<Record<string, { sold: number; returned: number; remaining: number }>> {
    const [salesRes, returnsRes] = await Promise.all([
      supabase.from('sales').select('*').eq('orgId', orgId).eq('customerId', customerId),
      supabase.from('customer_returns').select('*').eq('orgId', orgId).eq('customerId', customerId),
    ]);

    const sales = (salesRes.data || []) as Sale[];
    const returns = (returnsRes.data || []) as CustomerReturn[];

    const soldByItem: Record<string, number> = {};
    const returnedByItem: Record<string, number> = {};

    sales.forEach((sale) => {
      (sale.items || []).forEach((line) => {
        soldByItem[line.itemId] = (soldByItem[line.itemId] || 0) + line.quantity;
      });
    });

    returns.forEach((customerReturn) => {
      (customerReturn.items || []).forEach((line) => {
        returnedByItem[line.itemId] = (returnedByItem[line.itemId] || 0) + line.quantity;
      });
    });

    const eligibility: Record<string, { sold: number; returned: number; remaining: number }> = {};
    Object.entries(soldByItem).forEach(([itemId, sold]) => {
      const returned = returnedByItem[itemId] || 0;
      eligibility[itemId] = {
        sold,
        returned,
        remaining: Math.max(sold - returned, 0),
      };
    });

    return eligibility;
  },

  async getCustomerReturns(orgId: string, customerId: string): Promise<CustomerReturn[]> {
    const { data, error } = await supabase
      .from('customer_returns')
      .select('*')
      .eq('orgId', orgId)
      .eq('customerId', customerId)
      .order('timestamp', { ascending: false });

    if (error) {
      console.error('Error fetching customer returns:', error);
      throw new Error(error.message);
    }
    return (data || []) as CustomerReturn[];
  },

  async createCustomerReturn(
    orgId: string,
    userId: string,
    data: {
      customerId: string;
      locationId: string;
      items: ReturnLine[];
      reason: string;
    }
  ): Promise<CustomerReturn> {
    if (!data.locationId) {
      throw new Error('Return location is required');
    }
    const validLines = (data.items || []).filter((line) => line.itemId && Number(line.quantity) > 0);
    if (validLines.length === 0) {
      throw new Error('Add at least one item to return');
    }

    const [eligibility, snapshot, custRes] = await Promise.all([
      this.getCustomerReturnEligibility(orgId, data.customerId),
      inventoryService.getReconciledInventorySnapshot(orgId),
      supabase
        .from('customers')
        .select('*')
        .eq('id', data.customerId)
        .ilike('orgId', escapeLikePattern(orgId))
        .maybeSingle(),
    ]);

    if (custRes.error || !custRes.data) {
      throw new Error('Customer not found');
    }
    const customer = custRes.data;

    const itemsById = new Map(snapshot.items.map((entry) => [entry.id, entry]));
    const returnQtyByItem = new Map<string, number>();
    for (const line of validLines) {
      if (!itemsById.has(line.itemId)) {
        throw new Error(`Item ${line.itemId} not found`);
      }
      returnQtyByItem.set(line.itemId, (returnQtyByItem.get(line.itemId) || 0) + Number(line.quantity));
    }

    for (const [itemId, qty] of returnQtyByItem.entries()) {
      const remaining = eligibility[itemId]?.remaining || 0;
      if (qty > remaining) {
        throw new Error('Return quantity cannot exceed the quantity purchased by this customer');
      }
    }

    const returnId = generateId();
    const returnTimestamp = Date.now();
    const returnRecord: CustomerReturn = {
      id: returnId,
      orgId,
      customerId: data.customerId,
      locationId: data.locationId,
      items: validLines,
      totalAmount: validLines.reduce((sum, line) => sum + line.subtotal, 0),
      reason: data.reason,
      timestamp: returnTimestamp,
      userId,
    };

    const { error: returnInsertErr } = await supabase
      .from('customer_returns')
      .insert(returnRecord);

    if (returnInsertErr) {
      console.error('Error inserting customer return:', returnInsertErr);
      throw new Error(returnInsertErr.message);
    }

    const txRows: InventoryTransaction[] = validLines.map((line) => ({
      id: generateId(),
      orgId,
      itemId: line.itemId,
      type: 'CUSTOMER_RETURN',
      destinationLocationId: data.locationId,
      quantity: line.quantity,
      unitSellPrice: line.unitPrice,
      referenceId: returnRecord.id,
      userId,
      timestamp: returnTimestamp,
      notes: `Customer Return: ${data.reason}`,
      status: 'completed',
    }));

    const { error: txErr } = await supabase.from('transactions').insert(txRows);
    if (txErr) {
      console.error('Error inserting customer return transactions:', txErr);
      throw new Error(txErr.message);
    }

    const nextBalance = Math.max((customer.balance || 0) - returnRecord.totalAmount, 0);
    const refundedAmount = Math.max((customer.balance || 0) - nextBalance, 0);

    await supabase
      .from('customers')
      .update({ balance: nextBalance })
      .eq('id', data.customerId)
      .ilike('orgId', escapeLikePattern(orgId));

    if (refundedAmount > 0) {
      const paymentRecord: PaymentRecord = {
        id: generateId(),
        orgId,
        entityType: 'customer',
        entityId: data.customerId,
        amount: refundedAmount,
        direction: 'return_refund',
        balanceAfter: nextBalance,
        paymentMethod: 'cash',
        referenceId: returnRecord.id,
        timestamp: returnTimestamp,
        userId,
        notes: data.reason || 'Customer return refund',
      };
      await supabase.from('payments').insert(paymentRecord);
    }

    await inventoryService.reconcileOrgStock(orgId, {
      itemIds: Array.from(returnQtyByItem.keys()),
    });

    notifyDataChanged('customer_returns', orgId, 'insert', returnRecord.id);
    notifyDataChanged('sales', orgId, 'update');
    notifyDataChanged('customers', orgId, 'update');
    notifyDataChanged('items', orgId, 'update');
    notifyDataChanged('stock_summaries', orgId, 'update');
    notifyDataChanged('transactions', orgId, 'insert');
    notifyDataChanged('payments', orgId, 'insert');

    return returnRecord;
  },

  async createCustomerBalanceTransaction(
    orgId: string,
    userId: string,
    data: {
      customerId: string;
      amount: number;
      action: 'collect-payment' | 'add-due' | 'write-off';
      paymentMethod?: 'cash' | 'bank' | 'cheque';
      notes?: string;
      timestamp?: number;
    }
  ): Promise<PaymentRecord> {
    const { data: customer, error: fetchErr } = await supabase
      .from('customers')
      .select('*')
      .eq('id', data.customerId)
      .ilike('orgId', escapeLikePattern(orgId))
      .maybeSingle();

    if (fetchErr || !customer) throw new Error('Customer not found');
    if (!Number.isFinite(data.amount) || data.amount <= 0) {
      throw new Error('Amount must be greater than zero');
    }

    const currentBalance = customer.balance || 0;
    let balanceDelta = 0;
    let direction: PaymentRecord['direction'] = 'payment_received';

    if (data.action === 'add-due') {
      balanceDelta = data.amount;
      direction = 'balance_added';
    } else if (data.action === 'write-off') {
      if (data.amount > currentBalance) {
        throw new Error('Write-off amount cannot exceed the current customer balance');
      }
      balanceDelta = -data.amount;
      direction = 'write_off';
    } else {
      balanceDelta = -data.amount;
      direction = 'payment_received';
    }

    const nextBalance = currentBalance + balanceDelta;

    await supabase
      .from('customers')
      .update({ balance: nextBalance })
      .eq('id', data.customerId)
      .ilike('orgId', escapeLikePattern(orgId));

    const paymentRecord: PaymentRecord = {
      id: generateId(),
      orgId,
      entityType: 'customer',
      entityId: data.customerId,
      amount: data.amount,
      direction,
      balanceAfter: nextBalance,
      paymentMethod: data.paymentMethod || 'cash',
      timestamp: data.timestamp || Date.now(),
      userId,
      notes: data.notes || '',
    };

    const { error: insertErr } = await supabase
      .from('payments')
      .insert(paymentRecord);

    if (insertErr) {
      console.error('Error creating customer balance payment:', insertErr);
      throw new Error(insertErr.message);
    }

    await this.recalculateCustomerBalanceAndHistory(orgId, data.customerId);

    notifyDataChanged('payments', orgId, 'insert');
    notifyDataChanged('customers', orgId, 'update');

    return paymentRecord;
  },

  async updateSale(
    orgId: string,
    saleId: string,
    data: {
      customerId: string;
      locationId: string;
      items: Sale['items'];
      paidAmount: number;
      paymentType: 'cash' | 'credit';
      notes?: string;
      timestamp?: number;
      isGstBill?: boolean;
      taxRate?: number;
      gstBillNumber?: string;
    }
  ): Promise<void> {
    const { data: sale, error: saleErr } = await supabase
      .from('sales')
      .select('*')
      .eq('id', saleId)
      .eq('orgId', orgId)
      .maybeSingle();

    if (saleErr || !sale) throw new Error('Sale not found');

    const items = normalizeSaleLines(data.items);
    if (!data.customerId) throw new Error('Customer is required');
    if (!data.locationId) throw new Error('Location is required');
    if (items.length === 0) throw new Error('Add at least one item to the sale');

    const previousOutstanding = Math.max(sale.totalAmount - sale.paidAmount, 0);

    const [customerRes, nextCustomerRes, orgRes, snapshot] = await Promise.all([
      supabase.from('customers').select('*').eq('id', sale.customerId).ilike('orgId', escapeLikePattern(orgId)).maybeSingle(),
      supabase.from('customers').select('*').eq('id', data.customerId).ilike('orgId', escapeLikePattern(orgId)).maybeSingle(),
      supabase.from('organizations').select('*').eq('id', orgId).maybeSingle(),
      inventoryService.getReconciledInventorySnapshot(orgId),
    ]);

    if (!customerRes.data) throw new Error('Existing customer not found');
    if (!nextCustomerRes.data) throw new Error('Customer not found');
    if (!orgRes.data) throw new Error('Organization not found');

    const currentCustomer = customerRes.data;
    const nextCustomer = nextCustomerRes.data;
    const orgData = orgRes.data;

    const isGstBill = typeof data.isGstBill === 'boolean' ? data.isGstBill : (sale.isGstBill || false);
    const subtotalAmount = roundCurrencyAmount(items.reduce((sum, line) => sum + line.subtotal, 0));
    const saleTaxRate = data.taxRate ?? sale.taxRate ?? (orgData?.settings?.taxRate ?? 18);
    const taxAmount = isGstBill ? roundCurrencyAmount((subtotalAmount * saleTaxRate) / 100) : 0;
    const finalTotal = roundCurrencyAmount(subtotalAmount + taxAmount);
    const nextPaidAmount =
      data.paymentType === 'cash'
        ? finalTotal
        : roundCurrencyAmount(Math.max(0, Number(data.paidAmount) || 0));

    if (nextPaidAmount > finalTotal) {
      throw new Error('Paid amount cannot exceed total amount');
    }
    const nextOutstanding = roundCurrencyAmount(Math.max(finalTotal - nextPaidAmount, 0));
    const nextTimestamp = data.timestamp ?? sale.timestamp;
    const previousPaidAmount = roundCurrencyAmount(sale.paidAmount || 0);
    const previousCashAmount = getCashAmountForSale(
      sale.paymentType,
      roundCurrencyAmount(sale.totalAmount || 0),
      previousPaidAmount
    );
    const nextCashAmount = getCashAmountForSale(data.paymentType, finalTotal, nextPaidAmount);
    const cashDelta = roundCurrencyAmount(nextCashAmount - previousCashAmount);

    // Compute stock differences and validate ALL items/locations BEFORE any DB write
    const itemIds = new Set<string>();
    const wasCancelled = String(sale.status || '').trim().toLowerCase() === 'cancelled';
    if (!wasCancelled) {
      (sale.items || []).forEach((line: any) => {
        if (line?.itemId) itemIds.add(line.itemId);
      });
    }
    items.forEach((line) => itemIds.add(line.itemId));

    const stockDeltaByKey = new Map<string, { itemId: string; locationId: string; delta: number }>();
    const stockDeltaByItem = new Map<string, number>();
    const applyLineDelta = (itemId: string, locationId: string, delta: number) => {
      if (!itemId || !locationId) return;
      const key = `${itemId}_${locationId}`;
      const existing = stockDeltaByKey.get(key);
      stockDeltaByKey.set(key, {
        itemId,
        locationId,
        delta: (existing?.delta || 0) + delta,
      });
      stockDeltaByItem.set(itemId, (stockDeltaByItem.get(itemId) || 0) + delta);
    };

    if (!wasCancelled) {
      (sale.items || []).forEach((line: any) =>
        applyLineDelta(line.itemId, sale.locationId, Number(line.quantity) || 0)
      );
    }
    items.forEach((line) => applyLineDelta(line.itemId, data.locationId, -line.quantity));

    const snapshotItemsById = new Map(snapshot.items.map((entry) => [entry.id, entry]));

    for (const itemId of Array.from(itemIds)) {
      const item = snapshotItemsById.get(itemId);
      if (!item) throw new Error(`Item ${itemId} not found`);

      const lineToValidate = items.find((line) => line.itemId === itemId);
      if (lineToValidate && !isValidQuantityForUnit(lineToValidate.quantity, item.unit)) {
        throw new Error(
          `Quantity for ${item.name || itemId} must be a valid ${item.unit || 'item'} amount`
        );
      }

      const itemDelta = stockDeltaByItem.get(itemId) || 0;
      const nextStock = (snapshot.stockByItem.get(itemId) ?? 0) + itemDelta;
      if (itemDelta < 0 && nextStock < 0) {
        throw new Error(`Insufficient total stock for item ${item.name || itemId}`);
      }
    }

    for (const value of Array.from(stockDeltaByKey.values())) {
      if (value.delta < 0) {
        const currentLocQty =
          snapshot.stockByItemLocation.get(value.itemId)?.get(value.locationId) ?? 0;
        if (currentLocQty + value.delta < 0) {
          throw new Error('Insufficient stock at the selected location');
        }
      }
    }

    // Customer balances
    const currentBalance = currentCustomer.balance || 0;
    const nextCustomerBalance = nextCustomer.balance || 0;

    if (sale.customerId === data.customerId) {
      await supabase
        .from('customers')
        .update({
          balance: roundCurrencyAmount(Math.max(currentBalance - previousOutstanding + nextOutstanding, 0)),
        })
        .eq('id', data.customerId)
        .ilike('orgId', escapeLikePattern(orgId));
    } else {
      await supabase
        .from('customers')
        .update({
          balance: roundCurrencyAmount(Math.max(currentBalance - previousOutstanding, 0)),
        })
        .eq('id', sale.customerId)
        .ilike('orgId', escapeLikePattern(orgId));

      await supabase
        .from('customers')
        .update({
          balance: roundCurrencyAmount(Math.max(nextCustomerBalance + nextOutstanding, 0)),
        })
        .eq('id', data.customerId)
        .ilike('orgId', escapeLikePattern(orgId));
    }

    // Update sale
    const { error: saleUpdateError } = await supabase
      .from('sales')
      .update({
        customerId: data.customerId,
        locationId: data.locationId,
        items,
        previousDueAmount:
          sale.customerId === data.customerId
            ? Math.max(sale.previousDueAmount ?? currentBalance - previousOutstanding, 0)
            : Math.max(nextCustomerBalance, 0),
        totalAmount: finalTotal,
        taxAmount,
        paidAmount: nextPaidAmount,
        paymentType: data.paymentType,
        notes: data.notes || '',
        timestamp: nextTimestamp,
        isGstBill,
        ...(isGstBill
          ? { gstAmount: taxAmount, taxRate: saleTaxRate, gstBillNumber: data.gstBillNumber || '' }
          : { gstAmount: 0, taxRate: 0, gstBillNumber: '' }),
      })
      .eq('id', saleId)
      .eq('orgId', orgId);

    if (saleUpdateError) {
      console.error('Error updating sale:', saleUpdateError);
      throw new Error(saleUpdateError.message);
    }

    // Delete previous SALE_OUT transactions for this sale
    await supabase
      .from('transactions')
      .delete()
      .eq('referenceId', saleId)
      .eq('type', 'SALE_OUT')
      .eq('orgId', orgId);

    // Insert new transactions
    const updatedTxRows: InventoryTransaction[] = items.map((line) => ({
      id: generateId(),
      orgId,
      itemId: line.itemId,
      type: 'SALE_OUT',
      sourceLocationId: data.locationId,
      quantity: line.quantity,
      unitSellPrice: line.unitPrice,
      referenceId: saleId,
      userId: sale.userId,
      timestamp: nextTimestamp,
      status: 'completed',
    }));
    const { error: txInsertErr } = await supabase.from('transactions').insert(updatedTxRows);
    if (txInsertErr) {
      console.error('Error inserting updated sale transactions:', txInsertErr);
      throw new Error(txInsertErr.message);
    }

    // Reconcile item currentStock and stock_summaries from ledger
    await inventoryService.reconcileOrgStock(orgId, {
      itemIds: Array.from(itemIds),
    });

    // Delete previous payments for this sale
    await supabase
      .from('payments')
      .delete()
      .eq('referenceId', saleId)
      .eq('orgId', orgId);

    if (nextOutstanding > 0) {
      const paymentRecord: PaymentRecord = {
        id: generateId(),
        orgId,
        entityType: 'customer',
        entityId: data.customerId,
        amount: nextOutstanding,
        direction: 'sale_due_updated',
        balanceAfter:
          sale.customerId === data.customerId
            ? roundCurrencyAmount(Math.max(currentBalance - previousOutstanding + nextOutstanding, 0))
            : roundCurrencyAmount(Math.max(nextCustomerBalance + nextOutstanding, 0)),
        paymentMethod: data.paymentType === 'cash' ? 'cash' : 'bank',
        referenceId: saleId,
        timestamp: nextTimestamp,
        userId: sale.userId,
        notes: data.notes || 'Sale updated',
      };
      await supabase.from('payments').insert(paymentRecord);
    }

    if (cashDelta !== 0) {
      const cashLedgerEntry: CashLedgerTransaction = {
        id: generateId(),
        saleId,
        type: cashDelta > 0 ? 'receipt' : 'reversal',
        amount: Math.abs(cashDelta),
        timestamp: nextTimestamp,
        description:
          cashDelta > 0
            ? `Additional cash received after sale ${saleId} was updated`
            : `Cash reversed after sale ${saleId} was updated`,
      };
      await supabase.from('cash_ledger').insert({
        ...cashLedgerEntry,
        orgId,
      });
    }

    notifyDataChanged('sales', orgId, 'update', saleId);
    notifyDataChanged('customers', orgId, 'update');
    notifyDataChanged('items', orgId, 'update');
    notifyDataChanged('stock_summaries', orgId, 'update');
    notifyDataChanged('transactions', orgId, 'update');
    notifyDataChanged('payments', orgId, 'update');
  },

  async deleteSale(orgId: string, saleId: string): Promise<void> {
    const { data: sale, error: saleErr } = await supabase
      .from('sales')
      .select('*')
      .eq('id', saleId)
      .eq('orgId', orgId)
      .maybeSingle();

    if (saleErr || !sale) throw new Error('Sale not found');

    const outstandingAmount = Math.max(sale.totalAmount - sale.paidAmount, 0);
    const wasCancelled = String(sale.status || '').trim().toLowerCase() === 'cancelled';

    const { data: customer } = await supabase
      .from('customers')
      .select('*')
      .eq('id', sale.customerId)
      .ilike('orgId', escapeLikePattern(orgId))
      .maybeSingle();

    // Delete the sale first with returning confirmation so concurrent deletes cannot double-revert balances
    const { data: deletedSaleRows, error: deleteSaleErr } = await supabase
      .from('sales')
      .delete()
      .eq('id', saleId)
      .eq('orgId', orgId)
      .select('id');

    if (deleteSaleErr) {
      console.error('Error deleting sale:', deleteSaleErr);
      throw new Error(deleteSaleErr.message);
    }
    if (!deletedSaleRows || deletedSaleRows.length === 0) {
      return;
    }

    // Delete linked transactions, payments, and cash_ledger records
    await Promise.all([
      supabase.from('transactions').delete().eq('referenceId', saleId).eq('orgId', orgId),
      supabase.from('payments').delete().eq('referenceId', saleId).eq('orgId', orgId),
      supabase.from('cash_ledger').delete().eq('saleId', saleId).eq('orgId', orgId),
    ]);

    // Revert customer balance if customer still exists and sale was not cancelled
    if (customer && !wasCancelled && outstandingAmount > 0) {
      await supabase
        .from('customers')
        .update({
          balance: Math.max((customer.balance || 0) - outstandingAmount, 0),
        })
        .eq('id', sale.customerId)
        .ilike('orgId', escapeLikePattern(orgId));
    }

    const affectedItemIds = Array.from(
      new Set(
        ((sale.items || []) as Array<{ itemId?: string }>)
          .map((line) => line?.itemId)
          .filter(Boolean) as string[]
      )
    );
    if (affectedItemIds.length > 0) {
      await inventoryService.reconcileOrgStock(orgId, { itemIds: affectedItemIds });
    }

    notifyDataChanged('sales', orgId, 'delete', saleId);
    notifyDataChanged('customers', orgId, 'update');
    notifyDataChanged('items', orgId, 'update');
    notifyDataChanged('stock_summaries', orgId, 'update');
    notifyDataChanged('transactions', orgId, 'delete');
    notifyDataChanged('payments', orgId, 'delete');
  },

  async recalculateCustomerBalanceAndHistory(
    orgId: string,
    customerId: string
  ): Promise<{ balance: number; totalSales: number; collected: number; due: number; profit: number; netProfit: number }> {
    const { data: customer, error: custErr } = await supabase
      .from('customers')
      .select('*')
      .eq('id', customerId)
      .ilike('orgId', escapeLikePattern(orgId))
      .maybeSingle();

    if (custErr || !customer) throw new Error('Customer not found');

    const [salesRes, returnsRes, paymentsRes, itemsRes] = await Promise.all([
      supabase.from('sales').select('*').eq('orgId', orgId).eq('customerId', customerId),
      supabase.from('customer_returns').select('*').eq('orgId', orgId).eq('customerId', customerId),
      supabase.from('payments').select('*').eq('orgId', orgId).eq('entityType', 'customer').eq('entityId', customerId),
      supabase.from('items').select('id, basePrice').eq('orgId', orgId),
    ]);

    const salesData = (salesRes.data || []) as Sale[];
    const returnsData = (returnsRes.data || []) as CustomerReturn[];
    const paymentsData = (paymentsRes.data || []) as PaymentRecord[];
    const itemsMap = new Map(((itemsRes.data || []) as any[]).map((i) => [i.id, Number(i.basePrice) || 0]));

    const existingPaymentRefs = new Set(
      paymentsData.filter((p) => p.referenceId).map((p) => p.referenceId as string)
    );

    const paymentEntries = paymentsData.map((p) => ({
      id: p.id,
      isPayment: true,
      timestamp: p.timestamp,
      amount: p.amount,
      tone:
        p.direction === 'payment_received' ||
        p.direction === 'write_off' ||
        p.direction === 'return_refund'
          ? 'decrease'
          : 'increase',
    }));

    const inferredSales = salesData
      .filter((s) => s.status !== 'cancelled' && s.totalAmount > s.paidAmount && !existingPaymentRefs.has(s.id))
      .map((s) => ({
        id: s.id,
        isPayment: false,
        timestamp: s.timestamp,
        amount: s.totalAmount - s.paidAmount,
        tone: 'increase',
      }));

    const inferredReturns = returnsData
      .filter((entry) => !existingPaymentRefs.has(entry.id))
      .map((entry) => ({
        id: entry.id,
        isPayment: false,
        timestamp: entry.timestamp,
        amount: entry.totalAmount,
        tone: 'decrease',
      }));

    const merged = [...paymentEntries, ...inferredSales, ...inferredReturns].sort((a, b) => a.timestamp - b.timestamp);

    let runningBalance = 0;
    const paymentUpdates: Array<{ id: string; balanceAfter: number }> = [];

    merged.forEach((entry) => {
      const diff = entry.amount;
      runningBalance += entry.tone === 'increase' ? diff : -diff;
      runningBalance = Math.max(runningBalance, 0);

      if (entry.isPayment) {
        paymentUpdates.push({ id: entry.id, balanceAfter: runningBalance });
      }
    });

    const totalSales = salesData
      .filter((s) => s.status !== 'cancelled')
      .reduce((sum, s) => sum + (s.totalAmount || 0), 0);
    const upfrontCollected = salesData
      .filter((s) => s.status !== 'cancelled')
      .reduce((sum, s) => sum + (s.paidAmount || 0), 0);
    const manualCollected = paymentsData
      .filter((p) => p.direction === 'payment_received')
      .reduce((sum, p) => sum + (p.amount || 0), 0);
    const totalCollected = Math.max(upfrontCollected + manualCollected, Math.max(0, totalSales - runningBalance));

    let grossProfit = 0;
    salesData
      .filter((s) => s.status !== 'cancelled')
      .forEach((s) => {
        (s.items || []).forEach((line) => {
          const cost = (itemsMap.get(line.itemId) || 0) * (Number(line.quantity) || 0);
          const rev = (Number(line.unitPrice) || 0) * (Number(line.quantity) || 0);
          grossProfit += rev - cost;
        });
      });

    // Update customer document in database (with fallback for standard columns)
    try {
      const { error: fullUpdateErr } = await supabase
        .from('customers')
        .update({
          balance: runningBalance,
          totalSales,
          collected: totalCollected,
          due: runningBalance,
          netProfit: grossProfit,
        })
        .eq('id', customerId)
        .ilike('orgId', escapeLikePattern(orgId));

      if (fullUpdateErr) {
        await supabase
          .from('customers')
          .update({ balance: runningBalance })
          .eq('id', customerId)
          .ilike('orgId', escapeLikePattern(orgId));
      }
    } catch {
      await supabase
        .from('customers')
        .update({ balance: runningBalance })
        .eq('id', customerId)
        .ilike('orgId', escapeLikePattern(orgId));
    }

    if (paymentUpdates.length > 0) {
      await Promise.all(
        paymentUpdates.map((update) =>
          supabase
            .from('payments')
            .update({ balanceAfter: update.balanceAfter })
            .eq('id', update.id)
            .eq('orgId', orgId)
        )
      );
    }

    notifyDataChanged('customers', orgId, 'recalculate');
    notifyDataChanged('payments', orgId, 'recalculate');

    return {
      balance: runningBalance,
      totalSales,
      collected: totalCollected,
      due: runningBalance,
      profit: grossProfit,
      netProfit: grossProfit,
    };
  },

  async updateCustomerPaymentRecord(
    orgId: string,
    paymentId: string,
    updates: {
      amount: number;
      notes: string;
      timestamp: number;
      paymentMethod: PaymentRecord['paymentMethod'];
      direction: PaymentRecord['direction'];
    }
  ): Promise<{
    balance: number;
    totalSales: number;
    collected: number;
    due: number;
    profit: number;
    netProfit: number;
  }> {
    const { data: paymentData, error: payErr } = await supabase
      .from('payments')
      .select('*')
      .eq('id', paymentId)
      .eq('orgId', orgId)
      .maybeSingle();

    if (payErr || !paymentData) throw new Error('Transaction not found');
    const customerId = paymentData.entityId;

    if (
      paymentData.referenceId &&
      (paymentData.direction === 'sale_due_added' || paymentData.direction === 'sale_due_updated')
    ) {
      const { data: sale } = await supabase
        .from('sales')
        .select('*')
        .eq('id', paymentData.referenceId)
        .eq('orgId', orgId)
        .maybeSingle();

      if (sale) {
        const newPaidAmount = Math.max(0, sale.totalAmount - updates.amount);
        await supabase
          .from('sales')
          .update({ paidAmount: newPaidAmount })
          .eq('id', paymentData.referenceId)
          .eq('orgId', orgId);
      }
    }

    await supabase
      .from('payments')
      .update({
        amount: updates.amount,
        notes: updates.notes,
        timestamp: updates.timestamp,
        paymentMethod: updates.paymentMethod,
        direction: updates.direction,
      })
      .eq('id', paymentId)
      .eq('orgId', orgId);

    const totals = await this.recalculateCustomerBalanceAndHistory(orgId, customerId);
    notifyDataChanged('payments', orgId, 'update');
    notifyDataChanged('customers', orgId, 'update');
    return totals;
  },

  async deleteCustomerPaymentRecord(orgId: string, paymentId: string): Promise<{
    balance: number;
    totalSales: number;
    collected: number;
    due: number;
    profit: number;
    netProfit: number;
  }> {
    const { data: paymentData, error: payErr } = await supabase
      .from('payments')
      .select('*')
      .eq('id', paymentId)
      .eq('orgId', orgId)
      .maybeSingle();

    if (payErr || !paymentData) throw new Error('Transaction not found');
    const customerId = paymentData.entityId;

    if (
      paymentData.referenceId &&
      (paymentData.direction === 'sale_due_added' || paymentData.direction === 'sale_due_updated')
    ) {
      const { data: sale } = await supabase
        .from('sales')
        .select('*')
        .eq('id', paymentData.referenceId)
        .eq('orgId', orgId)
        .maybeSingle();

      if (sale) {
        await supabase
          .from('sales')
          .update({ paidAmount: sale.totalAmount })
          .eq('id', paymentData.referenceId)
          .eq('orgId', orgId);
      }
    }

    await supabase
      .from('payments')
      .delete()
      .eq('id', paymentId)
      .eq('orgId', orgId);

    const totals = await this.recalculateCustomerBalanceAndHistory(orgId, customerId);
    notifyDataChanged('payments', orgId, 'delete');
    notifyDataChanged('customers', orgId, 'update');
    return totals;
  },

  async getRealtimeInvoiceData(
    orgId: string,
    saleId: string
  ): Promise<RealtimeInvoiceSnapshot | null> {
    // 1. Fetch fresh sale directly from database
    const { data: saleData, error: saleErr } = await supabase
      .from('sales')
      .select('*')
      .eq('id', saleId)
      .eq('orgId', orgId)
      .maybeSingle();

    if (saleErr || !saleData) return null;
    const freshSale = saleData as Sale;

    // 2. Fetch fresh customer, payments, items, locations, sales and returns in parallel
    const [custRes, custPaymentsRes, salePaymentsRes, itemsRes, locsRes, salesRes, returnsRes] = await Promise.all([
      freshSale.customerId
        ? supabase.from('customers').select('*').eq('id', freshSale.customerId).ilike('orgId', escapeLikePattern(orgId)).maybeSingle()
        : Promise.resolve({ data: null }),
      freshSale.customerId
        ? supabase.from('payments').select('*').eq('orgId', orgId).eq('entityType', 'customer').eq('entityId', freshSale.customerId)
        : Promise.resolve({ data: [] }),
      supabase.from('payments').select('*').eq('orgId', orgId).eq('referenceId', freshSale.id),
      supabase.from('items').select('*').eq('orgId', orgId),
      supabase.from('locations').select('*').eq('orgId', orgId),
      freshSale.customerId
        ? supabase.from('sales').select('*').eq('orgId', orgId).eq('customerId', freshSale.customerId)
        : Promise.resolve({ data: [] }),
      freshSale.customerId
        ? supabase.from('customer_returns').select('*').eq('orgId', orgId).eq('customerId', freshSale.customerId)
        : Promise.resolve({ data: [] }),
    ]);

    const freshCustomer = custRes.data as Customer | null;
    const freshItems = (itemsRes.data || []) as Item[];
    const freshLocations = (locsRes.data || []) as InventoryLocation[];
    const customerPayments = (custPaymentsRes.data || []) as PaymentRecord[];
    const salePayments = (salePaymentsRes.data || []) as PaymentRecord[];
    const customerSales = (salesRes.data || []) as Sale[];
    const customerReturns = (returnsRes.data || []) as CustomerReturn[];

    const paymentMap = new Map<string, PaymentRecord>();
    customerPayments.forEach((p) => paymentMap.set(p.id, p));
    salePayments.forEach((p) => paymentMap.set(p.id, p));
    const allRelevantPayments = Array.from(paymentMap.values()).sort((a, b) => a.timestamp - b.timestamp);

    const freshLocation = freshLocations.find((l) => l.id === freshSale.locationId) || null;
    const totalAmount = roundCurrencyAmount(freshSale.totalAmount);

    // Direct payments specifically made towards this sale
    const directPaymentsReceived = allRelevantPayments
      .filter((p) => p.referenceId === freshSale.id && p.direction === 'payment_received')
      .reduce((sum, p) => sum + p.amount, 0);

    let paidAmount = 0;
    let dueAmount = 0;
    let oldDueAmount = 0;

    if (!freshCustomer) {
      // Walk-in customer without ledger profile
      const basePaid = freshSale.paymentType === 'cash' ? totalAmount : roundCurrencyAmount(freshSale.paidAmount || 0);
      paidAmount = roundCurrencyAmount(
        freshSale.paymentType === 'cash'
          ? totalAmount
          : Math.min(totalAmount, Math.max(basePaid, basePaid + directPaymentsReceived, directPaymentsReceived))
      );
      dueAmount = roundCurrencyAmount(Math.max(0, totalAmount - paidAmount));
      oldDueAmount = 0;
    } else {
      // 1. Old Due Amount (X): Customer's previous pending balance strictly before this current invoice was created/added
      if (freshSale.previousDueAmount !== undefined && freshSale.previousDueAmount !== null) {
        oldDueAmount = roundCurrencyAmount(Math.max(0, freshSale.previousDueAmount));
      } else {
        // Fallback: Calculate pending balance strictly before this sale was created
        const priorSales = customerSales.filter(
          (s) => s.id !== freshSale.id && (s.timestamp < freshSale.timestamp || (s.timestamp === freshSale.timestamp && s.id < freshSale.id))
        );
        let priorDebts = 0;
        priorSales.forEach((s) => {
          if (s.paymentType !== 'cash') {
            const initialPaid = s.paidAmount || 0;
            priorDebts += Math.max(0, s.totalAmount - initialPaid);
          }
        });

        const priorPayments = allRelevantPayments
          .filter((p) => p.timestamp < freshSale.timestamp && (p.direction === 'payment_received' || p.direction === 'write_off' || p.direction === 'return_refund'))
          .reduce((sum, p) => sum + p.amount, 0);

        const priorBalanceAdded = allRelevantPayments
          .filter((p) => p.direction === 'balance_added' && p.timestamp < freshSale.timestamp)
          .reduce((sum, p) => sum + p.amount, 0);

        const priorReturns = customerReturns
          .filter((r) => r.timestamp < freshSale.timestamp)
          .reduce((sum, r) => sum + r.totalAmount, 0);

        oldDueAmount = roundCurrencyAmount(Math.max(0, priorDebts + priorBalanceAdded - priorPayments - priorReturns));
      }

      // 2. Current Bill Due Amount (Y): Unpaid balance of this current bill only
      // Current Bill Due Amount = (Current Invoice Grand Total - Amount Paid for this Invoice)
      if (freshSale.paymentType === 'cash') {
        paidAmount = totalAmount;
        dueAmount = 0;
      } else {
        const basePaid = freshSale.paidAmount || 0;
        paidAmount = roundCurrencyAmount(
          Math.min(totalAmount, Math.max(basePaid, basePaid + directPaymentsReceived, directPaymentsReceived))
        );
        dueAmount = roundCurrencyAmount(Math.max(0, totalAmount - paidAmount));
      }
    }

    // 3. Total Outstanding (X + Y): Calculate the sum of Old Due Amount and Current Bill Due Amount
    const currentBillDueAmount = dueAmount;
    const totalOutstanding = roundCurrencyAmount(oldDueAmount + currentBillDueAmount);
    const grandTotalPayable = totalOutstanding;
    const paidStatus = dueAmount <= 0.001 ? 'PAID' : (paidAmount > 0.001 ? 'PARTIALLY PAID' : 'UNPAID');

    // Keep sales table paidAmount synced with real-time payment calculations
    if (freshSale.paidAmount !== paidAmount) {
      try {
        await supabase
          .from('sales')
          .update({ paidAmount })
          .eq('id', freshSale.id)
          .eq('orgId', orgId);
      } catch (err) {
        console.warn('Could not sync sale paidAmount in DB:', err);
      }
    }

    return {
      sale: { ...freshSale, paidAmount },
      customer: freshCustomer,
      items: freshItems,
      locations: freshLocations,
      location: freshLocation,
      paymentRecords: allRelevantPayments,
      totalAmount,
      paidAmount,
      dueAmount,
      oldDueAmount,
      currentBillDueAmount,
      totalOutstanding,
      grandTotalPayable,
      paidStatus,
    };
  },
};
