import { format } from 'date-fns';
import { EXPENSE_CATEGORIES, TRANSPORTATION_PEOPLE } from '../components/ExpenseEntryModal';
import { normalizeHandledByName } from '../services/expenseService';
import { ExpenseCategory, ExpenseEntry } from '../types';

export interface ParsedCsvExpenseRow {
  rowNumber: number;
  entryDate: number;
  dateLabel: string;
  dateDefaultedToToday: boolean;
  category: ExpenseCategory;
  handledBy: string | null;
  amount: number;
  note: string | null;
  name: string;
  type: ExpenseEntry['type'];
}

export interface SkippedCsvExpenseRow {
  rowNumber: number;
  reason: string;
  rawPreview: string;
}

export interface ExpenseCsvParseResult {
  validRows: ParsedCsvExpenseRow[];
  skippedRows: SkippedCsvExpenseRow[];
  detectedColumns: {
    date: string | null;
    category: string | null;
    handledBy: string | null;
    amount: string | null;
    note: string | null;
    type: string | null;
    name: string | null;
  };
  error: string | null;
}

const MONTH_MAP: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

const CATEGORY_ALIASES: Record<string, ExpenseCategory> = {
  food: 'Food',
  foods: 'Food',
  meal: 'Food',
  meals: 'Food',
  transportation: 'Transportation',
  transport: 'Transportation',
  travel: 'Transportation',
  fuel: 'Transportation',
  salary: 'Salary',
  salaries: 'Salary',
  wages: 'Salary',
  commission: 'Commission',
  commissions: 'Commission',
  'raw material': 'Raw Material',
  'raw materials': 'Raw Material',
  rawmaterial: 'Raw Material',
  dispenser: 'Dispenser',
  dispensers: 'Dispenser',
  others: 'Others',
  other: 'Others',
  misc: 'Others',
  miscellaneous: 'Others',
};

const HANDLED_BY_LOOKUP: Record<string, string> = Object.fromEntries(
  TRANSPORTATION_PEOPLE.map((person) => [person.toLowerCase(), person])
);

const HEADER_ALIASES = {
  date: ['date', 'entry date', 'entrydate', 'transaction date', 'tx date', 'dt', 'day'],
  category: ['category', 'expense category', 'cat', 'group', 'head'],
  handledBy: ['handled by', 'handledby', 'person', 'staff', 'paid by', 'handler', 'employee', 'by'],
  amount: ['amount', 'amt', 'cost', 'price', 'total', 'value', 'rs', 'inr', 'rupees', 'debit'],
  note: [
    'remark',
    'remarks',
    'note',
    'notes',
    'description',
    'desc',
    'details',
    'memo',
    'comment',
    'comments',
    'reason',
    'particulars',
    'narration',
  ],
  type: ['entry type', 'entrytype', 'type', 'transaction type', 'kind'],
  name: ['name', 'name / reason', 'title', 'item'],
};

/**
 * Parses raw CSV text into a 2D array of trimmed strings following RFC-4180 quoting rules.
 */
export function parseCsvMatrix(text: string): string[][] {
  const cleanText = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i += 1) {
    const char = cleanText[i];

    if (inQuotes) {
      if (char === '"') {
        if (cleanText[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
      continue;
    }

    if (char === ',') {
      currentRow.push(currentField.trim());
      currentField = '';
      continue;
    }

    if (char === '\r' || char === '\n') {
      if (char === '\r' && cleanText[i + 1] === '\n') {
        i += 1;
      }
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell !== '')) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
      continue;
    }

    currentField += char;
  }

  currentRow.push(currentField.trim());
  if (currentRow.some((cell) => cell !== '')) {
    rows.push(currentRow);
  }

  return rows;
}

function normalizeHeaderName(rawHeader: string): string {
  return rawHeader
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[₹$€£¥]/g, ' ')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findColumnIndex(
  normalizedHeaders: string[],
  aliases: string[],
  usedIndices: Set<number>
): number {
  for (const alias of aliases) {
    const exactIndex = normalizedHeaders.findIndex(
      (header, index) => !usedIndices.has(index) && header === alias
    );
    if (exactIndex !== -1) {
      usedIndices.add(exactIndex);
      return exactIndex;
    }
  }

  for (const alias of aliases) {
    const partialIndex = normalizedHeaders.findIndex(
      (header, index) =>
        !usedIndices.has(index) &&
        (header.startsWith(`${alias} `) || header.endsWith(` ${alias}`))
    );
    if (partialIndex !== -1) {
      usedIndices.add(partialIndex);
      return partialIndex;
    }
  }

  return -1;
}

