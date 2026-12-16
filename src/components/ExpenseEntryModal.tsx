import React, { useEffect, useRef, useState } from 'react';
import { format } from 'date-fns';
import { AnimatePresence, motion } from 'motion/react';
import { Paperclip, Plus, StickyNote, X } from 'lucide-react';
import { useAuth, useTenancy } from '../contexts';
import { useRealtimeData } from '../contexts/RealtimeDataContext';
import { useNotifications } from '../notifications';
import { expenseService } from '../services/expenseService';
import { stripUndefined } from '../services/dbUtils';
import { ExpenseCategory, ExpenseEntry, TransportationPerson } from '../types';
import { PremiumDateField } from './PremiumDateField';

export const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'Food',
  'Transportation',
  'Salary',
  'Commission',
  'Raw Material',
  'Dispenser',
  'Others',
];

const CATEGORY_CHIP_ROWS: { categories: ExpenseCategory[]; rowClassName: string }[] = [
  {
    categories: ['Food', 'Transportation', 'Salary', 'Commission'],
    rowClassName: 'flex flex-nowrap items-center justify-between gap-1 sm:gap-2',
  },
  {
    categories: ['Raw Material', 'Dispenser', 'Others'],
    rowClassName: 'flex flex-nowrap items-center gap-1.5 sm:gap-2',
  },
];

export const TRANSPORTATION_PEOPLE: TransportationPerson[] = [
  'Sinan',
  'Rimshad',
  'Salman',
  'Fadil',
];

export interface ChipStyle {
  selected: string;
  unselected: string;
  badge: string;
}

export const CATEGORY_CHIP_STYLES: Record<ExpenseCategory, ChipStyle> = {
  Food: {
    selected: 'border-orange-600 bg-orange-600 text-white shadow-sm',
    unselected: 'border-orange-200 bg-orange-100 text-orange-800 hover:bg-orange-200/80',
    badge: 'border-orange-200 bg-orange-100 text-orange-800',
  },
  Transportation: {
    selected: 'border-blue-600 bg-blue-600 text-white shadow-sm',
    unselected: 'border-blue-200 bg-blue-100 text-blue-800 hover:bg-blue-200/80',
    badge: 'border-blue-200 bg-blue-100 text-blue-800',
  },
  Salary: {
    selected: 'border-emerald-600 bg-emerald-600 text-white shadow-sm',
    unselected: 'border-emerald-200 bg-emerald-100 text-emerald-800 hover:bg-emerald-200/80',
    badge: 'border-emerald-200 bg-emerald-100 text-emerald-800',
  },
  Commission: {
    selected: 'border-purple-600 bg-purple-600 text-white shadow-sm',
    unselected: 'border-purple-200 bg-purple-100 text-purple-800 hover:bg-purple-200/80',
    badge: 'border-purple-200 bg-purple-100 text-purple-800',
  },
  'Raw Material': {
    selected: 'border-amber-600 bg-amber-600 text-white shadow-sm',
    unselected: 'border-amber-200 bg-amber-100 text-amber-800 hover:bg-amber-200/80',
    badge: 'border-amber-200 bg-amber-100 text-amber-800',
  },
  Dispenser: {
    selected: 'border-cyan-600 bg-cyan-600 text-white shadow-sm',
    unselected: 'border-cyan-200 bg-cyan-100 text-cyan-800 hover:bg-cyan-200/80',
    badge: 'border-cyan-200 bg-cyan-100 text-cyan-800',
  },
  Others: {
    selected: 'border-slate-700 bg-slate-700 text-white shadow-sm',
    unselected: 'border-slate-300 bg-slate-200 text-slate-800 hover:bg-slate-300/80',
    badge: 'border-slate-300 bg-slate-200 text-slate-800',
  },
};

