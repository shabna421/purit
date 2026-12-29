import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarRange,
  Download,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Filter,
  Image as ImageIcon,
  Loader2,
  MoreVertical,
  Pencil,
  Plus,
  Search,
  Trash2,
  TrendingDown,
  TrendingUp,
  Upload,
} from 'lucide-react';
import {
  addMonths,
  eachDayOfInterval,
  endOfWeek,
  endOfYear,
  endOfDay,
  endOfMonth,
  format,
  isSameDay,
  isSameMonth,
  isWithinInterval,
  startOfDay,
  startOfMonth,
  startOfWeek,
  startOfYear,
} from 'date-fns';
import { motion, AnimatePresence } from 'motion/react';
import { useAuth, useTenancy } from '../contexts';
import { useRealtimeData } from '../contexts/RealtimeDataContext';
import { useNotifications } from '../notifications';
import { ExpenseEntry, User } from '../types';
import { formatCurrency } from '../utils/currency';
import { createTablePdfBlob, downloadExcelWorkbook, downloadTablePdf, printHtml } from '../utils/reporting';
import { sharePdfViaWhatsApp } from '../utils/whatsappShare';
import { WhatsAppIcon } from '../components/WhatsAppIcon';
import { AppSelect } from '../components/AppSelect';
import {
  ExpenseEntryModal,
  EXPENSE_CATEGORIES,
  getHandledByChipStyle,
} from '../components/ExpenseEntryModal';
import { ExpenseCsvImportModal } from '../components/ExpenseCsvImportModal';
import { expenseService } from '../services/expenseService';
import { supabase } from '../supabaseClient';
import SuperDeleteConfirmModal from '../components/SuperDeleteConfirmModal';

const getFallbackName = (email?: string, defaultFallback: string = 'Unknown Staff') => {
  if (!email || email === 'No Email') return defaultFallback;
  const username = email.split('@')[0];
  if (!username) return defaultFallback;
  return username.charAt(0).toUpperCase() + username.slice(1);
};

const CATEGORIES = EXPENSE_CATEGORIES;