function toLocalNoonTimestamp(year: number, monthIndex: number, day: number): number | null {
  if (year < 1900 || year > 2100 || monthIndex < 0 || monthIndex > 11 || day < 1 || day > 31) {
    return null;
  }
  const date = new Date(year, monthIndex, day, 12, 0, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== monthIndex ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date.getTime();
}

function expandTwoDigitYear(yearValue: number): number {
  return yearValue < 100 ? 2000 + yearValue : yearValue;
}

/**
 * Parses common CSV date representations (`YYYY-MM-DD`, `DD/MM/YYYY`, `16 Dec 2026`, etc.),
 * defaulting to today's local noon timestamp when blank.
 */
export function parseExpenseCsvDate(rawValue?: string | null): {
  timestamp: number | null;
  defaultedToToday: boolean;
} {
  const trimmed = typeof rawValue === 'string' ? rawValue.trim() : '';
  if (!trimmed) {
    const now = new Date();
    return {
      timestamp: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0).getTime(),
      defaultedToToday: true,
    };
  }

  const lower = trimmed.toLowerCase();
  if (lower === 'today') {
    const now = new Date();
    return {
      timestamp: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0).getTime(),
      defaultedToToday: false,
    };
  }
  if (lower === 'yesterday') {
    const now = new Date();
    return {
      timestamp: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12, 0, 0, 0).getTime(),
      defaultedToToday: false,
    };
  }

  // ISO: YYYY-MM-DD or YYYY/MM/DD (with optional time component)
  const isoMatch = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
  if (isoMatch) {
    const ts = toLocalNoonTimestamp(
      Number(isoMatch[1]),
      Number(isoMatch[2]) - 1,
      Number(isoMatch[3])
    );
    return { timestamp: ts, defaultedToToday: false };
  }

  // Numeric: DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY (or 2-digit year)
  const dmyNumericMatch = trimmed.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (dmyNumericMatch) {
    const first = Number(dmyNumericMatch[1]);
    const second = Number(dmyNumericMatch[2]);
    const year = expandTwoDigitYear(Number(dmyNumericMatch[3]));

    // Default to DD/MM/YYYY; flip to MM/DD/YYYY only when middle value > 12
    const day = second > 12 && first <= 12 ? second : first;
    const month = second > 12 && first <= 12 ? first : second;
    const ts = toLocalNoonTimestamp(year, month - 1, day);
    return { timestamp: ts, defaultedToToday: false };
  }

  // Named month: "16 Dec 2026", "16-Dec-2026", "16 Dec, 2026"
  const dmyNamedMatch = trimmed.match(/^(\d{1,2})[\s-]+([A-Za-z]+),?[\s-]+(\d{2,4})$/);
  if (dmyNamedMatch) {
    const monthIndex = MONTH_MAP[dmyNamedMatch[2].toLowerCase()];
    if (monthIndex !== undefined) {
      const ts = toLocalNoonTimestamp(
        expandTwoDigitYear(Number(dmyNamedMatch[3])),
        monthIndex,
        Number(dmyNamedMatch[1])
      );
      return { timestamp: ts, defaultedToToday: false };
    }
  }

  // Named month first: "Dec 16, 2026" or "December 16 2026"
  const mdyNamedMatch = trimmed.match(/^([A-Za-z]+)[\s-]+(\d{1,2}),?[\s-]+(\d{2,4})$/);
  if (mdyNamedMatch) {
    const monthIndex = MONTH_MAP[mdyNamedMatch[1].toLowerCase()];
    if (monthIndex !== undefined) {
      const ts = toLocalNoonTimestamp(
        expandTwoDigitYear(Number(mdyNamedMatch[3])),
        monthIndex,
        Number(mdyNamedMatch[2])
      );
      return { timestamp: ts, defaultedToToday: false };
    }
  }

  // Fallback native Date.parse for timestamps or verbose strings
  const nativeParsed = Date.parse(trimmed);
  if (Number.isFinite(nativeParsed)) {
    const parsedDate = new Date(nativeParsed);
    const ts = toLocalNoonTimestamp(
      parsedDate.getFullYear(),
      parsedDate.getMonth(),
      parsedDate.getDate()
    );
    return { timestamp: ts, defaultedToToday: false };
  }

  return { timestamp: null, defaultedToToday: false };
}

