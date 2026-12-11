import { endOfDay, startOfDay, startOfMonth, subDays } from 'date-fns';
import { Item, Sale } from '../types';

export type DashboardPeriodFilter = 'today' | '7d' | '30d' | 'this_month';

export interface DateRangeInput {
  start: Date | null;
  end: Date | null;
}

const EXCLUDED_SALE_STATUSES = new Set([
  'cancelled',
  'canceled',
  'void',
  'voided',
  'deleted',
  'draft',
]);

const NON_SALE_LEDGER_TYPES = new Set([
  'payment_received',
  'balance_added',
  'write_off',
  'return_refund',
  'payment_made',
  'sale_due_added',
  'sale_due_updated',
  'purchase_due_added',
  'add_due',
  'collect_payment',
  'reduce_balance',
  'ledger_adjustment',
  'adjustment',
  'payment',
  'receipt',
  'reversal',
  'refund',
  'return',
]);

function normalizeNumericEpoch(raw: number): number | null {
  if (!Number.isFinite(raw) || raw <= 0) return null;
  // Normalize Unix epoch seconds (1e9..1e12) to milliseconds.
  if (raw >= 1e9 && raw < 1e12) {
    return Math.round(raw * 1000);
  }
  return raw;
}

/**
 * Normalizes numbers, Date instances, ISO/date strings, and Firestore-like
 * Timestamp objects ({ toMillis }, { toDate }, { seconds, nanoseconds }, { _seconds })
 * into local epoch milliseconds.
 */
export function normalizeTimestampMs(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;

  if (typeof value === 'number') {
    return normalizeNumericEpoch(value);
  }

  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }

  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.toMillis === 'function') {
      const ms = Number((obj.toMillis as () => unknown)());
      return normalizeNumericEpoch(ms);
    }
    if (typeof obj.toDate === 'function') {
      const d = (obj.toDate as () => unknown)();
      if (d instanceof Date) {
        const ms = d.getTime();
        return Number.isFinite(ms) ? ms : null;
      }
    }
    const rawSeconds =
      typeof obj.seconds === 'number'
        ? obj.seconds
        : typeof obj._seconds === 'number'
          ? obj._seconds
          : null;
    if (rawSeconds !== null && Number.isFinite(rawSeconds)) {
      const rawNanos =
        typeof obj.nanoseconds === 'number'
          ? obj.nanoseconds
          : typeof obj._nanoseconds === 'number'
            ? obj._nanoseconds
            : 0;
      return Math.round(rawSeconds * 1000 + Math.floor(rawNanos / 1e6));
    }
    return null;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;

    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      return normalizeNumericEpoch(Number(trimmed));
    }

    // Parse date-only strings (YYYY-MM-DD) as local midnight to prevent UTC timezone shifts across month boundaries.
    const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (dateOnlyMatch) {
      const year = Number(dateOnlyMatch[1]);
      const month = Number(dateOnlyMatch[2]);
      const day = Number(dateOnlyMatch[3]);
      const localDate = new Date(year, month - 1, day, 0, 0, 0, 0);
      if (
        localDate.getFullYear() === year &&
        localDate.getMonth() === month - 1 &&
        localDate.getDate() === day
      ) {
        return localDate.getTime();
      }
      return null;
    }

    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

/**
 * Extracts and normalizes the timestamp (in ms) from a sale or transaction record.
 */
export function getRecordTimestampMs(record: Record<string, any> | null | undefined): number | null {
  if (!record || typeof record !== 'object') return null;

  const candidates = [
    record.timestamp,
    record.saleDate,
    record.sale_date,
    record.invoiceDate,
    record.invoice_date,
    record.date,
    record.createdAt,
    record.created_at,
  ];

  for (const candidate of candidates) {
    const normalized = normalizeTimestampMs(candidate);
    if (normalized !== null) return normalized;
  }

  return null;
}

/**
 * Computes exact inclusive [startMs, endMs] bounds in local time for the Dashboard period filter.
 */
export function getDashboardPeriodBounds(
  periodFilter: DashboardPeriodFilter,
  customRange: DateRangeInput,
  now: Date = new Date()
): { startMs: number; endMs: number } {
  if (customRange.start && customRange.end) {
    const a = startOfDay(customRange.start).getTime();
    const b = endOfDay(customRange.end).getTime();
    return a <= b ? { startMs: a, endMs: b } : { startMs: startOfDay(customRange.end).getTime(), endMs: endOfDay(customRange.start).getTime() };
  }

  if (customRange.start && !customRange.end) {
    return {
      startMs: startOfDay(customRange.start).getTime(),
      endMs: endOfDay(customRange.start).getTime(),
    };
  }

  switch (periodFilter) {
    case 'today':
      return {
        startMs: startOfDay(now).getTime(),
        endMs: endOfDay(now).getTime(),
      };
    case 'this_month':
      return {
        startMs: startOfMonth(now).getTime(),
        endMs: now.getTime(),
      };
    case '30d':
      return {
        startMs: startOfDay(subDays(now, 29)).getTime(),
        endMs: endOfDay(now).getTime(),
      };
    case '7d':
    default:
      return {
        startMs: startOfDay(subDays(now, 6)).getTime(),
        endMs: endOfDay(now).getTime(),
      };
  }
}

