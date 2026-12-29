import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  endOfDay,
  endOfMonth,
  format,
  parseISO,
  startOfDay,
  startOfMonth,
} from 'date-fns';
import {
  Calendar,
  Clock,
  HandCoins,
  Hash,
  IndianRupee,
  RefreshCw,
  Search,
  User as UserIcon,
  Wallet,
  X,
} from 'lucide-react';
import { supabase } from '../supabaseClient';
import { useAuth, useTenancy } from '../contexts';
import { useRealtimeData } from '../contexts/RealtimeDataContext';
import { Customer, PaymentRecord, Sale, User } from '../types';
import { formatCurrency } from '../utils/currency';
import { resolveSaleCustomerDisplayName } from '../utils/customers';
import { getRecordTimestampMs, isValidSaleRecord, normalizeTimestampMs } from '../utils/salesMetrics';
import { PremiumDateRangePicker } from '../components/PremiumDateRangePicker';

type DateFilterMode = 'all' | 'today' | 'this_month' | 'custom';

interface CollectionEntry {
  id: string;
  source: 'payment' | 'sale';
  customerId: string;
  customerName: string;
  customerShopName: string;
  customerExists: boolean;
  amount: number;
  dateMs: number;
  createdAtMs: number;
  paymentMode: string;
  collectedByUserId: string;
  collectedByName?: string;
  reference?: string;
  notes?: string;
}