/**
 * Parses numeric amount strings, stripping currency symbols (`₹`, `$`, `INR`, `Rs.`) and commas.
 */
export function parseExpenseCsvAmount(rawValue?: string | null): number | null {
  if (typeof rawValue !== 'string') return null;
  const cleaned = rawValue
    .replace(/[₹$€£¥,\s]/g, '')
    .replace(/\/-$/g, '')
    .replace(/^(?:inr|rs\.?)/i, '')
    .replace(/(?:inr|rs\.?)$/i, '')
    .trim();

  if (!cleaned) return null;
  const amount = Number(cleaned);
  if (!Number.isFinite(amount) || amount <= 0) {
    return null;
  }
  return Math.round(amount * 100) / 100;
}

/**
 * Matches an expense category case-insensitively against known categories, defaulting to `Others`.
 */
export function normalizeExpenseCsvCategory(rawValue?: string | null): ExpenseCategory {
  const trimmed = typeof rawValue === 'string' ? rawValue.trim() : '';
  if (!trimmed) return 'Others';

  const normalizedKey = trimmed.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (normalizedKey in CATEGORY_ALIASES) {
    return CATEGORY_ALIASES[normalizedKey];
  }

  const directMatch = EXPENSE_CATEGORIES.find(
    (category) => category.toLowerCase() === normalizedKey
  );
  return directMatch ?? 'Others';
}

/**
 * Normalizes optional `Handled By` values (case-insensitive match for Sinan, Rimshad, Salman, Fadil).
 */
export function normalizeExpenseCsvHandledBy(rawValue?: string | null): string | null {
  const trimmed = typeof rawValue === 'string' ? rawValue.trim() : '';
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  if (lower === '-' || lower === 'n/a' || lower === 'na' || lower === 'none' || lower === 'null') {
    return null;
  }

  const normalized = normalizeHandledByName(trimmed);
  if (!normalized) return null;

  return HANDLED_BY_LOOKUP[normalized.toLowerCase()] ?? normalized;
}

/**
 * Maps `Entry Type / Type` to `'expense'` or `'investment'`, defaulting to `'expense'`.
 */
export function normalizeExpenseCsvType(rawValue?: string | null): ExpenseEntry['type'] {
  const lower = typeof rawValue === 'string' ? rawValue.trim().toLowerCase() : '';
  if (lower === 'investment' || lower === 'invest' || lower === 'capital') {
    return 'investment';
  }
  return 'expense';
}

/**
 * Parses and validates an uploaded CSV string into expense entries ready for bulk import.
 */