export const HANDLED_BY_CHIP_STYLES: Record<TransportationPerson, ChipStyle> = {
  Sinan: {
    selected: 'border-indigo-600 bg-indigo-600 text-white shadow-sm',
    unselected: 'border-indigo-200 bg-indigo-100 text-indigo-800 hover:bg-indigo-200/80',
    badge: 'border-indigo-200 bg-indigo-100 text-indigo-800',
  },
  Rimshad: {
    selected: 'border-teal-600 bg-teal-600 text-white shadow-sm',
    unselected: 'border-teal-200 bg-teal-100 text-teal-800 hover:bg-teal-200/80',
    badge: 'border-teal-200 bg-teal-100 text-teal-800',
  },
  Salman: {
    selected: 'border-rose-600 bg-rose-600 text-white shadow-sm',
    unselected: 'border-rose-200 bg-rose-100 text-rose-800 hover:bg-rose-200/80',
    badge: 'border-rose-200 bg-rose-100 text-rose-800',
  },
  Fadil: {
    selected: 'border-violet-600 bg-violet-600 text-white shadow-sm',
    unselected: 'border-violet-200 bg-violet-100 text-violet-800 hover:bg-violet-200/80',
    badge: 'border-violet-200 bg-violet-100 text-violet-800',
  },
};

const FALLBACK_HANDLED_BY_STYLE: ChipStyle = {
  selected: 'border-slate-700 bg-slate-700 text-white shadow-sm',
  unselected: 'border-slate-200 bg-slate-100 text-slate-800 hover:bg-slate-200/80',
  badge: 'border-slate-200 bg-slate-100 text-slate-800',
};

/**
 * Returns chip styling classes for a given expense category, falling back to `Others`.
 */
export function getCategoryChipStyle(category?: string | null): ChipStyle {
  if (category && category in CATEGORY_CHIP_STYLES) {
    return CATEGORY_CHIP_STYLES[category as ExpenseCategory];
  }
  return CATEGORY_CHIP_STYLES.Others;
}

/**
 * Returns chip styling classes for a given handler name, normalizing legacy `"Fazil"` to `"Fadil"`.
 */
export function getHandledByChipStyle(person?: string | null): ChipStyle {
  const trimmed = typeof person === 'string' ? person.trim() : '';
  const normalized = trimmed.toLowerCase() === 'fazil' ? 'Fadil' : trimmed;
  if (normalized && normalized in HANDLED_BY_CHIP_STYLES) {
    return HANDLED_BY_CHIP_STYLES[normalized as TransportationPerson];
  }
  return FALLBACK_HANDLED_BY_STYLE;
}

interface ExpenseFormState {
  amount: string;
  entryDate: string;
  category: ExpenseEntry['category'];
  handledBy: string;
  note: string;
  attachmentName: string;
  attachmentDataUrl: string;
}

const createEmptyExpenseForm = (): ExpenseFormState => ({
  amount: '',
  entryDate: format(new Date(), 'yyyy-MM-dd'),
  category: 'Food',
  handledBy: '',
  note: '',
  attachmentName: '',
  attachmentDataUrl: '',
});

interface ExpenseEntryModalProps {
  isOpen: boolean;
  onClose: () => void;
  editingEntry?: ExpenseEntry | null;
  onCreatedEntry?: () => void;
}

/**
 * Shared compact modal for creating or editing an expense ledger entry.
 */
