import {
  endOfDay,
  endOfMonth,
  format,
  isValid,
  parseISO,
  startOfDay,
  startOfMonth,
} from 'date-fns';
import { Customer, Item, Sale } from '../types';
import { getItemDisplayName } from './items';
import { getCachedKnownCustomerName } from './customers';
import { createSalesReportPdfBlob, downloadBlob, SalesReportPdfRow } from './reporting';
import {
  getRecordTimestampMs,
  getSaleProfit,
  getSaleTotalAmount,
  getValidUniqueSales,
  isTimestampInBounds,
  roundCurrency,
} from './salesMetrics';

export type ExportDatePreset =
  | 'today'
  | 'this_month'
  | 'all_time'
  | 'custom';

export interface SalesPreviewRow extends SalesReportPdfRow {
  id: string;
  itemsSummary: string;
}

export interface SalesExportSummary {
  count: number;
  subtotal: number;
  tax: number;
  grandTotal: number;
  paidAmount: number;
  balanceDue: number;
  profit: number;
}

export function getPresetDateInputs(
  preset: Exclude<ExportDatePreset, 'custom'>,
  now: Date = new Date()
): { startDate: string; endDate: string } {
  if (preset === 'all_time') {
    return { startDate: '', endDate: '' };
  }

  let start = startOfDay(now);
  let end = endOfDay(now);

  if (preset === 'this_month') {
    start = startOfMonth(now);
    end = endOfMonth(now);
  }

  return {
    startDate: format(start, 'yyyy-MM-dd'),
    endDate: format(end, 'yyyy-MM-dd'),
  };
}

export function resolveExportDateBounds(
  preset: ExportDatePreset,
  startDate: string,
  endDate: string,
  now: Date = new Date()
): { bounds: { startMs: number; endMs: number } | null; isValidRange: boolean } {
  if (preset === 'all_time') {
    return { bounds: null, isValidRange: true };
  }

  const effectiveDates =
    preset === 'custom'
      ? { startDate, endDate }
      : getPresetDateInputs(preset, now);

  if (!effectiveDates.startDate || !effectiveDates.endDate) {
    return { bounds: null, isValidRange: false };
  }

  const parsedStart = parseISO(effectiveDates.startDate);
  const parsedEnd = parseISO(effectiveDates.endDate);

  if (!isValid(parsedStart) || !isValid(parsedEnd)) {
    return { bounds: null, isValidRange: false };
  }

  const startMs = startOfDay(parsedStart).getTime();
  const endMs = endOfDay(parsedEnd).getTime();

  if (startMs > endMs) {
    return { bounds: null, isValidRange: false };
  }

  return {
    bounds: { startMs, endMs },
    isValidRange: true,
  };
}

export function filterSalesForExport(
  sales: Sale[],
  preset: ExportDatePreset,
  startDate: string,
  endDate: string,
  now: Date = new Date()
): { matchingSales: Sale[]; isValidRange: boolean } {
  const { bounds, isValidRange } = resolveExportDateBounds(preset, startDate, endDate, now);
  if (!isValidRange) {
    return { matchingSales: [], isValidRange: false };
  }

  const validSales = getValidUniqueSales(sales);
  const filtered = bounds
    ? validSales.filter((sale) => isTimestampInBounds(getRecordTimestampMs(sale), bounds))
    : validSales;

  const sorted = [...filtered].sort((a, b) => {
    const aMs = getRecordTimestampMs(a) ?? 0;
    const bMs = getRecordTimestampMs(b) ?? 0;
    return aMs - bMs;
  });

  return { matchingSales: sorted, isValidRange: true };
}

export function getInvoiceNumberLabel(sale: Sale): string {
  if (sale.isGstBill && sale.gstBillNumber) {
    return sale.gstBillNumber;
  }
  return `#${sale.id.slice(-8).toUpperCase()}`;
}

export function getPaymentModeLabel(sale: Sale & Record<string, any>): string {
  const rawMethod = typeof sale.paymentMethod === 'string' ? sale.paymentMethod.trim() : '';
  if (rawMethod) {
    return rawMethod.charAt(0).toUpperCase() + rawMethod.slice(1).toLowerCase();
  }
  if (sale.paymentType === 'cash') return 'Cash';
  if (sale.paymentType === 'credit') return 'Credit';
  return String(sale.paymentType || 'Unknown');
}

export function formatSaleItemsList(sale: Sale, itemsById: Map<string, Item>): string[] {
  const lines = Array.isArray(sale.items) ? sale.items : [];
  if (lines.length === 0) return [];

  return lines.map((line) => {
    const item = itemsById.get(line.itemId);
    const name = getItemDisplayName(item).replace(/\\/g, '').trim();
    const unitSuffix = item?.unit ? ` ${item.unit}` : '';
    return `${name} x ${line.quantity}${unitSuffix}`;
  });
}

export function formatSaleItemsSummary(sale: Sale, itemsById: Map<string, Item>): string {
  return formatSaleItemsList(sale, itemsById).join(', ');
}