export function parseExpenseCsv(csvText: string): ExpenseCsvParseResult {
  const matrix = parseCsvMatrix(csvText);

  if (matrix.length === 0) {
    return {
      validRows: [],
      skippedRows: [],
      detectedColumns: {
        date: null,
        category: null,
        handledBy: null,
        amount: null,
        note: null,
        type: null,
        name: null,
      },
      error: 'The CSV file is empty.',
    };
  }

  const headerRow = matrix[0];
  const normalizedHeaders = headerRow.map(normalizeHeaderName);
  const usedIndices = new Set<number>();

  const amountIdx = findColumnIndex(normalizedHeaders, HEADER_ALIASES.amount, usedIndices);
  const dateIdx = findColumnIndex(normalizedHeaders, HEADER_ALIASES.date, usedIndices);
  const categoryIdx = findColumnIndex(normalizedHeaders, HEADER_ALIASES.category, usedIndices);
  const handledByIdx = findColumnIndex(normalizedHeaders, HEADER_ALIASES.handledBy, usedIndices);
  const noteIdx = findColumnIndex(normalizedHeaders, HEADER_ALIASES.note, usedIndices);
  const typeIdx = findColumnIndex(normalizedHeaders, HEADER_ALIASES.type, usedIndices);
  const nameIdx = findColumnIndex(normalizedHeaders, HEADER_ALIASES.name, usedIndices);

  const detectedColumns = {
    date: dateIdx !== -1 ? headerRow[dateIdx] : null,
    category: categoryIdx !== -1 ? headerRow[categoryIdx] : null,
    handledBy: handledByIdx !== -1 ? headerRow[handledByIdx] : null,
    amount: amountIdx !== -1 ? headerRow[amountIdx] : null,
    note: noteIdx !== -1 ? headerRow[noteIdx] : null,
    type: typeIdx !== -1 ? headerRow[typeIdx] : null,
    name: nameIdx !== -1 ? headerRow[nameIdx] : null,
  };

  if (amountIdx === -1) {
    return {
      validRows: [],
      skippedRows: [],
      detectedColumns,
      error: 'Could not find an "Amount" column in the CSV header. Download the sample CSV to check expected columns.',
    };
  }

  const dataRows = matrix.slice(1);
  if (dataRows.length === 0) {
    return {
      validRows: [],
      skippedRows: [],
      detectedColumns,
      error: 'The CSV file has headers but no transaction rows.',
    };
  }

  const validRows: ParsedCsvExpenseRow[] = [];
  const skippedRows: SkippedCsvExpenseRow[] = [];

  dataRows.forEach((cells, idx) => {
    const rowNumber = idx + 2;
    const rawPreview = cells.filter(Boolean).slice(0, 4).join(' • ') || '(empty row)';

    if (cells.every((cell) => cell.trim() === '')) {
      return;
    }

    const rawAmount = cells[amountIdx] ?? '';
    const amount = parseExpenseCsvAmount(rawAmount);
    if (amount === null) {
      skippedRows.push({
        rowNumber,
        reason: rawAmount ? `Invalid amount "${rawAmount}"` : 'Missing amount',
        rawPreview,
      });
      return;
    }

    const rawDate = dateIdx !== -1 ? cells[dateIdx] : '';
    const { timestamp, defaultedToToday } = parseExpenseCsvDate(rawDate);
    if (timestamp === null) {
      skippedRows.push({
        rowNumber,
        reason: `Unrecognized date "${rawDate}"`,
        rawPreview,
      });
      return;
    }

    const category = normalizeExpenseCsvCategory(categoryIdx !== -1 ? cells[categoryIdx] : '');
    const handledBy = normalizeExpenseCsvHandledBy(handledByIdx !== -1 ? cells[handledByIdx] : '');
    const rawNote = noteIdx !== -1 ? (cells[noteIdx] ?? '').trim() : '';
    const rawName = nameIdx !== -1 ? (cells[nameIdx] ?? '').trim() : '';
    const type = normalizeExpenseCsvType(typeIdx !== -1 ? cells[typeIdx] : '');

    validRows.push({
      rowNumber,
      entryDate: timestamp,
      dateLabel: format(timestamp, 'dd MMM yyyy'),
      dateDefaultedToToday: defaultedToToday,
      category,
      handledBy,
      amount,
      note: rawNote || null,
      name: rawName || category,
      type,
    });
  });

  return {
    validRows,
    skippedRows,
    detectedColumns,
    error: null,
  };
}

export const SAMPLE_EXPENSE_CSV_CONTENT = [
  'Date,Category,Handled By,Amount,Remark,Entry Type',
  '2026-12-16,Food,Sinan,250,Team lunch and tea,Expense',
  '16 Dec 2026,Transportation,Rimshad,1200,Diesel refill for delivery van,Expense',
  '2026-12-16,Raw Material,Salman,"4,500",Bottle caps and labels,Expense',
  '2026-12-16,Others,Fadil,5000,Office petty cash top-up,Investment',
].join('\n');

/**
 * Triggers a browser download of a sample CSV file showing the expected expense import columns.
 */
export function downloadSampleExpenseCsv(): void {
  const blob = new Blob([SAMPLE_EXPENSE_CSV_CONTENT], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'expense-import-sample.csv';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