export const ExpenseEntryModal: React.FC<ExpenseEntryModalProps> = ({
  isOpen,
  onClose,
  editingEntry = null,
  onCreatedEntry,
}) => {
  const { currentOrg, membership } = useTenancy();
  const { user } = useAuth();
  const { success, error: notifyError } = useNotifications();
  const { refreshData } = useRealtimeData();

  const [form, setForm] = useState<ExpenseFormState>(createEmptyExpenseForm);
  const [saving, setSaving] = useState(false);
  const [showNoteInput, setShowNoteInput] = useState(false);
  const noteInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;

    if (editingEntry) {
      const normalizedHandledBy =
        editingEntry.handledBy?.trim().toLowerCase() === 'fazil'
          ? 'Fadil'
          : (editingEntry.handledBy || '');
      const existingNote = editingEntry.note || '';
      setForm({
        amount: String(editingEntry.amount),
        entryDate: format(editingEntry.entryDate, 'yyyy-MM-dd'),
        category: editingEntry.category,
        handledBy: normalizedHandledBy,
        note: existingNote,
        attachmentName: editingEntry.attachmentName || '',
        attachmentDataUrl: editingEntry.attachmentDataUrl || '',
      });
      setShowNoteInput(Boolean(existingNote.trim()));
    } else {
      setForm(createEmptyExpenseForm());
      setShowNoteInput(false);
    }
  }, [isOpen, editingEntry]);

  const handleClose = () => {
    if (saving) return;
    onClose();
    setForm(createEmptyExpenseForm());
    setShowNoteInput(false);
  };

  const handleToggleNote = () => {
    setShowNoteInput((prev) => {
      const next = !prev;
      if (next) {
        setTimeout(() => noteInputRef.current?.focus(), 20);
      }
      return next;
    });
  };

  const handleAttachmentChange = (file?: File) => {
    if (!file) {
      return;
    }

    if (file.size > 850000) {
      notifyError('Attachment is too large. Please keep it under 850 KB.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      setForm((prev) => ({
        ...prev,
        attachmentName: file.name,
        attachmentDataUrl: typeof reader.result === 'string' ? reader.result : '',
      }));
    };
    reader.readAsDataURL(file);
  };

  const clearAttachment = () => {
    setForm((prev) => ({ ...prev, attachmentName: '', attachmentDataUrl: '' }));
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!currentOrg || !user) {
      notifyError('Organization or user session is not ready. Please try again.');
      return;
    }

    const amount = Number(form.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      notifyError('Enter a valid amount greater than zero.');
      return;
    }

    const entryDateMs = new Date(form.entryDate).getTime();
    if (!form.entryDate || !Number.isFinite(entryDateMs)) {
      notifyError('Select a valid date.');
      return;
    }

    const resolvedName =
      editingEntry && editingEntry.name.trim() && editingEntry.name.trim() !== editingEntry.category
        ? editingEntry.name.trim()
        : form.category;

    setSaving(true);
    try {
      const trimmedHandledBy = form.handledBy.trim();
      const trimmedNote = form.note.trim();
      const userRole = user.uid === currentOrg.ownerId ? 'owner' : (membership?.role || 'employee');

      const basePayload = stripUndefined({
        amount,
        entryDate: entryDateMs,
        name: resolvedName,
        type: 'expense' as const,
        category: form.category,
        userRole,
      });

      if (editingEntry) {
        const updatePayload = stripUndefined({
          ...basePayload,
          ...(trimmedHandledBy
            ? { handledBy: trimmedHandledBy }
            : editingEntry.handledBy
              ? { handledBy: null }
              : {}),
          ...(trimmedNote
            ? { note: trimmedNote }
            : editingEntry.note
              ? { note: null }
              : {}),
          ...(form.attachmentName
            ? { attachmentName: form.attachmentName }
            : editingEntry.attachmentName
              ? { attachmentName: null }
              : {}),
          ...(form.attachmentDataUrl
            ? { attachmentDataUrl: form.attachmentDataUrl }
            : editingEntry.attachmentDataUrl
              ? { attachmentDataUrl: null }
              : {}),
        });

        await expenseService.updateEntry(currentOrg.id, editingEntry.id, updatePayload);
      } else {
        const createPayload = stripUndefined({
          ...basePayload,
          ...(trimmedHandledBy ? { handledBy: trimmedHandledBy } : {}),
          ...(trimmedNote ? { note: trimmedNote } : {}),
          ...(form.attachmentName ? { attachmentName: form.attachmentName } : {}),
          ...(form.attachmentDataUrl ? { attachmentDataUrl: form.attachmentDataUrl } : {}),
        });

        await expenseService.createEntry(currentOrg.id, user.uid, createPayload);
        onCreatedEntry?.();
      }

      onClose();
      setForm(createEmptyExpenseForm());
      setShowNoteInput(false);
      await refreshData();
      success(editingEntry ? 'Expense updated successfully.' : 'Expense saved successfully.');
    } catch (error) {
      const fallbackMessage = editingEntry ? 'Failed to update entry.' : 'Failed to save entry.';
      const errorMessage =
        error instanceof Error
          ? error.message
          : typeof error === 'object' && error !== null && 'message' in error
            ? String((error as { message: unknown }).message)
            : '';
      console.error(fallbackMessage, error);
      notifyError(errorMessage || fallbackMessage);
    } finally {
      setSaving(false);
    }
  };

  const currencySymbol =
    currentOrg?.settings.currency === 'INR' ? '₹' : (currentOrg?.settings.currency || '₹');
  const isImageAttachment = form.attachmentDataUrl.startsWith('data:image/');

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
            className="relative flex w-full max-w-md flex-col rounded-2xl bg-white shadow-2xl shadow-zinc-900/20 sm:rounded-3xl"
          >
            {/* Header */}
            <div className="flex shrink-0 items-center justify-between gap-2 rounded-t-2xl border-b border-zinc-100 bg-gradient-to-r from-red-50/70 via-white to-orange-50/50 px-5 py-3.5 sm:rounded-t-3xl sm:py-4">
              <div className="flex items-center gap-2 min-w-0">
                <h3 className="text-base font-bold tracking-tight text-zinc-900 sm:text-lg">
                  {editingEntry ? 'Update Expense' : 'Add Expense'}
                </h3>
                <span className="inline-flex items-center rounded-full border border-red-200 bg-red-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-red-600">
                  Expense
                </span>
              </div>
              <button
                type="button"
                onClick={handleClose}
                aria-label="Close modal"
                className="rounded-full border border-zinc-200/80 bg-white p-1.5 text-zinc-400 shadow-xs transition-colors hover:bg-zinc-100 hover:text-zinc-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSave} className="space-y-4 p-5">
              {/* Side-by-Side AMOUNT & DATE Row */}
              <div className="grid grid-cols-2 gap-2.5">
                <label className="block min-w-0">
                  <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-400">
                    Amount
                  </span>
                  <div className="flex h-[48px] items-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-3 focus-within:border-orange-400 focus-within:bg-white focus-within:ring-2 focus-within:ring-orange-100">
                    <span className="text-sm font-bold text-orange-500 sm:text-base">
                      {currencySymbol}
                    </span>
                    <input
                      required
                      min="0.01"
                      step="0.01"
                      type="number"
                      value={form.amount}
                      onChange={(event) => setForm((prev) => ({ ...prev, amount: event.target.value }))}
                      className="w-full min-w-0 bg-transparent text-base font-bold text-zinc-900 outline-none placeholder:text-zinc-300 sm:text-lg"
                      placeholder="0.00"
                    />
                  </div>
                </label>

                <div className="block min-w-0">
                  <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-400">
                    Date
                  </span>
                  <PremiumDateField
                    compact
                    value={form.entryDate}
                    onChange={(nextValue) =>
                      setForm((prev) => ({ ...prev, entryDate: nextValue || format(new Date(), 'yyyy-MM-dd') }))
                    }
                    className="w-full"
                  />
                </div>
              </div>

              {/* Distinct Color-Coded CATEGORY and HANDLED BY Chips */}
              <div className="rounded-2xl border border-zinc-200/90 bg-zinc-50/70 p-4">
                <div>
                  <span className="mb-2 block text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-400">
                    Category
                  </span>
                  <div className="space-y-2" role="radiogroup" aria-label="Category">
                    {CATEGORY_CHIP_ROWS.map((row, rowIndex) => (
                      <div key={rowIndex} className={row.rowClassName}>
                        {row.categories.map((category) => {
                          const isSelected = form.category === category;
                          const style = CATEGORY_CHIP_STYLES[category];
                          return (
                            <button
                              key={category}
                              type="button"
                              role="radio"
                              aria-checked={isSelected}
                              onClick={() =>
                                setForm((prev) => ({
                                  ...prev,
                                  category,
                                }))
                              }
                              className={`whitespace-nowrap rounded-full border px-2 py-1.5 text-[10.5px] font-semibold transition-all cursor-pointer min-[390px]:px-2.5 min-[390px]:text-xs sm:px-4 sm:py-2 sm:text-sm ${
                                isSelected ? style.selected : style.unselected
                              }`}
                            >
                              {category}
                            </button>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>

                <div className="my-3.5 border-t border-zinc-200/75" />

                <div>
                  <span className="mb-2 block text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-400">
                    Handled By
                  </span>
                  <div className="grid grid-cols-4 gap-2" role="radiogroup" aria-label="Handled By">
                    {TRANSPORTATION_PEOPLE.map((person) => {
                      const isSelected = form.handledBy === person;
                      const style = HANDLED_BY_CHIP_STYLES[person];
                      return (
                        <button
                          key={person}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          onClick={() =>
                            setForm((prev) => ({
                              ...prev,
                              handledBy: prev.handledBy === person ? '' : person,
                            }))
                          }
                          className={`truncate rounded-full border px-1.5 py-2 text-center text-xs font-semibold transition-all cursor-pointer sm:px-2 ${
                            isSelected ? style.selected : style.unselected
                          }`}
                        >
                          {person}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Inline Action Chips for Note & Attachment */}
              <div className="space-y-2.5">
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={handleToggleNote}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-full border px-3 py-2.5 text-xs font-semibold transition-all cursor-pointer ${
                      showNoteInput || form.note.trim()
                        ? 'border-amber-300 bg-amber-50 text-amber-800'
                        : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100'
                    }`}
                  >
                    {form.note.trim() ? (
                      <StickyNote className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <Plus className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="truncate">{form.note.trim() ? 'Note Added' : 'Note'}</span>
                  </button>

                  <label
                    className={`inline-flex items-center justify-center gap-1.5 rounded-full border px-3 py-2.5 text-xs font-semibold transition-all cursor-pointer ${
                      form.attachmentName
                        ? 'border-sky-300 bg-sky-50 text-sky-800'
                        : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100'
                    }`}
                  >
                    {form.attachmentName ? (
                      <Paperclip className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <Plus className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="truncate">
                      {form.attachmentName ? 'Bill Attached' : 'Attach Bill'}
                    </span>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*,.pdf"
                      onChange={(event) => handleAttachmentChange(event.target.files?.[0])}
                      className="hidden"
                    />
                  </label>
                </div>

                {showNoteInput && (
                  <input
                    ref={noteInputRef}
                    type="text"
                    value={form.note}
                    onChange={(event) => setForm((prev) => ({ ...prev, note: event.target.value }))}
                    placeholder="Add a short remark or reference..."
                    className="w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-xs text-zinc-900 outline-none transition-all placeholder:text-zinc-400 focus:border-amber-400 focus:bg-white focus:ring-2 focus:ring-amber-100 sm:text-sm"
                  />
                )}

                {form.attachmentName && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50/70 px-3 py-2">
                    <div className="flex min-w-0 items-center gap-2">
                      {isImageAttachment ? (
                        <img
                          src={form.attachmentDataUrl}
                          alt={form.attachmentName}
                          className="h-6 w-6 shrink-0 rounded-md border border-sky-200 object-cover"
                        />
                      ) : (
                        <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-sky-100 text-sky-700">
                          <Paperclip className="h-3.5 w-3.5" />
                        </div>
                      )}
                      <span className="truncate text-xs font-medium text-sky-900">
                        {form.attachmentName}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={clearAttachment}
                      aria-label="Remove attachment"
                      className="rounded-full p-1 text-sky-600 transition-colors hover:bg-sky-100 hover:text-sky-900"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {/* Footer */}
              <div className="grid grid-cols-2 gap-2.5 border-t border-zinc-100 pt-3.5">
                <button
                  type="button"
                  onClick={handleClose}
                  className="rounded-xl border border-zinc-200 bg-white px-4 py-3 text-sm font-semibold text-zinc-700 transition-colors hover:bg-zinc-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white shadow-md shadow-emerald-200 transition-all hover:bg-emerald-700 disabled:opacity-50"
                >
                  {saving
                    ? (editingEntry ? 'Updating...' : 'Saving...')
                    : (editingEntry ? 'Update Entry' : 'Save Entry')}
                </button>
              </div>
            </form>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