export function buildSalesExportData(
  sales: Sale[],
  customersById: Map<string, Customer>,
  itemsById: Map<string, Item>,
  options?: {
    deletedCustomerNames?: Record<string, string>;
    orgId?: string;
  }
): { rows: SalesPreviewRow[]; summary: SalesExportSummary } {
  let subtotalSum = 0;
  let taxSum = 0;
  let grandTotalSum = 0;
  let paidAmountSum = 0;
  let balanceDueSum = 0;
  let profitSum = 0;

  const rows: SalesPreviewRow[] = sales.map((sale) => {
    const customer = customersById.get(sale.customerId);
    const deletedName =
      options?.deletedCustomerNames?.[sale.customerId]?.trim() ||
      sale.customerName?.trim() ||
      getCachedKnownCustomerName(options?.orgId, sale.customerId);
    const resolvedCustomerName = customer
      ? customer.name || customer.shopName || 'Unknown Customer'
      : deletedName
        ? `Unknown Customer (${deletedName})`
        : 'Walk-in Customer';
    const timestampMs = getRecordTimestampMs(sale);
    const grandTotal = roundCurrency(getSaleTotalAmount(sale as Sale & Record<string, any>));
    const taxAmount = roundCurrency(Number(sale.taxAmount ?? sale.gstAmount) || 0);
    const subtotal = roundCurrency(Math.max(grandTotal - taxAmount, 0));
    const paidAmount = roundCurrency(Math.max(Number(sale.paidAmount) || 0, 0));
    const balanceDue = roundCurrency(Math.max(grandTotal - paidAmount, 0));
    const profit = getSaleProfit(sale, itemsById);
    const itemsList = formatSaleItemsList(sale, itemsById);

    subtotalSum += subtotal;
    taxSum += taxAmount;
    grandTotalSum += grandTotal;
    paidAmountSum += paidAmount;
    balanceDueSum += balanceDue;
    profitSum += profit;

    return {
      id: sale.id,
      dateLabel: timestampMs !== null ? format(timestampMs, 'dd MMM yyyy') : '-',
      timeLabel: timestampMs !== null ? format(timestampMs, 'HH:mm') : '',
      billNo: getInvoiceNumberLabel(sale),
      customerName: resolvedCustomerName,
      customerShopName: customer?.shopName || undefined,
      itemsList,
      itemsSummary: itemsList.join(', '),
      total: grandTotal,
      paid: paidAmount,
      due: balanceDue,
      profit,
    };
  });

  return {
    rows,
    summary: {
      count: rows.length,
      subtotal: roundCurrency(subtotalSum),
      tax: roundCurrency(taxSum),
      grandTotal: roundCurrency(grandTotalSum),
      paidAmount: roundCurrency(paidAmountSum),
      balanceDue: roundCurrency(balanceDueSum),
      profit: roundCurrency(profitSum),
    },
  };
}

export function buildSalesReportFilename(
  preset: ExportDatePreset,
  startDate: string,
  endDate: string,
  now: Date = new Date()
): string {
  if (preset === 'all_time') {
    return `Purit_Sales_Report_All_Time_${format(now, 'yyyy-MM-dd')}.pdf`;
  }

  const dates =
    preset === 'custom'
      ? { startDate, endDate }
      : getPresetDateInputs(preset, now);

  if (dates.startDate && dates.endDate) {
    return `Purit_Sales_Report_${dates.startDate}_to_${dates.endDate}.pdf`;
  }

  return `Purit_Sales_Report_${format(now, 'yyyy-MM-dd')}.pdf`;
}

export function formatExportPeriodLabel(
  preset: ExportDatePreset,
  startDate: string,
  endDate: string
): string {
  if (preset === 'all_time') return 'All Time';
  if (startDate && endDate) {
    const parsedStart = parseISO(startDate);
    const parsedEnd = parseISO(endDate);
    if (isValid(parsedStart) && isValid(parsedEnd)) {
      if (startDate === endDate) {
        return format(parsedStart, 'dd MMM yyyy');
      }
      return `${format(parsedStart, 'dd MMM yyyy')} - ${format(parsedEnd, 'dd MMM yyyy')}`;
    }
    return `${startDate} to ${endDate}`;
  }
  return format(new Date(), 'dd MMM yyyy');
}

export function createSalesReportPdfExport({
  sales,
  customers,
  items,
  preset,
  startDate,
  endDate,
  organizationName,
  organizationSubtitle,
  sellerPhone,
  sellerEmail,
  sellerGstin,
  currencyCode,
  deletedCustomerNames,
  orgId,
}: {
  sales: Sale[];
  customers: Customer[];
  items: Item[];
  preset: ExportDatePreset;
  startDate: string;
  endDate: string;
  organizationName?: string;
  organizationSubtitle?: string;
  sellerPhone?: string;
  sellerEmail?: string;
  sellerGstin?: string;
  currencyCode?: string;
  deletedCustomerNames?: Record<string, string>;
  orgId?: string;
}): { blob: Blob; filename: string; periodLabel: string; count: number; summary: SalesExportSummary } {
  const customersById = new Map(customers.map((customer) => [customer.id, customer]));
  const itemsById = new Map(items.map((item) => [item.id, item]));

  const { rows, summary } = buildSalesExportData(sales, customersById, itemsById, {
    deletedCustomerNames,
    orgId,
  });
  const filename = buildSalesReportFilename(preset, startDate, endDate);
  const periodLabel = formatExportPeriodLabel(preset, startDate, endDate);

  const blob = createSalesReportPdfBlob({
    organizationName: organizationName || 'Purit',
    organizationSubtitle,
    sellerPhone,
    sellerEmail,
    sellerGstin,
    currencyCode,
    periodLabel,
    generatedAt: new Date(),
    rows,
    summary: {
      count: summary.count,
      grandTotal: summary.grandTotal,
      paidAmount: summary.paidAmount,
      balanceDue: summary.balanceDue,
      profit: summary.profit,
    },
  });

  return { blob, filename, periodLabel, count: rows.length, summary };
}

export function exportSalesToPdf(params: Parameters<typeof createSalesReportPdfExport>[0]): {
  filename: string;
  count: number;
  summary: SalesExportSummary;
} {
  const { blob, filename, count, summary } = createSalesReportPdfExport(params);
  downloadBlob(blob, filename);
  return { filename, count, summary };
}
