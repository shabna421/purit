import React, { createContext, useContext, useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { supabase } from '../supabaseClient';
import { useTenancy } from '../contexts';
import { subscribeToDataChanges, notifyDataChanged } from '../services/dbUtils';
import { expenseService } from '../services/expenseService';
import { inventoryService } from '../services/inventoryService';
import { saleService } from '../services/saleService';
import { reconcileInventoryState } from '../utils/stockReconciliation';
import {
  cacheKnownCustomerNames,
  clearDeletedCustomerCaches,
  escapeLikePattern,
  pruneStaleCustomerCaches,
  sortCustomersNewestFirst,
} from '../utils/customers';
import {
  CustomerReturn,
  Item,
  InventoryLocation,
  ItemCategory,
  InventoryTransaction,
  Sale,
  Purchase,
  ExpenseEntry,
  Customer,
  Supplier,
  PaymentRecord,
  StockSummary,
} from '../types';

export { notifyDataChanged };

interface RealtimeDataContextType {
  items: Item[];
  locations: InventoryLocation[];
  categories: ItemCategory[];
  transactions: InventoryTransaction[];
  sales: Sale[];
  purchases: Purchase[];
  customerReturns: CustomerReturn[];
  stockSummaries: StockSummary[];
  expenses: ExpenseEntry[];
  customers: Customer[];
  suppliers: Supplier[];
  payments: PaymentRecord[];
  loading: boolean;
  refreshData: () => Promise<void>;
  refreshItems: () => Promise<void>;
  refreshTransactions: () => Promise<void>;
  refreshSales: () => Promise<void>;
  refreshPurchases: () => Promise<void>;
  refreshCustomers: () => Promise<void>;
  refreshSuppliers: () => Promise<void>;
  refreshPayments: () => Promise<void>;
  refreshExpenses: () => Promise<void>;
}

const RealtimeDataContext = createContext<RealtimeDataContextType | undefined>(undefined);

async function fetchAllOrgTable<T>(
  table: string,
  orgId: string,
  orderBy?: { column: string; ascending?: boolean }
): Promise<T[]> {
  const pageSize = 1000;
  const rows: T[] = [];
  let offset = 0;
  const pattern = escapeLikePattern(orgId);

  while (true) {
    let query = supabase.from(table).select('*').ilike('orgId', pattern);
    if (orderBy) {
      query = query.order(orderBy.column, { ascending: orderBy.ascending ?? true });
    }
    query = query.order('id', { ascending: true }).range(offset, offset + pageSize - 1);

    const { data, error } = await query;
    if (error) throw error;

    const batch = (data || []) as T[];
    if (batch.length === 0) break;
    rows.push(...batch);
    if (batch.length < pageSize) break;
    offset += batch.length;
  }

  return rows;
}

export function RealtimeDataProvider({ children }: { children: React.ReactNode }) {
  const { currentOrg } = useTenancy();
  const [rawItems, setRawItems] = useState<Item[]>([]);
  const [locations, setLocations] = useState<InventoryLocation[]>([]);
  const [categories, setCategories] = useState<ItemCategory[]>([]);
  const [transactions, setTransactions] = useState<InventoryTransaction[]>([]);
  const [sales, setSales] = useState<Sale[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [customerReturns, setCustomerReturns] = useState<CustomerReturn[]>([]);
  const [stockSummaries, setStockSummaries] = useState<StockSummary[]>([]);
  const [expenses, setExpenses] = useState<ExpenseEntry[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const activeOrgIdRef = useRef<string | null>(null);
  const customersFetchSeqRef = useRef(0);
  const salesFetchSeqRef = useRef(0);
  const reconcileInFlightRef = useRef<string | null>(null);
  const lastReconcileAttemptRef = useRef<Record<string, number>>({});

  const fetchItems = useCallback(async (orgId: string) => {
    try {
      const data = await fetchAllOrgTable<Item>('items', orgId, { column: 'name', ascending: true });
      if (activeOrgIdRef.current === orgId) setRawItems(data);
    } catch (e) {
      console.error('Error fetching items:', e);
    }
  }, []);

  const fetchLocations = useCallback(async (orgId: string) => {
    try {
      const data = await fetchAllOrgTable<InventoryLocation>('locations', orgId, { column: 'name', ascending: true });
      if (activeOrgIdRef.current === orgId) setLocations(data);
    } catch (e) {
      console.error('Error fetching locations:', e);
    }
  }, []);

  const fetchCategories = useCallback(async (orgId: string) => {
    try {
      const data = await fetchAllOrgTable<ItemCategory>('categories', orgId, { column: 'name', ascending: true });
      if (activeOrgIdRef.current === orgId) setCategories(data);
    } catch (e) {
      console.error('Error fetching categories:', e);
    }
  }, []);

  const fetchTransactions = useCallback(async (orgId: string) => {
    try {
      const data = await fetchAllOrgTable<InventoryTransaction>('transactions', orgId, { column: 'timestamp', ascending: false });
      if (activeOrgIdRef.current === orgId) setTransactions(data);
    } catch (e) {
      console.error('Error fetching transactions:', e);
    }
  }, []);

  const fetchSales = useCallback(async (orgId: string) => {
    const fetchSeq = ++salesFetchSeqRef.current;
    try {
      const data = await saleService.getSales(orgId);
      if (
        activeOrgIdRef.current === orgId &&
        fetchSeq === salesFetchSeqRef.current
      ) {
        setSales(data);
      }
    } catch (e) {
      console.error('Error fetching sales:', e);
    }
  }, []);

  const fetchPurchases = useCallback(async (orgId: string) => {
    try {
      const data = await fetchAllOrgTable<Purchase>('purchases', orgId, { column: 'timestamp', ascending: false });
      if (activeOrgIdRef.current === orgId) setPurchases(data);
    } catch (e) {
      console.error('Error fetching purchases:', e);
    }
  }, []);

  const fetchCustomerReturns = useCallback(async (orgId: string) => {
    try {
      const data = await fetchAllOrgTable<CustomerReturn>('customer_returns', orgId, { column: 'timestamp', ascending: false });
      if (activeOrgIdRef.current === orgId) setCustomerReturns(data);
    } catch (e) {
      console.error('Error fetching customer returns:', e);
    }
  }, []);

  const fetchStockSummaries = useCallback(async (orgId: string) => {
    try {
      const data = await fetchAllOrgTable<StockSummary>('stock_summaries', orgId);
      if (activeOrgIdRef.current === orgId) setStockSummaries(data);
    } catch (e) {
      console.error('Error fetching stock summaries:', e);
    }
  }, []);

  const fetchExpenses = useCallback(async (orgId: string) => {
    try {
      const data = await expenseService.getEntries(orgId);
      if (activeOrgIdRef.current === orgId) setExpenses(data);
    } catch (e) {
      console.error('Error fetching expenses:', e);
    }
  }, []);

  const fetchCustomers = useCallback(async (orgId: string) => {
    const fetchSeq = ++customersFetchSeqRef.current;
    try {
      const { data, error } = await supabase
        .from('customers')
        .select('*')
        .ilike('orgId', escapeLikePattern(orgId));
      if (
        !error &&
        data &&
        activeOrgIdRef.current === orgId &&
        fetchSeq === customersFetchSeqRef.current
      ) {
        const sorted = sortCustomersNewestFirst(data as Customer[], { reverseInput: true });
        setCustomers(sorted);
        cacheKnownCustomerNames(orgId, sorted);
        pruneStaleCustomerCaches(orgId, sorted);
      }
    } catch (e) {
      console.error('Error fetching customers:', e);
    }
  }, []);

  const fetchSuppliers = useCallback(async (orgId: string) => {
    try {
      const data = await fetchAllOrgTable<Supplier>('suppliers', orgId, { column: 'name', ascending: true });
      if (activeOrgIdRef.current === orgId) setSuppliers(data);
    } catch (e) {
      console.error('Error fetching suppliers:', e);
    }
  }, []);

  const fetchPayments = useCallback(async (orgId: string) => {
    try {
      const data = await fetchAllOrgTable<PaymentRecord>('payments', orgId, { column: 'timestamp', ascending: false });
      if (activeOrgIdRef.current === orgId) setPayments(data);
    } catch (e) {
      console.error('Error fetching payments:', e);
    }
  }, []);

  const refreshAll = useCallback(async (orgId: string) => {
    try {
      await Promise.allSettled([
        fetchItems(orgId),
        fetchLocations(orgId),
        fetchCategories(orgId),
        fetchTransactions(orgId),
        fetchSales(orgId),
        fetchPurchases(orgId),
        fetchCustomerReturns(orgId),
        fetchStockSummaries(orgId),
        fetchExpenses(orgId),
        fetchCustomers(orgId),
        fetchSuppliers(orgId),
        fetchPayments(orgId),
      ]);
    } catch (err) {
      console.error('Error fetching realtime data:', err);
    }
  }, [
    fetchItems,
    fetchLocations,
    fetchCategories,
    fetchTransactions,
    fetchSales,
    fetchPurchases,
    fetchCustomerReturns,
    fetchStockSummaries,
    fetchExpenses,
    fetchCustomers,
    fetchSuppliers,
    fetchPayments,
  ]);

  const currentOrgId = currentOrg?.id ?? null;

  // Dynamically derive real-time stock for every item and location from the cumulative ledger
  const reconciledStock = useMemo(
    () =>
      reconcileInventoryState({
        items: rawItems,
        purchases,
        sales,
        customerReturns,
        transactions,
        stockSummaries,
        locations,
      }),
    [rawItems, purchases, sales, customerReturns, transactions, stockSummaries, locations]
  );

  // Self-heal stale persisted `items.currentStock` / `stock_summaries.quantity` in Supabase when drift is detected
  useEffect(() => {
    if (loading || !currentOrgId || rawItems.length === 0) return;
    if (
      reconciledStock.mismatchedItemIds.length === 0 &&
      reconciledStock.mismatchedSummaryKeys.length === 0
    ) {
      return;
    }

    const signature = `${currentOrgId}:${reconciledStock.mismatchedItemIds.join(',')}:${reconciledStock.mismatchedSummaryKeys.join(',')}`;
    const lastAttempt = lastReconcileAttemptRef.current[signature] || 0;
    if (reconcileInFlightRef.current === signature || Date.now() - lastAttempt < 30000) {
      return;
    }

    reconcileInFlightRef.current = signature;
    lastReconcileAttemptRef.current[signature] = Date.now();

    inventoryService
      .reconcileOrgStock(currentOrgId)
      .then(() => {
        if (activeOrgIdRef.current === currentOrgId) {
          fetchItems(currentOrgId);
          fetchStockSummaries(currentOrgId);
        }
      })
      .catch((err) => {
        console.warn('Non-fatal background stock reconciliation error:', err);
      })
      .finally(() => {
        if (reconcileInFlightRef.current === signature) {
          reconcileInFlightRef.current = null;
        }
      });
  }, [
    loading,
    currentOrgId,
    rawItems.length,
    reconciledStock.mismatchedItemIds,
    reconciledStock.mismatchedSummaryKeys,
    fetchItems,
    fetchStockSummaries,
  ]);

  useEffect(() => {
    if (!currentOrgId) {
      activeOrgIdRef.current = null;
      setRawItems([]);
      setLocations([]);
      setCategories([]);
      setTransactions([]);
      setSales([]);
      setPurchases([]);
      setCustomerReturns([]);
      setStockSummaries([]);
      setExpenses([]);
      setCustomers([]);
      setSuppliers([]);
      setPayments([]);
      setLoading(false);
      return;
    }

    const orgId = currentOrgId;
    activeOrgIdRef.current = orgId;
    setLoading(true);

    // Initial load
    refreshAll(orgId).finally(() => setLoading(false));

    // 1. Subscribe to active state triggers (local and cross-tab window events)
    const unsubscribeLocal = subscribeToDataChanges((event) => {
      if (event.orgId && event.orgId.toLowerCase() !== orgId.toLowerCase()) return;
      const table = event.table;
      switch (table) {
        case 'items':
          fetchItems(orgId);
          break;
        case 'locations':
          fetchLocations(orgId);
          break;
        case 'categories':
          fetchCategories(orgId);
          break;
        case 'transactions':
          fetchTransactions(orgId);
          fetchStockSummaries(orgId);
          break;
        case 'sales':
          if (event.action === 'delete' && event.recordId) {
            const deletedId = event.recordId;
            salesFetchSeqRef.current += 1;
            setSales((prev) => prev.filter((s) => s.id !== deletedId));
          }
          fetchSales(orgId);
          fetchCustomers(orgId);
          fetchTransactions(orgId);
          fetchItems(orgId);
          fetchStockSummaries(orgId);
          fetchPayments(orgId);
          break;
        case 'purchases':
          fetchPurchases(orgId);
          fetchSuppliers(orgId);
          fetchTransactions(orgId);
          fetchItems(orgId);
          fetchStockSummaries(orgId);
          fetchPayments(orgId);
          break;
        case 'customer_returns':
          fetchCustomerReturns(orgId);
          fetchTransactions(orgId);
          fetchItems(orgId);
          fetchStockSummaries(orgId);
          fetchCustomers(orgId);
          fetchPayments(orgId);
          break;
        case 'expense_entries':
          fetchExpenses(orgId);
          break;
        case 'customers':
          if (event.action === 'delete' && event.recordId) {
            const deletedId = event.recordId;
            customersFetchSeqRef.current += 1;
            setCustomers((prev) => prev.filter((c) => c.id !== deletedId));
            clearDeletedCustomerCaches(orgId, { id: deletedId });
          }
          fetchCustomers(orgId);
          break;
        case 'suppliers':
          fetchSuppliers(orgId);
          break;
        case 'payments':
          fetchPayments(orgId);
          fetchCustomers(orgId);
          fetchSuppliers(orgId);
          break;
        case 'stock_summaries':
          fetchItems(orgId);
          fetchStockSummaries(orgId);
          fetchTransactions(orgId);
          break;
        default:
          refreshAll(orgId);
          break;
      }
    });

    // 2. Window focus, tab visibility, and network reconnect triggers
    const handleWindowFocus = () => {
      refreshAll(orgId);
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refreshAll(orgId);
      }
    };
    const handleOnline = () => {
      refreshAll(orgId);
    };
    window.addEventListener('focus', handleWindowFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);

    // 3. Periodic polling fallback (every 20s while visible) as a safety net
    const pollingInterval = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        refreshAll(orgId);
      }
    }, 20000);

    // 4. Supabase Realtime channel subscription with table listeners & auto-reconnect
    const isMatchingOrg = (payload: any) => {
      const rowOrgId =
        payload?.new?.orgId ??
        payload?.new?.orgid ??
        payload?.old?.orgId ??
        payload?.old?.orgid;
      return !rowOrgId || String(rowOrgId).toLowerCase() === orgId.toLowerCase();
    };

    let isUnmounted = false;
    let activeChannel: ReturnType<typeof supabase.channel> | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let hasSubscribedOnce = false;

    const subscribeRealtime = () => {
      if (isUnmounted) return;
      if (activeChannel) {
        supabase.removeChannel(activeChannel);
        activeChannel = null;
      }

      const channel = supabase
        .channel(`realtime_pub_${orgId}_${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'items' }, (p) => {
          if (isMatchingOrg(p)) fetchItems(orgId);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'locations' }, (p) => {
          if (isMatchingOrg(p)) fetchLocations(orgId);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'categories' }, (p) => {
          if (isMatchingOrg(p)) fetchCategories(orgId);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'transactions' }, (p) => {
          if (isMatchingOrg(p)) {
            fetchTransactions(orgId);
            fetchStockSummaries(orgId);
          }
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'sales' }, (p) => {
          if (!isMatchingOrg(p)) return;

          if (p.eventType === 'DELETE' && p.old?.id) {
            const deletedId = String(p.old.id);
            salesFetchSeqRef.current += 1;
            setSales((prev) => prev.filter((s) => s.id !== deletedId));
          } else if (p.eventType === 'INSERT' && p.new?.id) {
            const inserted = p.new as Sale;
            salesFetchSeqRef.current += 1;
            setSales((prev) => [inserted, ...prev.filter((s) => s.id !== inserted.id)]);
          } else if (p.eventType === 'UPDATE' && p.new?.id) {
            const updated = p.new as Sale;
            salesFetchSeqRef.current += 1;
            setSales((prev) => prev.map((s) => (s.id === updated.id ? { ...s, ...updated } : s)));
          }

          fetchSales(orgId);
          fetchCustomers(orgId);
          fetchTransactions(orgId);
          fetchItems(orgId);
          fetchStockSummaries(orgId);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'purchases' }, (p) => {
          if (isMatchingOrg(p)) {
            fetchPurchases(orgId);
            fetchSuppliers(orgId);
            fetchTransactions(orgId);
            fetchItems(orgId);
            fetchStockSummaries(orgId);
          }
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'customer_returns' }, (p) => {
          if (isMatchingOrg(p)) {
            fetchCustomerReturns(orgId);
            fetchTransactions(orgId);
            fetchItems(orgId);
            fetchStockSummaries(orgId);
            fetchCustomers(orgId);
          }
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'expense_entries' }, (p) => {
          if (isMatchingOrg(p)) fetchExpenses(orgId);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'customers' }, (p) => {
          if (!isMatchingOrg(p)) return;

          if (p.eventType === 'DELETE' && p.old?.id) {
            const deletedId = String(p.old.id);
            customersFetchSeqRef.current += 1;
            setCustomers((prev) => prev.filter((c) => c.id !== deletedId));
            clearDeletedCustomerCaches(orgId, { id: deletedId });
          } else if (p.eventType === 'INSERT' && p.new?.id) {
            const inserted = p.new as Customer;
            customersFetchSeqRef.current += 1;
            setCustomers((prev) =>
              sortCustomersNewestFirst([inserted, ...prev.filter((c) => c.id !== inserted.id)], {
                reverseInput: false,
              })
            );
          } else if (p.eventType === 'UPDATE' && p.new?.id) {
            const updated = p.new as Customer;
            customersFetchSeqRef.current += 1;
            setCustomers((prev) =>
              sortCustomersNewestFirst(
                prev.map((c) => (c.id === updated.id ? { ...c, ...updated } : c)),
                { reverseInput: false }
              )
            );
          }

          fetchCustomers(orgId);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'suppliers' }, (p) => {
          if (isMatchingOrg(p)) fetchSuppliers(orgId);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'payments' }, (p) => {
          if (isMatchingOrg(p)) {
            fetchPayments(orgId);
            fetchCustomers(orgId);
            fetchSuppliers(orgId);
          }
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'stock_summaries' }, (p) => {
          if (isMatchingOrg(p)) {
            fetchItems(orgId);
            fetchStockSummaries(orgId);
            fetchTransactions(orgId);
          }
        })
        .subscribe((status, err) => {
          if (isUnmounted) return;
          if (status === 'SUBSCRIBED') {
            console.log(`[Realtime] Subscribed to org tables (${orgId})`);
            if (hasSubscribedOnce) {
              refreshAll(orgId);
            }
            hasSubscribedOnce = true;
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            console.warn(`[Realtime] Subscription ${status}:`, err);
            if (!reconnectTimer) {
              reconnectTimer = setTimeout(() => {
                reconnectTimer = null;
                subscribeRealtime();
                refreshAll(orgId);
              }, 3000);
            }
          }
        });

      activeChannel = channel;
    };

    subscribeRealtime();

    return () => {
      isUnmounted = true;
      unsubscribeLocal();
      window.removeEventListener('focus', handleWindowFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
      clearInterval(pollingInterval);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (activeChannel) supabase.removeChannel(activeChannel);
    };
  }, [
    currentOrgId,
    refreshAll,
    fetchItems,
    fetchLocations,
    fetchCategories,
    fetchTransactions,
    fetchSales,
    fetchPurchases,
    fetchCustomerReturns,
    fetchStockSummaries,
    fetchExpenses,
    fetchCustomers,
    fetchSuppliers,
    fetchPayments,
  ]);

  return (
    <RealtimeDataContext.Provider
      value={{
        items: reconciledStock.items,
        locations,
        categories,
        transactions,
        sales,
        purchases,
        customerReturns,
        stockSummaries: reconciledStock.stockSummaries,
        expenses,
        customers,
        suppliers,
        payments,
        loading,
        refreshData: () => (currentOrg ? refreshAll(currentOrg.id) : Promise.resolve()),
        refreshItems: () => (currentOrg ? fetchItems(currentOrg.id) : Promise.resolve()),
        refreshTransactions: () => (currentOrg ? fetchTransactions(currentOrg.id) : Promise.resolve()),
        refreshSales: () => (currentOrg ? fetchSales(currentOrg.id) : Promise.resolve()),
        refreshPurchases: () => (currentOrg ? fetchPurchases(currentOrg.id) : Promise.resolve()),
        refreshCustomers: () => (currentOrg ? fetchCustomers(currentOrg.id) : Promise.resolve()),
        refreshSuppliers: () => (currentOrg ? fetchSuppliers(currentOrg.id) : Promise.resolve()),
        refreshPayments: () => (currentOrg ? fetchPayments(currentOrg.id) : Promise.resolve()),
        refreshExpenses: () => (currentOrg ? fetchExpenses(currentOrg.id) : Promise.resolve()),
      }}
    >
      {children}
    </RealtimeDataContext.Provider>
  );
}

export function useRealtimeData() {
  const context = useContext(RealtimeDataContext);
  if (context === undefined) {
    throw new Error('useRealtimeData must be used within a RealtimeDataProvider');
  }
  return context;
}