export default function ExpenseTrackerPage() {
  const { currentOrg, membership } = useTenancy();
  const { user } = useAuth();
  const { success, error: notifyError } = useNotifications();
  const { expenses: entries, loading: realtimeLoading, refreshData } = useRealtimeData();
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedType, setSelectedType] = useState<'all' | ExpenseEntry['type']>('all');
  const [selectedCategory, setSelectedCategory] = useState<'all' | ExpenseEntry['category']>('all');
  const [selectedRange, setSelectedRange] = useState<{ start: string; end: string }>({ start: '', end: '' });
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);
  const [isSharingWhatsApp, setIsSharingWhatsApp] = useState(false);
  const [editingEntry, setEditingEntry] = useState<ExpenseEntry | null>(null);
  const [deletingEntryId, setDeletingEntryId] = useState<string | null>(null);
  const [deleteEntry, setDeleteEntry] = useState<ExpenseEntry | null>(null);
  const [userLookup, setUserLookup] = useState<Record<string, { displayName: string; email: string; role?: string }>>({});
  const exportMenuRef = React.useRef<HTMLDivElement>(null);

  const uniqueUserIdsString = useMemo(() => {
    return Array.from(new Set(entries.map((e) => e.userId).filter((id): id is string => Boolean(id)))).sort().join(',');
  }, [entries]);

  useEffect(() => {
    const loadProfiles = async () => {
      if (!currentOrg) return;
      if (entries.length === 0 && realtimeLoading) {
        return;
      }
      
      try {
        const { data: membershipsData } = await supabase
          .from('memberships')
          .select('*')
          .eq('orgId', currentOrg.id);

        const membershipsLookup: Record<string, string> = {};
        (membershipsData || []).forEach((item: any) => {
          membershipsLookup[item.userId] = item.role || '';
        });

        const uniqueUserIds: string[] = Array.from(new Set(entries.map((e) => e.userId).filter((id): id is string => Boolean(id))));
        const lookup: Record<string, { displayName: string; email: string; role?: string }> = {};

        await Promise.all(
          uniqueUserIds.map(async (uid: string) => {
            const role = uid === currentOrg.ownerId ? 'owner' : (membershipsLookup[uid] || 'employee');
            try {
              if (user && uid === user.uid) {
                lookup[uid] = {
                  displayName: user.displayName || getFallbackName(user.email || '', 'Owner'),
                  email: user.email || 'No Email',
                  role: uid === currentOrg.ownerId ? 'owner' : (membership?.role || role),
                };
                return;
              }
              const { data: userData } = await supabase
                .from('users')
                .select('*')
                .eq('uid', uid)
                .maybeSingle();

              if (userData) {
                const userObj = userData as User;
                lookup[uid] = {
                  displayName: userObj.displayName || getFallbackName(userObj.email || '', 'Team Member'),
                  email: userObj.email || 'No Email',
                  role,
                };
              } else {
                lookup[uid] = {
                  displayName: 'Unknown Staff',
                  email: 'No Email',
                  role,
                };
              }
            } catch (err) {
              console.error(`Failed to fetch profile for user ${uid}`, err);
              lookup[uid] = {
                displayName: 'Unknown Staff',
                email: 'No Email',
                role,
              };
            }
          })
        );
        setUserLookup(lookup);
      } catch (error) {
        console.error('Error loading profiles:', error);
      } finally {
        setLoading(false);
      }
    };

    loadProfiles();
  }, [currentOrg, uniqueUserIdsString, user, membership, realtimeLoading]);

  useEffect(() => {
    if (!isExportMenuOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(event.target as Node)) {
        setIsExportMenuOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsExportMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleEscape);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isExportMenuOpen]);

  const filteredEntries = useMemo(() => {
    let nextEntries = [...entries];
    if (selectedType !== 'all') {
      nextEntries = nextEntries.filter((entry) => entry.type === selectedType);
    }
    if (selectedCategory !== 'all') {
      nextEntries = nextEntries.filter((entry) => entry.category === selectedCategory);
    }
    if (selectedRange.start && selectedRange.end) {
      nextEntries = nextEntries.filter((entry) =>
        isWithinInterval(new Date(entry.entryDate), {
          start: startOfDay(new Date(selectedRange.start)),
          end: endOfDay(new Date(selectedRange.end)),
        })
      );
    }
    if (searchTerm.trim()) {
      const query = searchTerm.toLowerCase();
      nextEntries = nextEntries.filter((entry) =>
        `${entry.name} ${entry.category} ${entry.handledBy || ''} ${entry.type} ${entry.note || ''}`.toLowerCase().includes(query)
      );
    }
    return nextEntries.sort((a, b) => {
      const dateDiff =
        startOfDay(new Date(Number(b.entryDate) || 0)).getTime() -
        startOfDay(new Date(Number(a.entryDate) || 0)).getTime();
      if (dateDiff !== 0) return dateDiff;

      const createdDiff = (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
      if (createdDiff !== 0) return createdDiff;

      return (Number(b.entryDate) || 0) - (Number(a.entryDate) || 0);
    });
  }, [entries, searchTerm, selectedCategory, selectedRange.end, selectedRange.start, selectedType]);

  const summary = useMemo(() => {
    const monthStart = startOfMonth(new Date()).getTime();
    const monthEnd = endOfMonth(new Date()).getTime();

    const totalExpense = entries.filter((entry) => entry.type === 'expense').reduce((sum, entry) => sum + entry.amount, 0);
    const totalInvestment = entries.filter((entry) => entry.type === 'investment').reduce((sum, entry) => sum + entry.amount, 0);
    const monthExpense = entries
      .filter((entry) => entry.type === 'expense' && isWithinInterval(new Date(entry.entryDate), { start: new Date(monthStart), end: new Date(monthEnd) }))
      .reduce((sum, entry) => sum + entry.amount, 0);
    const monthInvestment = entries
      .filter((entry) => entry.type === 'investment' && isWithinInterval(new Date(entry.entryDate), { start: new Date(monthStart), end: new Date(monthEnd) }))
      .reduce((sum, entry) => sum + entry.amount, 0);
    const filteredTotal = filteredEntries.reduce((sum, entry) => sum + entry.amount, 0);

    return {
      totalExpense,
      totalInvestment,
      monthExpense,
      monthInvestment,
      filteredCount: filteredEntries.length,
      filteredTotal,
    };
  }, [entries, filteredEntries]);

  const openCreateModal = () => {
    setEditingEntry(null);
    setIsModalOpen(true);
  };

  const openEditModal = (entry: ExpenseEntry) => {
    setEditingEntry(entry);
    setIsModalOpen(true);
  };

  const handleCreatedEntry = () => {
    if (!currentOrg || !user || userLookup[user.uid]) return;
    setUserLookup((prev) => ({
      ...prev,
      [user.uid]: {
        displayName: user.displayName || getFallbackName(user.email || '', 'Owner'),
        email: user.email || 'No Email',
        role: user.uid === currentOrg.ownerId ? 'owner' : (membership?.role || 'owner'),
      },
    }));
  };

  const handleDeleteEntry = async (entry: ExpenseEntry) => {
    if (!currentOrg) return;

    setDeletingEntryId(entry.id);
    try {
      await expenseService.deleteEntry(currentOrg.id, entry.id);
      await refreshData();
      success('Entry deleted successfully.');
    } catch (error) {
      console.error(error);
      notifyError('Failed to delete entry.');
    } finally {
      setDeletingEntryId(null);
    }
  };

  const exportRows = filteredEntries.map((entry) => [
    format(entry.entryDate, 'dd MMM yyyy'),
    entry.name,
    entry.handledBy
      ? `${entry.category} • ${entry.handledBy}`
      : entry.category,
    entry.type,
    entry.amount,
    entry.note || '',
  ]);

  const handleExportExcel = () => {
    if (filteredEntries.length === 0) {
      notifyError('No expense entries match the current filters.');
      setIsExportMenuOpen(false);
      return;
    }

    downloadExcelWorkbook(
      'expense-tracker-report.xls',
      'Expense Report',
      ['Date', 'Name / Reason', 'Category', 'Type', 'Amount', 'Remark'],
      exportRows
    );
    setIsExportMenuOpen(false);
  };

  const handleExportPdf = () => {
    if (!currentOrg) return;
    if (filteredEntries.length === 0) {
      notifyError('No expense entries match the current filters.');
      setIsExportMenuOpen(false);
      return;
    }

    const filterLabel = [
      selectedRange.start && selectedRange.end
        ? `${selectedRange.start} to ${selectedRange.end}`
        : 'All Dates',
      selectedCategory === 'all' ? 'All Categories' : selectedCategory,
      selectedType === 'all' ? 'All Types' : selectedType,
    ].join(' | ');

    downloadTablePdf(
      'expense-tracker-report.pdf',
      'Expense Tracker Report',
      [
        `Filters: ${filterLabel}`,
        `Transactions: ${summary.filteredCount}`,
        `Total Amount: ${formatCurrency(summary.filteredTotal, currentOrg.settings.currency)}`,
      ],
      ['Date', 'Name / Reason', 'Category', 'Type', 'Amount', 'Remark'],
      exportRows.map((row) => [
        row[0],
        row[1],
        row[2],
        row[3],
        formatCurrency(Number(row[4]), currentOrg.settings.currency),
        row[5],
      ])
    );
    setIsExportMenuOpen(false);
  };

  const handleSharePdfWhatsApp = async () => {
    if (!currentOrg || isSharingWhatsApp) return;
    if (filteredEntries.length === 0) {
      notifyError('No expense entries match the current filters.');
      setIsExportMenuOpen(false);
      return;
    }

    setIsSharingWhatsApp(true);
    try {
      const periodLabel =
        selectedRange.start && selectedRange.end
          ? `${selectedRange.start} to ${selectedRange.end}`
          : 'All Dates';
      const filterLabel = [
        periodLabel,
        selectedCategory === 'all' ? 'All Categories' : selectedCategory,
        selectedType === 'all' ? 'All Types' : selectedType,
      ].join(' | ');

      const blob = createTablePdfBlob(
        'Expense Tracker Report',
        [
          `Filters: ${filterLabel}`,
          `Transactions: ${summary.filteredCount}`,
          `Total Amount: ${formatCurrency(summary.filteredTotal, currentOrg.settings.currency)}`,
        ],
        ['Date', 'Name / Reason', 'Category', 'Type', 'Amount', 'Remark'],
        exportRows.map((row) => [
          row[0],
          row[1],
          row[2],
          row[3],
          formatCurrency(Number(row[4]), currentOrg.settings.currency),
          row[5],
        ])
      );

      setIsExportMenuOpen(false);
      await sharePdfViaWhatsApp({
        blob,
        filename: 'expense-tracker-report.pdf',
      });
    } catch (err) {
      console.error('Error sharing expense PDF via WhatsApp:', err);
      notifyError('Failed to share PDF via WhatsApp.');
    } finally {
      setIsSharingWhatsApp(false);
    }
  };

  const handlePrint = () => {
    if (!currentOrg) return;
    if (filteredEntries.length === 0) {
      notifyError('No expense entries match the current filters.');
      setIsExportMenuOpen(false);
      return;
    }

    const rows = filteredEntries
      .map(
        (entry) => `
          <tr>
            <td>${format(entry.entryDate, 'dd MMM yyyy')}</td>
            <td>${entry.name}</td>
            <td>${entry.handledBy ? `${entry.category} • ${entry.handledBy}` : entry.category}</td>
            <td>${entry.type}</td>
            <td>${formatCurrency(entry.amount, currentOrg.settings.currency)}</td>
            <td>${entry.note || '-'}</td>
          </tr>
        `
      )
      .join('');

    printHtml(
      'Expense Tracker Report',
      `
        <h1>Expense Tracker Report</h1>
        <p>Filters: ${selectedRange.start && selectedRange.end ? `${selectedRange.start} to ${selectedRange.end}` : 'All Dates'} | ${selectedCategory === 'all' ? 'All Categories' : selectedCategory} | ${selectedType === 'all' ? 'All Types' : selectedType}</p>
        <div class="summary">
          <div class="card"><strong>${summary.filteredCount}</strong><br />Transactions</div>
          <div class="card"><strong>${formatCurrency(summary.filteredTotal, currentOrg.settings.currency)}</strong><br />Total Amount</div>
        </div>
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Name</th>
              <th>Category</th>
              <th>Type</th>
              <th>Amount</th>
              <th>Remark</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      `
    );
    setIsExportMenuOpen(false);
  };

  if (loading) {
    return <div className="p-8 text-center text-zinc-500">Loading expense tracker...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-2xl font-bold text-zinc-900">Expense Tracker</h2>
          <p className="hidden sm:block text-sm text-zinc-500">A separate ledger for expenses and investments that stays independent from inventory, sales, and customer balances.</p>
        </div>
        <div className="w-full flex flex-nowrap items-center gap-2 sm:w-auto sm:shrink-0">
          <button
            type="button"
            onClick={() => setIsImportModalOpen(true)}
            className="inline-flex h-10 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-sm font-medium text-zinc-700 shadow-sm transition-colors hover:border-orange-200 hover:bg-orange-50/70 hover:text-orange-700 sm:flex-initial sm:px-4"
          >
            <Upload className="h-4 w-4 shrink-0" />
            Upload CSV
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex h-10 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-orange-500 px-3 py-2.5 text-sm font-medium text-white shadow-lg shadow-orange-100 hover:bg-orange-600 sm:flex-initial sm:px-4"
          >
            <Plus className="h-4 w-4 shrink-0" />
            Add Expense
          </button>
          <div ref={exportMenuRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setIsExportMenuOpen((current) => !current)}
              className="inline-flex h-10 shrink-0 items-center justify-center rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-zinc-700 shadow-sm transition-colors hover:bg-zinc-50"
              aria-label="Open expense report actions"
            >
              <MoreVertical className="h-4 w-4" />
            </button>

            <AnimatePresence>
              {isExportMenuOpen && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.96, y: -6 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, y: -6 }}
                  className="absolute right-0 top-full mt-2 z-20 w-60 overflow-hidden rounded-2xl border border-zinc-200 bg-white p-2 shadow-2xl"
                >
                  <button
                    type="button"
                    onClick={handlePrint}
                    className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
                  >
                    <FileText className="h-4 w-4 text-zinc-500" />
                    Print Expense Report
                  </button>
                  <div className="flex items-center gap-2 px-1 py-0.5">
                    <button
                      type="button"
                      onClick={handleExportPdf}
                      className="flex flex-1 items-center gap-2.5 rounded-xl px-2.5 py-2.5 text-left text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 whitespace-nowrap"
                    >
                      <Download className="h-4 w-4 text-zinc-500 shrink-0" />
                      Export PDF
                    </button>
                    <button
                      type="button"
                      onClick={handleSharePdfWhatsApp}
                      disabled={isSharingWhatsApp}
                      title="Share Expense PDF via WhatsApp"
                      className="inline-flex shrink-0 items-center justify-center gap-1 rounded-xl bg-[#25D366] hover:bg-[#1fb85a] px-2.5 py-2.5 text-xs font-semibold text-white transition-colors disabled:opacity-60 whitespace-nowrap"
                    >
                      {isSharingWhatsApp ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                      ) : (
                        <WhatsAppIcon className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>Share</span>
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={handleExportExcel}
                    className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
                  >
                    <Download className="h-4 w-4 text-zinc-500" />
                    Export Excel
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <SummaryCard label="Total Expense" value={formatCurrency(summary.totalExpense, currentOrg?.settings.currency)} tone="red" icon={<TrendingDown className="h-4 w-4" />} />
        <SummaryCard label="Total Investment" value={formatCurrency(summary.totalInvestment, currentOrg?.settings.currency)} tone="green" icon={<TrendingUp className="h-4 w-4" />} />
        <SummaryCard label="This Month Expense" value={formatCurrency(summary.monthExpense, currentOrg?.settings.currency)} tone="red" icon={<CalendarRange className="h-4 w-4" />} />
        <SummaryCard label="This Month Investment" value={formatCurrency(summary.monthInvestment, currentOrg?.settings.currency)} tone="green" icon={<CalendarRange className="h-4 w-4" />} />
      </div>

      <div className="rounded-[1.5rem] border border-zinc-200 bg-white p-3.5 shadow-sm sm:p-4">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            <p className="text-[11px] font-mono uppercase tracking-[0.22em] text-zinc-400">Filters</p>
            <h3 className="mt-1 text-base font-bold text-zinc-900 sm:text-lg">Refine Expense Entries</h3>
          </div>
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-orange-50 text-orange-500">
            <Filter className="h-4 w-4" />
          </div>
        </div>

        <div className="space-y-3">
          <div className="relative">
            <Search className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
            <input
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
              placeholder="Search by name, category, person, type, or remark..."
              className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 py-2.5 pl-11 pr-4 text-sm text-zinc-800 outline-none transition-all placeholder:text-zinc-400 focus:border-orange-400 focus:ring-4 focus:ring-orange-100"
            />
          </div>

          <div className="grid grid-cols-1 gap-2.5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.35fr)]">
            <label className="block rounded-2xl border border-zinc-200 bg-zinc-50/80 p-2.5">
              <span className="mb-1.5 block text-[9px] font-bold uppercase tracking-[0.18em] text-zinc-400">Category</span>
              <AppSelect
                value={selectedCategory}
                onChange={(value) => setSelectedCategory(value as typeof selectedCategory)}
                options={[
                  { value: 'all', label: 'All Categories' },
                  ...CATEGORIES.map((category) => ({ value: category, label: category })),
                ]}
                buttonClassName="bg-white py-2.5 text-sm font-medium"
              />
            </label>

            <label className="block rounded-2xl border border-zinc-200 bg-zinc-50/80 p-2.5">
              <span className="mb-1.5 block text-[9px] font-bold uppercase tracking-[0.18em] text-zinc-400">Type</span>
              <AppSelect
                value={selectedType}
                onChange={(value) => setSelectedType(value as typeof selectedType)}
                options={[
                  { value: 'all', label: 'All Types' },
                  { value: 'expense', label: 'Expense' },
                  { value: 'investment', label: 'Investment' },
                ]}
                buttonClassName="bg-white py-2.5 text-sm font-medium"
              />
            </label>

            <label className="block rounded-2xl border border-zinc-200 bg-zinc-50/80 p-2.5">
              <span className="mb-1.5 block text-[9px] font-bold uppercase tracking-[0.18em] text-zinc-400">Date Range</span>
              <CompactRangeField
                range={selectedRange}
                onChange={setSelectedRange}
                className="w-full"
              />
            </label>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-zinc-500">
          <span className="inline-flex items-center gap-2 rounded-full bg-zinc-100 px-3 py-1.5 font-medium text-zinc-700">
            <Filter className="h-4 w-4 text-zinc-500" />
            {summary.filteredCount} Transactions
          </span>
          <span className="inline-flex items-center rounded-full bg-orange-50 px-3 py-1.5 font-medium text-orange-700">
            Total Amount: {formatCurrency(summary.filteredTotal, currentOrg?.settings.currency)}
          </span>
        </div>
      </div>

      <div className="rounded-2xl border border-zinc-200 bg-white shadow-sm">
        <div className="border-b border-zinc-100 px-4 py-3 sm:px-5 sm:py-3.5">
          <h3 className="text-lg font-bold text-zinc-900">Transactions</h3>
        </div>

        {filteredEntries.length === 0 ? (
          <div className="p-8 text-center text-zinc-500">No entries match the current filters.</div>
        ) : (
          <div className="divide-y divide-zinc-100">
            {filteredEntries.map((entry) => (
              <div key={entry.id} className="space-y-1.5 px-4 py-3 sm:px-5 sm:py-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <p className="text-sm font-bold leading-tight text-zinc-900 sm:text-base">{entry.name || entry.category}</p>
                    {entry.handledBy && (
                      <span
                        className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                          getHandledByChipStyle(entry.handledBy).badge
                        }`}
                      >
                        {entry.handledBy}
                      </span>
                    )}
                  </div>
                  <p className={`shrink-0 text-base font-bold tabular-nums sm:text-lg ${entry.type === 'expense' ? 'text-red-600' : 'text-green-600'}`}>
                    {formatCurrency(entry.amount, currentOrg?.settings.currency)}
                  </p>
                </div>

                <div className="text-xs text-zinc-500 sm:text-sm">
                  <span>
                    {format(entry.entryDate, 'dd MMM yyyy')}
                    {entry.createdAt ? ` at ${format(entry.createdAt, 'h:mm a')}` : ''}
                  </span>
                </div>

                {(entry.attachmentDataUrl || entry.attachmentName) && (
                  <div className="text-xs text-zinc-500 sm:text-sm">
                    {entry.attachmentDataUrl ? (
                      <a
                        href={entry.attachmentDataUrl}
                        download={entry.attachmentName || `entry-${entry.id}`}
                        className="inline-flex items-center gap-1 font-medium text-blue-600 hover:text-blue-700"
                      >
                        <ImageIcon className="h-3.5 w-3.5" />
                        {entry.attachmentName || 'Attachment'}
                      </a>
                    ) : (
                      <span className="inline-flex items-center gap-1">
                        <ImageIcon className="h-3.5 w-3.5" />
                        {entry.attachmentName}
                      </span>
                    )}
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-zinc-200/50 bg-zinc-100/80 px-2.5 py-0.5 text-xs font-medium text-zinc-600">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-orange-500 animate-pulse" />
                    <span className="truncate">
                      Added by <strong className="font-bold text-zinc-800">{userLookup[entry.userId]?.displayName || 'Unknown Staff'}</strong>
                    </span>
                    {(() => {
                      const displayRole = entry.userId === currentOrg?.ownerId
                        ? 'owner'
                        : (entry.userRole || userLookup[entry.userId]?.role || 'employee');
                      return (
                        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${
                          displayRole === 'owner' ? 'bg-purple-100 text-purple-700' :
                          displayRole === 'admin' ? 'bg-blue-100 text-blue-700' :
                          displayRole === 'manager' ? 'bg-teal-100 text-teal-700' :
                          displayRole === 'sales' ? 'bg-orange-100 text-orange-700' :
                          'bg-zinc-200 text-zinc-700'
                        }`}>
                          {displayRole}
                        </span>
                      );
                    })()}
                  </span>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openEditModal(entry)}
                      title="Edit"
                      aria-label="Edit"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-500 transition-colors hover:border-zinc-300 hover:bg-zinc-100 hover:text-zinc-900"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteEntry(entry)}
                      disabled={deletingEntryId === entry.id}
                      title="Delete"
                      aria-label="Delete"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-red-200/80 bg-red-50/70 text-red-600 transition-colors hover:border-red-300 hover:bg-red-100 hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <ExpenseEntryModal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          setEditingEntry(null);
        }}
        editingEntry={editingEntry}
        onCreatedEntry={handleCreatedEntry}
      />

      <ExpenseCsvImportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        onImported={handleCreatedEntry}
      />

      <SuperDeleteConfirmModal
        isOpen={!!deleteEntry}
        onClose={() => setDeleteEntry(null)}
        onConfirm={async () => {
          if (deleteEntry) {
            await handleDeleteEntry(deleteEntry);
          }
        }}
        title="Delete Ledger Entry?"
        message={`Are you sure you want to permanently delete the ledger entry for "${deleteEntry?.name}" of amount ${deleteEntry ? formatCurrency(deleteEntry.amount, currentOrg?.settings.currency) : ''}? This action cannot be undone.`}
      />
    </div>
  );
}