export function isTimestampInBounds(
  timestampMs: number | null,
  bounds: { startMs: number; endMs: number }
): boolean {
  if (timestampMs === null || !Number.isFinite(timestampMs)) return false;
  return timestampMs >= bounds.startMs && timestampMs <= bounds.endMs;
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Extracts the exact final invoice/sale amount (grandTotal / totalAmount) from a Sale record.
 */
export function getSaleTotalAmount(sale: Sale & Record<string, any>): number {
  const grandTotal = toFiniteNumber(sale?.grandTotal);
  if (grandTotal !== null) return grandTotal;

  const totalAmount = toFiniteNumber(sale?.totalAmount);
  if (totalAmount !== null) return totalAmount;

  return 0;
}

/**
 * Returns true only for active, non-deleted, non-voided actual sale records
 * (excluding manual Add Due / Collect Payment / ledger adjustments).
 */
export function isValidSaleRecord(sale: (Sale & Record<string, any>) | null | undefined): boolean {
  if (!sale || typeof sale !== 'object') return false;

  const status = String(sale.status || '').trim().toLowerCase();
  if (EXCLUDED_SALE_STATUSES.has(status)) return false;

  if (
    sale.isDeleted === true ||
    sale.deleted === true ||
    Boolean(sale.deletedAt) ||
    sale.isVoid === true ||
    sale.voided === true ||
    sale.isDraft === true ||
    sale.isLedgerAdjustment === true ||
    sale.isAdjustment === true ||
    sale.isManualDue === true
  ) {
    return false;
  }

  const typeCandidates = [
    sale.type,
    sale.recordType,
    sale.entryType,
    sale.transactionType,
    sale.direction,
    sale.kind,
  ];
  for (const rawType of typeCandidates) {
    if (typeof rawType === 'string') {
      const normalized = rawType.trim().toLowerCase();
      if (NON_SALE_LEDGER_TYPES.has(normalized)) return false;
    }
  }

  const amount = toFiniteNumber(sale.grandTotal) ?? toFiniteNumber(sale.totalAmount);
  if (amount === null || amount < 0) return false;

  return true;
}

/**
 * Filters out invalid, cancelled, deleted, voided, and non-sale records,
 * and deduplicates sales by `id`.
 */
export function getValidUniqueSales(sales: Sale[] | null | undefined): Sale[] {
  if (!Array.isArray(sales) || sales.length === 0) return [];

  const seenIds = new Set<string>();
  const result: Sale[] = [];

  for (const sale of sales) {
    if (!isValidSaleRecord(sale as Sale & Record<string, any>)) continue;
    if (sale.id) {
      if (seenIds.has(sale.id)) continue;
      seenIds.add(sale.id);
    }
    result.push(sale);
  }

  return result;
}

export function filterSalesByBounds(
  sales: Sale[],
  bounds: { startMs: number; endMs: number }
): Sale[] {
  return sales.filter((sale) => isTimestampInBounds(getRecordTimestampMs(sale), bounds));
}

export function roundCurrency(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function sumSalesTotalAmount(sales: Sale[]): number {
  const total = sales.reduce(
    (sum, sale) => sum + getSaleTotalAmount(sale as Sale & Record<string, any>),
    0
  );
  return roundCurrency(total);
}

/**
 * Calculates gross profit for a single sale using each line's pre-tax revenue
 * minus the product's base cost (`item.basePrice * quantity`), matching customer & ledger profit logic.
 */
export function getSaleProfit(sale: Sale, itemsById: Map<string, Item>): number {
  let profit = 0;
  const lines = Array.isArray(sale.items) ? sale.items : [];

  for (const line of lines) {
    const qty = Number(line.quantity) || 0;
    const lineRevenue =
      line.unitPrice !== undefined && line.unitPrice !== null
        ? (Number(line.unitPrice) || 0) * qty
        : Number(line.subtotal) || 0;
    const item = itemsById.get(line.itemId);
    const lineCost = (Number(item?.basePrice) || 0) * qty;
    profit += lineRevenue - lineCost;
  }

  return roundCurrency(profit);
}

/**
 * Calculates gross profit for a list of valid sales using each line's pre-tax revenue
 * minus the product's base cost (`item.basePrice * quantity`), matching customer & ledger profit logic.
 */
export function sumSalesProfit(sales: Sale[], itemsById: Map<string, Item>): number {
  const totalProfit = sales.reduce((sum, sale) => sum + getSaleProfit(sale, itemsById), 0);
  return roundCurrency(totalProfit);
}
