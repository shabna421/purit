import React, { useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  Upload,
  X,
} from 'lucide-react';
import { useAuth, useTenancy } from '../contexts';
import { useRealtimeData } from '../contexts/RealtimeDataContext';
import { useNotifications } from '../notifications';
import { expenseService } from '../services/expenseService';
import { formatCurrency } from '../utils/currency';
import {
  downloadSampleExpenseCsv,
  ExpenseCsvParseResult,
  parseExpenseCsv,
} from '../utils/expenseCsvImport';
import { getCategoryChipStyle, getHandledByChipStyle } from './ExpenseEntryModal';

interface ExpenseCsvImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImported?: () => void;
}

export const ExpenseCsvImportModal: React.FC<ExpenseCsvImportModalProps> = ({
  isOpen,
  onClose,
  onImported,
}) => {
  const { currentOrg, membership } = useTenancy();
  const { user } = useAuth();
  const { refreshExpenses } = useRealtimeData();
  const { success, error: notifyError } = useNotifications();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedFileName, setSelectedFileName] = useState<string>('');
  const [parseResult, setParseResult] = useState<ExpenseCsvParseResult | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [importing, setImporting] = useState(false);
  const [showSkippedDetails, setShowSkippedDetails] = useState(false);

  const resetState = () => {
    setSelectedFileName('');
    setParseResult(null);
    setIsDragging(false);
    setShowSkippedDetails(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleClose = () => {
    if (importing) return;
    resetState();
    onClose();
  };

  const handleFile = async (file?: File) => {
    if (!file) return;

    const isCsv =
      file.name.toLowerCase().endsWith('.csv') ||
      file.type === 'text/csv' ||
      file.type === 'application/vnd.ms-excel';

    if (!isCsv) {
      notifyError('Please upload a valid .csv file.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    try {
      const text = await file.text();
      const result = parseExpenseCsv(text);
      setSelectedFileName(file.name);
      setParseResult(result);
      setShowSkippedDetails(result.skippedRows.length > 0 && result.validRows.length === 0);
    } catch (err) {
      console.error('Failed to read CSV file:', err);
      notifyError('Failed to read the selected CSV file.');
    }
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    void handleFile(file);
  };

  const previewSummary = useMemo(() => {
    if (!parseResult) {
      return { totalAmount: 0, expenseCount: 0, investmentCount: 0 };
    }
    let totalAmount = 0;
    let expenseCount = 0;
    let investmentCount = 0;
    for (const row of parseResult.validRows) {
      totalAmount += row.amount;
      if (row.type === 'investment') {
        investmentCount += 1;
      } else {
        expenseCount += 1;
      }
    }
    return { totalAmount, expenseCount, investmentCount };
  }, [parseResult]);

  const handleImportAll = async () => {
    if (!currentOrg || !user) {
      notifyError('Organization or user session is not ready. Please try again.');
      return;
    }

    if (!parseResult || parseResult.validRows.length === 0) {
      notifyError('No valid expense rows found to import.');
      return;
    }

    setImporting(true);
    try {
      const userRole = user.uid === currentOrg.ownerId ? 'owner' : (membership?.role || 'employee');
      const entriesToCreate = parseResult.validRows.map((row) => ({
        amount: row.amount,
        entryDate: row.entryDate,
        name: row.name,
        type: row.type,
        category: row.category,
        handledBy: row.handledBy,
        note: row.note,
        userRole,
      }));

      const created = await expenseService.createEntriesBulk(
        currentOrg.id,
        user.uid,
        entriesToCreate
      );

      onImported?.();
      await refreshExpenses();

      const count = created.length;
      success(`${count} ${count === 1 ? 'expense' : 'expenses'} imported`);
      resetState();
      onClose();
    } catch (err) {
      const errorMessage =
        err instanceof Error
          ? err.message
          : typeof err === 'object' && err !== null && 'message' in err
            ? String((err as { message: unknown }).message)
            : '';
      console.error('Bulk CSV import failed:', err);
      notifyError(errorMessage || 'Failed to import expenses from CSV.');
    } finally {
      setImporting(false);
    }
  };

  const currency = currentOrg?.settings.currency;

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={handleClose}
            className="absolute inset-0 bg-zinc-900/45 backdrop-blur-sm"
          />
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            className="relative flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl shadow-zinc-900/20 sm:rounded-3xl"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-4 border-b border-zinc-100 px-5 py-4 sm:px-6">
              <div>
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-orange-50 text-orange-600">
                    <FileSpreadsheet className="h-4 w-4" />
                  </span>
                  <h3 className="text-lg font-bold text-zinc-900">Upload Expense CSV</h3>
                </div>
                <p className="mt-1 text-xs text-zinc-500 sm:text-sm">
                  Import multiple expenses or investments at once from a ChatGPT, Claude, or Excel CSV file.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={downloadSampleExpenseCsv}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs font-semibold text-zinc-700 transition-colors hover:border-orange-200 hover:bg-orange-50 hover:text-orange-700"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download Sample CSV
                </button>
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={importing}
                  aria-label="Close CSV import modal"
                  className="rounded-xl p-2 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-50"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            {/* Body */}
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 sm:px-6">
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  void handleFile(file);
                }}
              />

              {/* Dropzone */}
              <div
                onDragOver={(event) => {
                  event.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={(event) => {
                  event.preventDefault();
                  setIsDragging(false);
                }}
                onDrop={handleDrop}
                onClick={() => !importing && fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(event) => {
                  if ((event.key === 'Enter' || event.key === ' ') && !importing) {
                    event.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                className={`cursor-pointer rounded-2xl border-2 border-dashed p-5 text-center transition-all ${
                  isDragging
                    ? 'border-orange-400 bg-orange-50/80'
                    : 'border-zinc-200 bg-zinc-50/70 hover:border-orange-300 hover:bg-orange-50/40'
                }`}
              >
                <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-white text-orange-500 shadow-sm">
                  <Upload className="h-5 w-5" />
                </div>
                {selectedFileName ? (
                  <div className="mt-3">
                    <p className="text-sm font-bold text-zinc-900">{selectedFileName}</p>
                    <p className="mt-0.5 text-xs text-zinc-500">
                      Click or drag another <code className="rounded bg-zinc-200/70 px-1 py-0.5">.csv</code> file to replace
                    </p>
                  </div>
                ) : (
                  <div className="mt-3">
                    <p className="text-sm font-semibold text-zinc-800">
                      Click to choose a <span className="text-orange-600">.csv file</span> or drag and drop it here
                    </p>
                    <p className="mt-1 text-xs text-zinc-500">
                      Columns: <span className="font-medium text-zinc-700">Date</span>,{' '}
                      <span className="font-medium text-zinc-700">Category</span>,{' '}
                      <span className="font-medium text-zinc-700">Handled By</span>,{' '}
                      <span className="font-medium text-zinc-700">Amount</span>,{' '}
                      <span className="font-medium text-zinc-700">Remark</span>,{' '}
                      <span className="font-medium text-zinc-700">Entry Type</span>
                    </p>
                  </div>
                )}
              </div>

              {/* Parse Error */}
              {parseResult?.error && (
                <div className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{parseResult.error}</span>
                </div>
              )}

              {/* Preview Summary & Table */}
              {parseResult && !parseResult.error && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-zinc-200 bg-zinc-50/70 px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-800">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {parseResult.validRows.length} valid {parseResult.validRows.length === 1 ? 'row' : 'rows'} ready
                      </span>
                      {parseResult.skippedRows.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowSkippedDetails((prev) => !prev)}
                          className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-800 transition-colors hover:bg-amber-200"
                        >
                          <AlertTriangle className="h-3.5 w-3.5" />
                          {parseResult.skippedRows.length} skipped ({showSkippedDetails ? 'hide' : 'view'})
                        </button>
                      )}
                    </div>
                    {parseResult.validRows.length > 0 && (
                      <div className="text-xs font-semibold text-zinc-700 sm:text-sm">
                        Total: <span className="font-bold text-zinc-900">{formatCurrency(previewSummary.totalAmount, currency)}</span>
                      </div>
                    )}
                  </div>

                  {showSkippedDetails && parseResult.skippedRows.length > 0 && (
                    <div className="max-h-32 overflow-y-auto rounded-2xl border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-900">
                      <p className="mb-1.5 font-bold uppercase tracking-wider text-amber-800">
                        Skipped Rows
                      </p>
                      <ul className="space-y-1">
                        {parseResult.skippedRows.map((skipped) => (
                          <li key={skipped.rowNumber}>
                            <span className="font-semibold">Row {skipped.rowNumber}:</span> {skipped.reason}{' '}
                            <span className="text-amber-700">({skipped.rawPreview})</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {parseResult.validRows.length > 0 ? (
                    <div className="overflow-hidden rounded-2xl border border-zinc-200">
                      <div className="max-h-72 overflow-auto">
                        <table className="min-w-full divide-y divide-zinc-200 text-left text-xs sm:text-sm">
                          <thead className="sticky top-0 z-10 bg-zinc-50 text-[11px] font-bold uppercase tracking-wider text-zinc-500">
                            <tr>
                              <th className="px-3 py-2.5">#</th>
                              <th className="px-3 py-2.5">Date</th>
                              <th className="px-3 py-2.5">Category</th>
                              <th className="px-3 py-2.5">Handled By</th>
                              <th className="px-3 py-2.5">Type</th>
                              <th className="px-3 py-2.5 text-right">Amount</th>
                              <th className="px-3 py-2.5">Remark</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-100 bg-white">
                            {parseResult.validRows.map((row) => (
                              <tr key={row.rowNumber} className="hover:bg-zinc-50/70">
                                <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs text-zinc-400">
                                  {row.rowNumber}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-zinc-700">
                                  {row.dateLabel}
                                  {row.dateDefaultedToToday && (
                                    <span className="ml-1 text-[10px] text-zinc-400">(today)</span>
                                  )}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5">
                                  <span
                                    className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                                      getCategoryChipStyle(row.category).badge
                                    }`}
                                  >
                                    {row.category}
                                  </span>
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5">
                                  {row.handledBy ? (
                                    <span
                                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                                        getHandledByChipStyle(row.handledBy).badge
                                      }`}
                                    >
                                      {row.handledBy}
                                    </span>
                                  ) : (
                                    <span className="text-zinc-400">—</span>
                                  )}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5">
                                  <span
                                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                                      row.type === 'expense'
                                        ? 'bg-red-100 text-red-700'
                                        : 'bg-green-100 text-green-700'
                                    }`}
                                  >
                                    {row.type}
                                  </span>
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-right font-bold text-zinc-900">
                                  {formatCurrency(row.amount, currency)}
                                </td>
                                <td className="max-w-[14rem] truncate px-3 py-2.5 text-zinc-600" title={row.note || ''}>
                                  {row.note || <span className="text-zinc-300">—</span>}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-zinc-200 bg-zinc-50 p-6 text-center text-sm text-zinc-500">
                      No valid expense rows could be parsed from this file. Check the skipped rows above or download the sample CSV.
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-between gap-3 border-t border-zinc-100 bg-zinc-50/50 px-5 py-3.5 sm:px-6">
              <p className="hidden text-xs text-zinc-400 sm:block">
                Invalid or blank rows are skipped automatically before saving.
              </p>
              <div className="ml-auto flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={importing}
                  className="rounded-xl border border-zinc-200 bg-white px-4 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleImportAll}
                  disabled={importing || !parseResult || parseResult.validRows.length === 0}
                  className="inline-flex items-center gap-2 rounded-xl bg-orange-500 px-4 py-2 text-sm font-semibold text-white shadow-lg shadow-orange-100 transition-colors hover:bg-orange-600 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {importing ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Importing...
                    </>
                  ) : (
                    <>
                      <Upload className="h-4 w-4" />
                      Import All{parseResult?.validRows.length ? ` (${parseResult.validRows.length})` : ''}
                    </>
                  )}
                </button>
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
