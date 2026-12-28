import React, { useEffect, useMemo, useRef, useState } from 'react';
import { format, isSameDay, parseISO, startOfDay, startOfMonth } from 'date-fns';
import { Calendar, Download, FileText, Loader2, Receipt, Table2 } from 'lucide-react';
import { PremiumRangeCalendar } from '../components/PremiumRangeCalendar';
import { useTenancy } from '../contexts';
import { useRealtimeData } from '../contexts/RealtimeDataContext';
import { useNotifications } from '../notifications';
import { formatCurrency } from '../utils/currency';
import {
  buildSalesExportData,
  buildSalesReportFilename,
  createSalesReportPdfExport,
  ExportDatePreset,
  exportSalesToPdf,
  filterSalesForExport,
  getPresetDateInputs,
} from '../utils/excelExport';
import { sharePdfViaWhatsApp } from '../utils/whatsappShare';
import { WhatsAppIcon } from '../components/WhatsAppIcon';

const PRESET_OPTIONS: Array<{ id: Exclude<ExportDatePreset, 'custom'>; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: 'this_month', label: 'This Month' },
  { id: 'all_time', label: 'All Time' },
];

function parseSafeDate(dateStr: string): Date | null {
  if (!dateStr) return null;
  const parsed = parseISO(dateStr);
  return Number.isNaN(parsed.getTime()) ? null : startOfDay(parsed);
}