function SummaryCard({
  label,
  value,
  tone,
  icon,
}: {
  label: string;
  value: string;
  tone: 'red' | 'green';
  icon: React.ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm">
      <div className={`mb-3 flex h-10 w-10 items-center justify-center rounded-xl ${tone === 'red' ? 'bg-red-50 text-red-600' : 'bg-green-50 text-green-600'}`}>
        {icon}
      </div>
      <p className="text-xs font-mono uppercase tracking-wider text-zinc-400">{label}</p>
      <p className="mt-2 text-2xl font-bold text-zinc-900">{value}</p>
    </div>
  );
}

function CompactRangeField({
  range,
  onChange,
  className = '',
}: {
  range: { start: string; end: string };
  onChange: (range: { start: string; end: string }) => void;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [visibleMonth, setVisibleMonth] = React.useState(startOfMonth(new Date()));
  const wrapperRef = React.useRef<HTMLDivElement>(null);
  const [mobileSheetStyle, setMobileSheetStyle] = React.useState<React.CSSProperties>({});

  React.useEffect(() => {
    if (!open) {
      setMobileSheetStyle({});
      return;
    }

    if (typeof window === 'undefined' || window.innerWidth >= 768) {
      return;
    }

    const updateViewportLayout = () => {
      const visualViewport = window.visualViewport;
      const viewportHeight = visualViewport?.height ?? window.innerHeight;
      const viewportTop = visualViewport?.offsetTop ?? 0;
      const keyboardInset = Math.max(0, window.innerHeight - viewportHeight - viewportTop);
      const bottomOffset = keyboardInset + 88;
      const availableHeight = Math.max(320, viewportHeight - 36);

      setMobileSheetStyle({
        bottom: `${bottomOffset}px`,
        maxHeight: `${availableHeight}px`,
      });
    };

    updateViewportLayout();

    window.addEventListener('resize', updateViewportLayout);
    window.visualViewport?.addEventListener('resize', updateViewportLayout);
    window.visualViewport?.addEventListener('scroll', updateViewportLayout);

    return () => {
      window.removeEventListener('resize', updateViewportLayout);
      window.visualViewport?.removeEventListener('resize', updateViewportLayout);
      window.visualViewport?.removeEventListener('scroll', updateViewportLayout);
    };
  }, [open]);

  React.useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleEscape);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [open]);

  const selectedStart = range.start ? startOfDay(new Date(range.start)) : null;
  const selectedEnd = range.end ? endOfDay(new Date(range.end)) : null;
  const monthStart = startOfMonth(visibleMonth);
  const monthEnd = endOfMonth(visibleMonth);
  const gridStart = startOfWeek(monthStart, { weekStartsOn: 1 });
  const gridEnd = endOfWeek(monthEnd, { weekStartsOn: 1 });
  const days = eachDayOfInterval({ start: gridStart, end: gridEnd });

  const quickRanges = [
    {
      label: 'This Week',
      getRange: () => ({
        start: format(startOfWeek(new Date(), { weekStartsOn: 1 }), 'yyyy-MM-dd'),
        end: format(endOfWeek(new Date(), { weekStartsOn: 1 }), 'yyyy-MM-dd'),
      }),
    },
    {
      label: 'This Month',
      getRange: () => ({
        start: format(startOfMonth(new Date()), 'yyyy-MM-dd'),
        end: format(endOfMonth(new Date()), 'yyyy-MM-dd'),
      }),
    },
    {
      label: 'This Year',
      getRange: () => ({
        start: format(startOfYear(new Date()), 'yyyy-MM-dd'),
        end: format(endOfYear(new Date()), 'yyyy-MM-dd'),
      }),
    },
  ];

  const handleSelectDate = (date: Date) => {
    const normalized = format(date, 'yyyy-MM-dd');

    if (!range.start || (range.start && range.end)) {
      onChange({ start: normalized, end: '' });
      return;
    }

    if (normalized < range.start) {
      onChange({ start: normalized, end: range.start });
      return;
    }

    onChange({ start: range.start, end: normalized });
  };

  const isInRange = (date: Date) =>
    selectedStart && selectedEnd
      ? isWithinInterval(date, { start: selectedStart, end: selectedEnd })
      : false;

  const displayValue = range.start && range.end
    ? `${format(new Date(range.start), 'dd MMM')} - ${format(new Date(range.end), 'dd MMM yyyy')}`
    : range.start
      ? `${format(new Date(range.start), 'dd MMM yyyy')} - End date`
      : 'Choose date range';

  const pickerContent = (
    <>
      <div className="border-b border-zinc-100 bg-gradient-to-br from-orange-50/80 via-white to-emerald-50/60 p-3">
        <div className="mb-3 flex flex-wrap gap-2">
          {quickRanges.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => {
                onChange(preset.getRange());
                setOpen(false);
              }}
              className="rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-zinc-700 transition-colors hover:border-orange-200 hover:bg-orange-50 hover:text-orange-700"
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="flex items-center justify-between">
          <div>
            <p className="text-[10px] font-mono uppercase tracking-[0.18em] text-zinc-400">Date Range</p>
            <p className="mt-1 text-sm font-bold text-zinc-900">{format(visibleMonth, 'MMMM yyyy')}</p>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setVisibleMonth((month) => addMonths(month, -1))}
              className="rounded-full border border-zinc-200 bg-white p-1.5 text-zinc-500 hover:text-zinc-900"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setVisibleMonth((month) => addMonths(month, 1))}
              className="rounded-full border border-zinc-200 bg-white p-1.5 text-zinc-500 hover:text-zinc-900"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      <div className="overflow-y-auto p-3">
        <div className="grid grid-cols-7 gap-1 text-center text-[9px] font-mono uppercase tracking-wider text-zinc-400">
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => (
            <span key={day} className="py-1">{day}</span>
          ))}
        </div>

        <div className="mt-1.5 grid grid-cols-7 gap-1">
          {days.map((day) => {
            const selected = (selectedStart && isSameDay(day, selectedStart)) || (selectedEnd && isSameDay(day, selectedEnd));
            const inRange = isInRange(day);

            return (
              <button
                key={day.toISOString()}
                type="button"
                onClick={() => handleSelectDate(day)}
                className={`h-9 rounded-xl text-xs font-semibold transition-all ${
                  selected
                    ? 'bg-zinc-900 text-white shadow-md shadow-zinc-300'
                    : inRange
                      ? 'bg-orange-100 text-orange-700'
                      : isSameMonth(day, visibleMonth)
                        ? 'text-zinc-700 hover:bg-zinc-50'
                        : 'text-zinc-300'
                }`}
              >
                {format(day, 'd')}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex items-center justify-between border-t border-zinc-100 px-3 py-2.5 supports-[padding:max(0px)]:pb-[max(env(safe-area-inset-bottom),0.75rem)]">
        <button
          type="button"
          onClick={() => {
            onChange({ start: '', end: '' });
            setOpen(false);
          }}
          className="text-[11px] font-semibold text-zinc-500 hover:text-zinc-900"
        >
          Clear
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded-lg bg-orange-500 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-orange-600"
        >
          Apply
        </button>
      </div>
    </>
  );

  return (
    <div ref={wrapperRef} className={`relative ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        className="flex w-full items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white px-3 py-3 text-left text-sm font-semibold text-zinc-800 outline-none transition-all hover:border-orange-300 focus:border-orange-400 focus:ring-4 focus:ring-orange-100"
      >
        <span className={`${range.start ? 'text-zinc-800' : 'text-zinc-400'} truncate`}>{displayValue}</span>
        <span className="flex items-center gap-2 text-zinc-400">
          <CalendarRange className="h-4 w-4" />
          <ChevronDown className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} />
        </span>
      </button>

      <AnimatePresence>
        {open && (
          <>
            <div className="fixed inset-0 z-40 hidden md:block" />
            <motion.div
              initial={{ opacity: 0, y: 8, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.98 }}
              className="absolute left-0 right-0 top-[calc(100%+0.5rem)] z-50 hidden w-full max-w-[20rem] overflow-hidden rounded-[1.35rem] border border-zinc-200/80 bg-white/95 shadow-xl shadow-zinc-200 backdrop-blur md:block"
            >
              {pickerContent}
            </motion.div>

            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-50 bg-zinc-900/30 backdrop-blur-sm md:hidden"
              onClick={() => setOpen(false)}
            />
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 20 }}
              className="fixed inset-x-3 z-[60] overflow-hidden rounded-3xl border border-zinc-200 bg-white shadow-2xl md:hidden"
              style={mobileSheetStyle}
            >
              <div className="mx-auto mt-3 h-1.5 w-14 rounded-full bg-zinc-200" />
              {pickerContent}
            </motion.div>
          </>
        )}
      </AnimatePresence>

    </div>
  );
}