function getFallbackUserName(email: string, fallback = 'Team Member'): string {
  if (!email) return fallback;
  const local = email.split('@')[0] || '';
  const cleaned = local.replace(/[._-]+/g, ' ').trim();
  if (!cleaned) return fallback;
  return cleaned.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatPaymentMode(raw?: string | null): string {
  const mode = (raw || 'cash').trim().toLowerCase();
  if (!mode) return 'Cash';
  if (mode === 'upi' || mode === 'gpay' || mode === 'phonepe' || mode === 'paytm') {
    return mode.toUpperCase();
  }
  if (mode === 'bank' || mode === 'bank_transfer' || mode === 'transfer' || mode === 'neft' || mode === 'imps') {
    return 'Bank';
  }
  if (mode === 'cheque' || mode === 'check') {
    return 'Cheque';
  }
  if (mode === 'card' || mode === 'debit' || mode === 'credit_card') {
    return 'Card';
  }
  if (mode === 'cash') {
    return 'Cash';
  }
  return mode.replace(/[_-]+/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function getPaymentModeBadgeClass(raw?: string | null): string {
  const mode = (raw || 'cash').trim().toLowerCase();
  if (mode === 'upi' || mode === 'gpay' || mode === 'phonepe' || mode === 'paytm') {
    return 'bg-purple-50 text-purple-700 border-purple-200/80';
  }
  if (mode === 'bank' || mode === 'bank_transfer' || mode === 'transfer' || mode === 'neft' || mode === 'imps') {
    return 'bg-blue-50 text-blue-700 border-blue-200/80';
  }
  if (mode === 'cheque' || mode === 'check') {
    return 'bg-amber-50 text-amber-700 border-amber-200/80';
  }
  if (mode === 'card' || mode === 'debit' || mode === 'credit_card') {
    return 'bg-indigo-50 text-indigo-700 border-indigo-200/80';
  }
  return 'bg-emerald-50 text-emerald-700 border-emerald-200/80';
}

function getCreatedAtMs(record: Record<string, any>): number {
  const candidates = [record.created_at, record.createdAt, record.timestamp];
  for (const c of candidates) {
    const ms = normalizeTimestampMs(c);
    if (ms !== null) return ms;
  }
  return 0;
}

export default function CollectionsPage() {
  const { user } = useAuth();
  const { currentOrg } = useTenancy();
  const { payments, sales, customers, loading, refreshData } = useRealtimeData();

  const [searchTerm, setSearchTerm] = useState('');
  const [dateFilter, setDateFilter] = useState<DateFilterMode>('all');
  const [customStartDate, setCustomStartDate] = useState<string>(() =>
    format(startOfMonth(new Date()), 'yyyy-MM-dd')
  );
  const [customEndDate, setCustomEndDate] = useState<string>(() =>
    format(new Date(), 'yyyy-MM-dd')
  );
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [userLookup, setUserLookup] = useState<Record<string, string>>({});

  const currency = currentOrg?.settings?.currency || 'INR';

  const customersById = useMemo(() => {
    const map = new Map<string, Customer>();
    customers.forEach((c) => {
      if (c?.id) map.set(c.id, c);
    });
    return map;
  }, [customers]);

  // Combine manual customer payment collections (direction === 'payment_received')
  // and upfront amounts paid during active sales (paidAmount > 0).
  // In Purit, createSale/updateSale never create 'payment_received' rows in `payments`,
  // so there is zero overlap between these two sources.
  const allCollections = useMemo<CollectionEntry[]>(() => {
    const entries: CollectionEntry[] = [];
    const seenPaymentIds = new Set<string>();
    const seenSaleIds = new Set<string>();

    for (const payment of payments as Array<PaymentRecord & Record<string, any>>) {
      if (!payment || payment.entityType !== 'customer') continue;
      if (payment.direction !== 'payment_received') continue;

      const amount = Number(payment.amount) || 0;
      if (amount <= 0) continue;

      if (payment.id) {
        if (seenPaymentIds.has(payment.id)) continue;
        seenPaymentIds.add(payment.id);
      }

      const customer = customersById.get(payment.entityId);
      const customerName = resolveSaleCustomerDisplayName({
        customerId: payment.entityId,
        customers,
        deletedCustomerNames: currentOrg?.settings?.deletedCustomerNames,
        orgId: currentOrg?.id,
        fallbackLabel: 'Unknown Customer',
      });

      const dateMs = getRecordTimestampMs(payment) ?? 0;
      const createdAtMs = getCreatedAtMs(payment);
      const rawMethod =
        payment.paymentMethod || payment.payment_method || payment.paymentMode || payment.payment_mode || 'cash';
      const rawCollectedByName =
        typeof payment.collectedBy === 'string'
          ? payment.collectedBy.trim()
          : typeof payment.collected_by === 'string'
            ? payment.collected_by.trim()
            : '';

      entries.push({
        id: `payment_${payment.id}`,
        source: 'payment',
        customerId: payment.entityId,
        customerName,
        customerShopName: customer?.shopName || '',
        customerExists: Boolean(customer),
        amount,
        dateMs,
        createdAtMs,
        paymentMode: String(rawMethod),
        collectedByUserId: payment.userId || payment.user_id || '',
        collectedByName: rawCollectedByName || undefined,
        reference: payment.referenceId ? `#${payment.referenceId.slice(-6).toUpperCase()}` : undefined,
        notes: payment.notes?.trim() || undefined,
      });
    }

    for (const sale of sales as Array<Sale & Record<string, any>>) {
      if (!isValidSaleRecord(sale)) continue;

      const paidAmount = Number(sale.paidAmount) || 0;
      if (paidAmount <= 0) continue;

      if (sale.id) {
        if (seenSaleIds.has(sale.id)) continue;
        seenSaleIds.add(sale.id);
      }

      const customer = customersById.get(sale.customerId);
      const customerName = resolveSaleCustomerDisplayName({
        customerId: sale.customerId,
        customers,
        deletedCustomerNames: currentOrg?.settings?.deletedCustomerNames,
        orgId: currentOrg?.id,
        saleCustomerName: sale.customerName,
        fallbackLabel: 'Unknown Customer',
      });

      const dateMs = getRecordTimestampMs(sale) ?? 0;
      const createdAtMs = getCreatedAtMs(sale);
      const rawMethod =
        sale.paymentMethod || sale.payment_method || sale.paymentMode || sale.payment_mode || 'cash';
      const invoiceRef =
        sale.isGstBill && sale.gstBillNumber
          ? sale.gstBillNumber
          : sale.id
            ? `#${sale.id.slice(-6).toUpperCase()}`
            : undefined;

      entries.push({
        id: `sale_${sale.id}`,
        source: 'sale',
        customerId: sale.customerId,
        customerName,
        customerShopName: customer?.shopName || '',
        customerExists: Boolean(customer),
        amount: paidAmount,
        dateMs,
        createdAtMs,
        paymentMode: String(rawMethod),
        collectedByUserId: sale.userId || sale.user_id || '',
        reference: invoiceRef,
        notes: sale.notes?.trim() || undefined,
      });
    }

    // Newest collections first (date desc, created_at desc)
    entries.sort((a, b) => {
      if (b.dateMs !== a.dateMs) return b.dateMs - a.dateMs;
      if (b.createdAtMs !== a.createdAtMs) return b.createdAtMs - a.createdAtMs;
      return b.id.localeCompare(a.id);
    });

    return entries;
  }, [payments, sales, customers, customersById, currentOrg?.id, currentOrg?.settings?.deletedCustomerNames]);

  // Resolve staff / team member names from `users` table for recorded userIds
  const uniqueUserIdsKey = useMemo(() => {
    const ids = Array.from(
      new Set(allCollections.map((entry) => entry.collectedByUserId).filter(Boolean))
    ).sort();
    return ids.join('|');
  }, [allCollections]);

  useEffect(() => {
    const userIds = uniqueUserIdsKey ? uniqueUserIdsKey.split('|') : [];
    if (userIds.length === 0) return;

    let cancelled = false;
    const loadUserNames = async () => {
      const nextLookup: Record<string, string> = {};

      if (user?.uid) {
        nextLookup[user.uid] = user.displayName || getFallbackUserName(user.email || '', 'Owner');
      }

      const idsToFetch = userIds.filter((uid) => uid !== user?.uid);
      if (idsToFetch.length > 0) {
        try {
          const { data, error } = await supabase
            .from('users')
            .select('uid, displayName, email')
            .in('uid', idsToFetch);

          if (!error && Array.isArray(data)) {
            for (const row of data as Array<Partial<User>>) {
              if (!row?.uid) continue;
              const name = (row.displayName || '').trim() || getFallbackUserName(row.email || '');
              if (name) {
                nextLookup[row.uid] = name;
              }
            }
          }
        } catch (err) {
          console.warn('Failed loading staff names for collections:', err);
        }
      }

      if (!cancelled) {
        setUserLookup((prev) => ({ ...prev, ...nextLookup }));
      }
    };

    void loadUserNames();
    return () => {
      cancelled = true;
    };
  }, [uniqueUserIdsKey, user?.uid, user?.displayName, user?.email]);

  const getCollectorName = (entry: CollectionEntry): string | null => {
    if (entry.collectedByName) return entry.collectedByName;
    if (!entry.collectedByUserId) return null;
    return userLookup[entry.collectedByUserId] || null;
  };

  // Date bounds for active filter
  const dateBounds = useMemo<{ startMs: number; endMs: number } | null>(() => {
    const now = new Date();
    if (dateFilter === 'all') return null;
    if (dateFilter === 'today') {
      return {
        startMs: startOfDay(now).getTime(),
        endMs: endOfDay(now).getTime(),
      };
    }
    if (dateFilter === 'this_month') {
      return {
        startMs: startOfMonth(now).getTime(),
        endMs: endOfMonth(now).getTime(),
      };
    }
    if (dateFilter === 'custom' && customStartDate) {
      const start = startOfDay(parseISO(customStartDate));
      const end = endOfDay(parseISO(customEndDate || customStartDate));
      return start.getTime() <= end.getTime()
        ? { startMs: start.getTime(), endMs: end.getTime() }
        : {
            startMs: startOfDay(parseISO(customEndDate || customStartDate)).getTime(),
            endMs: endOfDay(parseISO(customStartDate)).getTime(),
          };
    }
    return null;
  }, [dateFilter, customStartDate, customEndDate]);

  // Filtered entries
  const filteredCollections = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();

    return allCollections.filter((entry) => {
      if (dateBounds) {
        if (entry.dateMs < dateBounds.startMs || entry.dateMs > dateBounds.endMs) {
          return false;
        }
      }

      if (!q) return true;
      const nameMatch = entry.customerName.toLowerCase().includes(q);
      const shopMatch = entry.customerShopName.toLowerCase().includes(q);
      return nameMatch || shopMatch;
    });
  }, [allCollections, dateBounds, searchTerm]);

  // Summary metrics
  const summary = useMemo(() => {
    const now = new Date();
    const todayStart = startOfDay(now).getTime();
    const todayEnd = endOfDay(now).getTime();

    const totalCollected = filteredCollections.reduce((sum, entry) => sum + entry.amount, 0);
    const todayCollection = allCollections
      .filter((entry) => entry.dateMs >= todayStart && entry.dateMs <= todayEnd)
      .reduce((sum, entry) => sum + entry.amount, 0);

    return {
      totalCollected,
      todayCollection,
      totalEntries: filteredCollections.length,
    };
  }, [filteredCollections, allCollections]);

  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    try {
      await refreshData();
    } finally {
      setIsRefreshing(false);
    }
  };

  if (loading) {
    return (
      <div className="p-8 text-center text-zinc-500">Loading collections...</div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-zinc-900">Cash Collections</h2>
          <p className="text-sm text-zinc-500">
            Full transaction history of cash and payment collections from restaurants.
          </p>
        </div>
        <button
          type="button"
          onClick={handleManualRefresh}
          disabled={isRefreshing}
          className="inline-flex items-center justify-center gap-2 self-start sm:self-auto px-3.5 py-2 text-xs font-semibold rounded-xl border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 shadow-2xs transition-all disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 text-zinc-500 ${isRefreshing ? 'animate-spin' : ''}`} />
          <span>{isRefreshing ? 'Syncing...' : 'Sync Feed'}</span>
        </button>
      </header>

      {/* Summary Cards (2-column grid on mobile) */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <div className="col-span-2 lg:col-span-1 rounded-2xl border border-emerald-200/80 bg-emerald-50/70 p-4 shadow-sm">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[10px] font-mono uppercase tracking-[0.18em] text-emerald-700/80">
                Total Collected
              </p>
              <p className="mt-1.5 text-xl sm:text-2xl font-bold text-emerald-700 truncate">
                {formatCurrency(summary.totalCollected, currency)}
              </p>
            </div>
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-600">
              <IndianRupee className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-1.5 text-[11px] text-emerald-700/75">
            {dateFilter === 'all'
              ? 'All recorded collections'
              : dateFilter === 'today'
                ? "Filtered for today"
                : dateFilter === 'this_month'
                  ? 'Filtered for this month'
                  : 'Filtered for custom range'}
          </p>
        </div>

        <div className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[10px] font-mono uppercase tracking-[0.18em] text-zinc-400">
                Today&apos;s Collection
              </p>
              <p className="mt-1.5 text-lg sm:text-xl font-bold text-zinc-900 truncate">
                {formatCurrency(summary.todayCollection, currency)}
              </p>
            </div>
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-orange-50 text-orange-600">
              <Wallet className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-1.5 text-[11px] text-zinc-500">
            {format(new Date(), 'dd MMM yyyy')}
          </p>
        </div>

        <div className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[10px] font-mono uppercase tracking-[0.18em] text-zinc-400">
                Total Entries
              </p>
              <p className="mt-1.5 text-lg sm:text-xl font-bold text-zinc-900 truncate">
                {summary.totalEntries}
              </p>
            </div>
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-zinc-100 text-zinc-600">
              <Hash className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-1.5 text-[11px] text-zinc-500">
            Newest first
          </p>
        </div>
      </div>

      {/* Search & Date Filter Bar */}
      <div className="rounded-2xl border border-zinc-200 bg-white p-3.5 sm:p-4 shadow-sm space-y-3">
        {/* Search Bar */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search by restaurant or customer name..."
            className="w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2.5 pl-10 pr-9 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-orange-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-orange-500/20 transition-all"
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm('')}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Date Filter Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'today', label: 'Today' },
              { id: 'this_month', label: 'This Month' },
              { id: 'custom', label: 'Custom Range' },
            ] as const
          ).map((option) => {
            const active = dateFilter === option.id;
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => {
                  setDateFilter(option.id);
                  if (option.id === 'custom') {
                    setIsDatePickerOpen(true);
                  } else {
                    setIsDatePickerOpen(false);
                  }
                }}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition-all ${
                  active
                    ? 'bg-orange-500 text-white shadow-sm shadow-orange-200'
                    : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200'
                }`}
              >
                {option.id === 'custom' && <Calendar className="h-3.5 w-3.5" />}
                <span>{option.label}</span>
              </button>
            );
          })}

          {dateFilter === 'custom' && (
            <div className="w-full sm:w-auto sm:min-w-[270px]">
              <PremiumDateRangePicker
                startDate={customStartDate}
                endDate={customEndDate}
                isOpen={isDatePickerOpen}
                onOpenChange={setIsDatePickerOpen}
                onChange={(start, end) => {
                  setCustomStartDate(start);
                  setCustomEndDate(end);
                }}
                placeholder="Select date range"
                align="left"
              />
            </div>
          )}
        </div>
      </div>

      {/* Transaction List (Compact Cards, Newest First) */}
      {filteredCollections.length === 0 ? (
        <div className="rounded-2xl border border-zinc-200 bg-white px-6 py-12 text-center shadow-sm">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-zinc-100 text-zinc-400">
            <HandCoins className="h-6 w-6" />
          </div>
          <p className="text-sm font-semibold text-zinc-800">No collection entries found</p>
          <p className="mt-1 text-xs text-zinc-500">
            {searchTerm || dateFilter !== 'all'
              ? 'Try adjusting your search or date filter.'
              : 'Cash and payment collections from restaurants will appear here.'}
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredCollections.map((entry) => {
            const collectorName = getCollectorName(entry);
            const dateLabel =
              entry.dateMs > 0
                ? format(entry.dateMs, "dd MMM yyyy 'at' hh:mm a")
                : 'Date not recorded';

            return (
              <div
                key={entry.id}
                className="rounded-2xl border border-zinc-200 bg-white px-4 py-3.5 shadow-sm transition-colors hover:border-zinc-300"
              >
                {/* Top Row: Bold Restaurant / Customer Name (left) & Bold Amount in Green (right) */}
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    {entry.customerExists ? (
                      <Link
                        to={`/customers/${entry.customerId}`}
                        className="block truncate text-sm sm:text-base font-bold text-zinc-900 hover:text-orange-600 transition-colors"
                      >
                        {entry.customerName}
                      </Link>
                    ) : (
                      <p className="truncate text-sm sm:text-base font-bold text-zinc-900">
                        {entry.customerName}
                      </p>
                    )}
                  </div>
                  <p className="shrink-0 text-sm sm:text-base font-bold text-emerald-600 tabular-nums whitespace-nowrap">
                    {formatCurrency(entry.amount, currency)}
                  </p>
                </div>

                {/* Second Row: Date and Time */}
                <div className="mt-1 flex items-center gap-1.5 text-xs text-zinc-500">
                  <Clock className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  <span>{dateLabel}</span>
                </div>

                {/* Bottom Row: Payment Mode badge & Collected By */}
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold tracking-wide ${getPaymentModeBadgeClass(
                        entry.paymentMode
                      )}`}
                    >
                      {formatPaymentMode(entry.paymentMode)}
                    </span>
                    {entry.source === 'sale' && (
                      <span className="inline-flex items-center rounded-md bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-zinc-500">
                        Sale Payment{entry.reference ? ` ${entry.reference}` : ''}
                      </span>
                    )}
                  </div>

                  {collectorName && (
                    <span className="inline-flex items-center gap-1 text-xs text-zinc-500">
                      <UserIcon className="h-3 w-3 text-zinc-400" />
                      <span>
                        Collected by <span className="font-semibold text-zinc-700">{collectorName}</span>
                      </span>
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