export function DownloadDataPage() {
  const { currentOrg } = useTenancy();
  const { sales, customers, items, loading } = useRealtimeData();
  const { success, error: notifyError } = useNotifications();

  const initialDates = useMemo(() => getPresetDateInputs('this_month'), []);
  const [preset, setPreset] = useState<ExportDatePreset>('this_month');
  const [startDate, setStartDate] = useState<string>(initialDates.startDate);
  const [endDate, setEndDate] = useState<string>(initialDates.endDate);
  const [exporting, setExporting] = useState(false);
  const [sharingWhatsApp, setSharingWhatsApp] = useState(false);

  // Cash & Credit PremiumRangeCalendar state
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const [calendarMonth, setCalendarMonth] = useState<Date>(() => startOfMonth(new Date()));
  const [customRange, setCustomRange] = useState<{ start: Date | null; end: Date | null }>({
    start: null,
    end: null,
  });
  const calendarContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isCalendarOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (calendarContainerRef.current && !calendarContainerRef.current.contains(event.target as Node)) {
        setIsCalendarOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsCalendarOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleEscape);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isCalendarOpen]);

  const handleSelectPreset = (nextPreset: Exclude<ExportDatePreset, 'custom'>) => {
    setPreset(nextPreset);
    setCustomRange({ start: null, end: null });
    setIsCalendarOpen(false);
    const nextDates = getPresetDateInputs(nextPreset);
    setStartDate(nextDates.startDate);
    setEndDate(nextDates.endDate);
  };

  const handleToggleCustomCalendar = () => {
    if (preset !== 'custom') {
      setPreset('custom');
      setCustomRange({ start: null, end: null });
      setStartDate('');
      setEndDate('');
      setCalendarMonth(startOfMonth(new Date()));
      setIsCalendarOpen(true);
      return;
    }

    if (!isCalendarOpen && customRange.start) {
      setCalendarMonth(startOfMonth(customRange.start));
    }
    setIsCalendarOpen((prev) => !prev);
  };

  const customersById = useMemo(
    () => new Map(customers.map((customer) => [customer.id, customer])),
    [customers]
  );
  const itemsById = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items]
  );

  const { matchingSales, isValidRange } = useMemo(
    () => filterSalesForExport(sales, preset, startDate, endDate),
    [sales, preset, startDate, endDate]
  );

  const { rows: previewRows, summary: previewSummary } = useMemo(
    () =>
      buildSalesExportData(matchingSales, customersById, itemsById, {
        deletedCustomerNames: currentOrg?.settings?.deletedCustomerNames,
        orgId: currentOrg?.id,
      }),
    [matchingSales, customersById, itemsById, currentOrg]
  );

  const previewFilename = useMemo(
    () => buildSalesReportFilename(preset, startDate, endDate),
    [preset, startDate, endDate]
  );

  const activePeriodLabel = useMemo(() => {
    if (preset === 'all_time') return 'All Dates';
    if (startDate && endDate) {
      const s = parseSafeDate(startDate);
      const e = parseSafeDate(endDate);
      if (s && e) {
        return isSameDay(s, e)
          ? format(s, 'dd MMM yyyy')
          : `${format(s, 'dd MMM yyyy')} – ${format(e, 'dd MMM yyyy')}`;
      }
    }
    return preset === 'custom' ? 'Select From & To dates' : '';
  }, [preset, startDate, endDate]);

  const currency = currentOrg?.settings?.currency;

  const handleDownload = () => {
    if (!isValidRange) {
      notifyError('Please select and confirm a valid date range first.');
      return;
    }
    if (matchingSales.length === 0) {
      notifyError('No bills found in the selected date range.');
      return;
    }

    setExporting(true);
    try {
      const result = exportSalesToPdf({
        sales: matchingSales,
        customers,
        items,
        preset,
        startDate,
        endDate,
        organizationName: currentOrg?.settings?.storeName || currentOrg?.name || 'Purit',
        organizationSubtitle: currentOrg?.settings?.tagline,
        sellerPhone: currentOrg?.settings?.phone,
        sellerEmail: currentOrg?.settings?.email,
        sellerGstin: currentOrg?.settings?.gstin,
        currencyCode: currency,
        deletedCustomerNames: currentOrg?.settings?.deletedCustomerNames,
        orgId: currentOrg?.id,
      });
      success(`Downloaded ${result.count} ${result.count === 1 ? 'bill' : 'bills'} to ${result.filename}`);
    } catch (err: any) {
      console.error('PDF export failed:', err);
      notifyError(err?.message || 'Failed to generate PDF file');
    } finally {
      setExporting(false);
    }
  };

  const handleShareWhatsApp = async () => {
    if (!isValidRange) {
      notifyError('Please select and confirm a valid date range first.');
      return;
    }
    if (matchingSales.length === 0) {
      notifyError('No bills found in the selected date range.');
      return;
    }

    setSharingWhatsApp(true);
    try {
      const result = createSalesReportPdfExport({
        sales: matchingSales,
        customers,
        items,
        preset,
        startDate,
        endDate,
        organizationName: currentOrg?.settings?.storeName || currentOrg?.name || 'Purit',
        organizationSubtitle: currentOrg?.settings?.tagline,
        sellerPhone: currentOrg?.settings?.phone,
        sellerEmail: currentOrg?.settings?.email,
        sellerGstin: currentOrg?.settings?.gstin,
        currencyCode: currency,
        deletedCustomerNames: currentOrg?.settings?.deletedCustomerNames,
        orgId: currentOrg?.id,
      });

      await sharePdfViaWhatsApp({
        blob: result.blob,
        filename: result.filename,
      });
    } catch (err: any) {
      console.error('WhatsApp PDF share failed:', err);
      notifyError(err?.message || 'Failed to share PDF via WhatsApp');
    } finally {
      setSharingWhatsApp(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-5 pb-6">
      {/* Page Header */}
      <header className="flex min-w-0 items-center gap-3">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600 ring-1 ring-emerald-200/80">
          <FileText className="h-5 w-5" />
        </div>
        <h1 className="truncate text-xl sm:text-2xl font-bold tracking-tight text-zinc-900">
          Download Data
        </h1>
      </header>

      {/* Time Period Selector Card */}
      <section className="rounded-3xl border border-zinc-200/90 bg-white p-4 sm:p-6 shadow-2xs space-y-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-zinc-400">
            Time Period
          </span>
        </div>

        <div ref={calendarContainerRef} className="relative sm:static flex flex-wrap items-center gap-2">
          {PRESET_OPTIONS.map((option) => {
            const active = preset === option.id;
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => handleSelectPreset(option.id)}
                className={`rounded-full px-4 py-2 text-xs sm:text-sm font-semibold transition-all ${
                  active
                    ? 'bg-emerald-600 text-white shadow-md shadow-emerald-200/70'
                    : 'bg-zinc-100 text-zinc-700 hover:bg-emerald-50 hover:text-emerald-700'
                }`}
              >
                {option.label}
              </button>
            );
          })}

          <div className="sm:relative">
            <button
              type="button"
              onClick={handleToggleCustomCalendar}
              aria-label="Custom range"
              title="Custom range"
              aria-expanded={preset === 'custom' && isCalendarOpen}
              className={`inline-flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-full transition-all ${
                preset === 'custom'
                  ? 'bg-emerald-600 text-white shadow-md shadow-emerald-200/70'
                  : 'bg-zinc-100 text-zinc-700 hover:bg-emerald-50 hover:text-emerald-700'
              }`}
            >
              <Calendar className="h-4 w-4" />
            </button>

            {isCalendarOpen && (
              <PremiumRangeCalendar
                month={calendarMonth}
                range={customRange}
                onMonthChange={setCalendarMonth}
                onSelectDate={(date) => {
                  if (!customRange.start || (customRange.start && customRange.end)) {
                    setCustomRange({ start: date, end: null });
                    setStartDate(format(date, 'yyyy-MM-dd'));
                    setEndDate('');
                    return;
                  }

                  if (date < customRange.start) {
                    setCustomRange({ start: date, end: customRange.start });
                    setStartDate(format(date, 'yyyy-MM-dd'));
                    setEndDate(format(customRange.start, 'yyyy-MM-dd'));
                  } else {
                    setCustomRange({ start: customRange.start, end: date });
                    setStartDate(format(customRange.start, 'yyyy-MM-dd'));
                    setEndDate(format(date, 'yyyy-MM-dd'));
                  }
                }}
                onClear={() => {
                  setCustomRange({ start: null, end: null });
                  setStartDate('');
                  setEndDate('');
                }}
                onApply={() => {
                  if (customRange.start && !customRange.end) {
                    const single = customRange.start;
                    const formatted = format(single, 'yyyy-MM-dd');
                    setCustomRange({ start: single, end: single });
                    setStartDate(formatted);
                    setEndDate(formatted);
                  }
                  setIsCalendarOpen(false);
                }}
                compact={true}
                className="absolute left-0 top-[calc(100%+0.5rem)] z-30 w-[19rem] max-w-[calc(100vw-3rem)] overflow-hidden rounded-2xl border border-zinc-200/80 bg-white/95 shadow-2xl shadow-zinc-200 backdrop-blur"
              />
            )}
          </div>
        </div>

        {/* Applied Custom Range Summary Bar when calendar is collapsed */}
        {preset === 'custom' && !isCalendarOpen && startDate && endDate && (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/60 px-4 py-3">
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                Selected Custom Range
              </p>
              <p className="truncate text-sm font-bold text-zinc-900">
                {activePeriodLabel}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (customRange.start) {
                  setCalendarMonth(startOfMonth(customRange.start));
                }
                setIsCalendarOpen(true);
              }}
              className="shrink-0 rounded-xl border border-emerald-200 bg-white px-3 py-1.5 text-xs font-bold text-emerald-700 shadow-2xs transition-colors hover:bg-emerald-50"
            >
              Change Dates
            </button>
          </div>
        )}
      </section>

      {/* Matching Records Summary Card */}
      <section className="rounded-3xl border border-zinc-200/90 bg-white p-4 sm:p-6 shadow-2xs space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-emerald-200/70 bg-emerald-50 text-emerald-600">
              {loading ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <Receipt className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium text-zinc-500">Matching Records</p>
              <p className="text-base sm:text-lg font-bold text-zinc-900">
                {loading
                  ? 'Loading bills...'
                  : !isValidRange
                    ? 'Confirm a custom date range above'
                    : `${previewSummary.count} ${previewSummary.count === 1 ? 'bill' : 'bills'} ready to export`}
              </p>
            </div>
          </div>
          <span
            className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold ${
              isValidRange && previewSummary.count > 0
                ? 'bg-emerald-100 text-emerald-700'
                : 'bg-zinc-100 text-zinc-500'
            }`}
          >
            .pdf
          </span>
        </div>

        {isValidRange && previewSummary.count > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-3 border-t border-zinc-100">
            <div className="rounded-2xl border border-zinc-100 bg-zinc-50/80 px-3.5 py-2.5">
              <p className="text-[10px] font-mono uppercase tracking-wider text-zinc-400">
                Total
              </p>
              <p className="mt-0.5 text-sm font-bold text-zinc-900 truncate">
                {formatCurrency(previewSummary.grandTotal, currency)}
              </p>
            </div>
            <div className="rounded-2xl border border-zinc-100 bg-zinc-50/80 px-3.5 py-2.5">
              <p className="text-[10px] font-mono uppercase tracking-wider text-zinc-400">
                Paid
              </p>
              <p className="mt-0.5 text-sm font-bold text-emerald-600 truncate">
                {formatCurrency(previewSummary.paidAmount, currency)}
              </p>
            </div>
            <div className="rounded-2xl border border-zinc-100 bg-zinc-50/80 px-3.5 py-2.5">
              <p className="text-[10px] font-mono uppercase tracking-wider text-zinc-400">
                Due
              </p>
              <p className="mt-0.5 text-sm font-bold text-rose-600 truncate">
                {formatCurrency(previewSummary.balanceDue, currency)}
              </p>
            </div>
            <div className="rounded-2xl border border-zinc-100 bg-zinc-50/80 px-3.5 py-2.5">
              <p className="text-[10px] font-mono uppercase tracking-wider text-zinc-400">
                Profit
              </p>
              <p className={`mt-0.5 text-sm font-bold truncate ${previewSummary.profit < 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                {formatCurrency(previewSummary.profit, currency)}
              </p>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 rounded-2xl bg-zinc-50 px-3.5 py-2.5 text-xs text-zinc-500">
          <span className="shrink-0 font-medium text-zinc-400">File name:</span>
          <span className="font-mono text-zinc-700 truncate">{previewFilename}</span>
        </div>
      </section>

      {/* Live Data Table Preview */}
      <section className="rounded-3xl border border-zinc-200/90 bg-white p-4 sm:p-6 shadow-2xs space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 border border-emerald-200/70">
              <Table2 className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-zinc-900">Table Preview</h2>
              <p className="text-xs text-zinc-500 truncate">
                {activePeriodLabel ? `${activePeriodLabel} • ` : ''}
                {isValidRange
                  ? `${previewRows.length} ${previewRows.length === 1 ? 'row' : 'rows'} matching PDF export`
                  : 'Select a date range to preview rows'}
              </p>
            </div>
          </div>
          {isValidRange && previewRows.length > 0 && (
            <span className="rounded-full bg-zinc-100 px-2.5 py-1 text-[11px] font-semibold text-zinc-600">
              PDF Layout Preview
            </span>
          )}
        </div>

        <div className="max-h-[26rem] overflow-auto rounded-2xl border border-zinc-200/90 bg-white">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
              <span>Loading matching bills...</span>
            </div>
          ) : !isValidRange ? (
            <div className="py-12 px-4 text-center text-sm text-zinc-500">
              Confirm a valid custom date range above to preview the table rows.
            </div>
          ) : previewRows.length === 0 ? (
            <div className="py-12 px-4 text-center text-sm text-zinc-500">
              No bills found for the selected time period.
            </div>
          ) : (
            <table className="w-full min-w-[820px] border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 bg-emerald-600 text-white">
                <tr className="text-[11px] font-bold uppercase tracking-wider">
                  <th className="py-2.5 px-3 whitespace-nowrap">Date</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Bill No</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Customer</th>
                  <th className="py-2.5 px-3 min-w-[14rem]">Items</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">Total</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">Paid</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">Due</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200/80 bg-white">
                {previewRows.map((row, idx) => (
                  <tr
                    key={row.id}
                    className={idx % 2 === 1 ? 'bg-zinc-50/60 hover:bg-emerald-50/30' : 'hover:bg-emerald-50/30'}
                  >
                    <td className="py-2.5 px-3 align-top whitespace-nowrap">
                      <div className="font-semibold text-zinc-900">{row.dateLabel}</div>
                      {row.timeLabel && (
                        <div className="text-[11px] text-zinc-500">{row.timeLabel}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 align-top font-semibold text-zinc-900 whitespace-nowrap">
                      {row.billNo}
                    </td>
                    <td className="py-2.5 px-3 align-top">
                      <div className="font-semibold text-zinc-900">{row.customerName}</div>
                      {row.customerShopName &&
                        row.customerShopName.trim().toLowerCase() !== row.customerName.trim().toLowerCase() && (
                          <div className="text-[11px] text-zinc-500">{row.customerShopName}</div>
                        )}
                    </td>
                    <td className="py-2.5 px-3 align-top text-zinc-700">
                      {row.itemsList.length > 0 ? (
                        <div className="space-y-0.5">
                          {row.itemsList.map((itemText, itemIdx) => (
                            <div key={itemIdx} className="leading-snug">
                              {itemText}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <span className="text-zinc-400">-</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 align-top text-right font-semibold text-zinc-900 whitespace-nowrap tabular-nums">
                      {formatCurrency(row.total, currency)}
                    </td>
                    <td
                      className={`py-2.5 px-3 align-top text-right font-semibold whitespace-nowrap tabular-nums ${
                        row.paid > 0 ? 'text-emerald-600' : 'text-zinc-400'
                      }`}
                    >
                      {formatCurrency(row.paid, currency)}
                    </td>
                    <td
                      className={`py-2.5 px-3 align-top text-right font-semibold whitespace-nowrap tabular-nums ${
                        row.due > 0 ? 'text-rose-600' : 'text-zinc-400'
                      }`}
                    >
                      {formatCurrency(row.due, currency)}
                    </td>
                    <td
                      className={`py-2.5 px-3 align-top text-right font-semibold whitespace-nowrap tabular-nums ${
                        row.profit > 0
                          ? 'text-emerald-700'
                          : row.profit < 0
                            ? 'text-rose-600'
                            : 'text-zinc-400'
                      }`}
                    >
                      {formatCurrency(row.profit, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-emerald-200 bg-emerald-50/70 font-bold text-zinc-900">
                <tr>
                  <td colSpan={4} className="py-2.5 px-3 text-[11px] uppercase tracking-wider text-emerald-800">
                    Totals ({previewSummary.count} {previewSummary.count === 1 ? 'Bill' : 'Bills'})
                  </td>
                  <td className="py-2.5 px-3 text-right whitespace-nowrap tabular-nums text-zinc-900">
                    {formatCurrency(previewSummary.grandTotal, currency)}
                  </td>
                  <td className="py-2.5 px-3 text-right whitespace-nowrap tabular-nums text-emerald-700">
                    {formatCurrency(previewSummary.paidAmount, currency)}
                  </td>
                  <td
                    className={`py-2.5 px-3 text-right whitespace-nowrap tabular-nums ${
                      previewSummary.balanceDue > 0 ? 'text-rose-600' : 'text-zinc-500'
                    }`}
                  >
                    {formatCurrency(previewSummary.balanceDue, currency)}
                  </td>
                  <td
                    className={`py-2.5 px-3 text-right whitespace-nowrap tabular-nums ${
                      previewSummary.profit >= 0 ? 'text-emerald-700' : 'text-rose-600'
                    }`}
                  >
                    {formatCurrency(previewSummary.profit, currency)}
                  </td>
                </tr>
              </tfoot>
            </table>
          )}
        </div>
      </section>

      {/* Primary Download PDF + WhatsApp Share CTAs */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={handleDownload}
          disabled={loading || exporting || sharingWhatsApp || !isValidRange || previewSummary.count === 0}
          className="flex-1 inline-flex items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 sm:px-6 py-4 text-sm sm:text-base font-bold text-white shadow-lg shadow-emerald-200/70 transition-all hover:bg-emerald-700 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none whitespace-nowrap"
        >
          {exporting ? (
            <Loader2 className="h-5 w-5 animate-spin shrink-0" />
          ) : (
            <Download className="h-5 w-5 shrink-0" />
          )}
          <span>{exporting ? 'Generating PDF...' : 'Download PDF'}</span>
        </button>

        <button
          type="button"
          onClick={handleShareWhatsApp}
          disabled={loading || exporting || sharingWhatsApp || !isValidRange || previewSummary.count === 0}
          title="Share PDF via WhatsApp"
          className="inline-flex shrink-0 items-center justify-center gap-2 rounded-2xl bg-[#25D366] px-4 sm:px-6 py-4 text-sm sm:text-base font-bold text-white shadow-lg shadow-emerald-200/70 transition-all hover:bg-[#1fb85a] active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none whitespace-nowrap"
        >
          {sharingWhatsApp ? (
            <Loader2 className="h-5 w-5 animate-spin shrink-0" />
          ) : (
            <WhatsAppIcon className="h-5 w-5 shrink-0" />
          )}
          <span>WhatsApp</span>
        </button>
      </div>
    </div>
  );
}

export default DownloadDataPage;
