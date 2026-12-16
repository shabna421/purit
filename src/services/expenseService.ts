import { supabase } from '../supabaseClient';
import { ExpenseEntry } from '../types';
import { generateId, stripUndefined, notifyDataChanged } from './dbUtils';

type HandledByStorageMode = 'unknown' | 'handledBy' | 'handled_by' | 'note';

let detectedHandledByStorage: HandledByStorageMode = 'unknown';

const HANDLED_BY_TAG_REGEX = /\[Handled by:\s*([^\]]+?)\s*\]/gi;

function isMissingColumnError(error: unknown, columnName?: string): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { code?: unknown; message?: unknown };
  const code = typeof errObj.code === 'string' ? errObj.code : '';
  const message = typeof errObj.message === 'string' ? errObj.message.toLowerCase() : '';

  if (columnName && !message.includes(columnName.toLowerCase())) {
    if (code !== 'PGRST204' && code !== '42703') {
      return false;
    }
  }

  return (
    code === 'PGRST204' ||
    code === '42703' ||
    (message.includes('column') &&
      (message.includes('schema cache') ||
        message.includes('does not exist') ||
        message.includes('could not find')))
  );
}

/**
 * Extracts `[Handled by: ...]` metadata from a note string and returns the cleaned remark.
 */
export function extractHandledByFromNote(note?: string | null): {
  handledBy: string | null;
  note: string | null;
} {
  if (!note) {
    return { handledBy: null, note: null };
  }

  let extractedHandledBy: string | null = null;
  const cleanedNote = note
    .replace(HANDLED_BY_TAG_REGEX, (_, person: string) => {
      const trimmed = person.trim();
      if (trimmed && !extractedHandledBy) {
        extractedHandledBy = trimmed;
      }
      return '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    handledBy: extractedHandledBy,
    note: cleanedNote || null,
  };
}

/**
 * Embeds `[Handled by: ...]` cleanly into the note field when no dedicated column exists.
 */
export function composeNoteWithHandledBy(
  note?: string | null,
  handledBy?: string | null
): string | null {
  const { note: cleanNote } = extractHandledByFromNote(note);
  const trimmedHandledBy = typeof handledBy === 'string' ? handledBy.trim() : '';

  if (!trimmedHandledBy) {
    return cleanNote;
  }

  const tag = `[Handled by: ${trimmedHandledBy}]`;
  return cleanNote ? `${cleanNote}\n${tag}` : tag;
}

function detectStorageFromRow(row: Record<string, any>): void {
  if (Object.prototype.hasOwnProperty.call(row, 'handledBy')) {
    detectedHandledByStorage = 'handledBy';
  } else if (Object.prototype.hasOwnProperty.call(row, 'handled_by')) {
    detectedHandledByStorage = 'handled_by';
  } else {
    detectedHandledByStorage = 'note';
  }
}

async function resolveHandledByStorage(): Promise<Exclude<HandledByStorageMode, 'unknown'>> {
  if (detectedHandledByStorage !== 'unknown') {
    return detectedHandledByStorage;
  }

  const camelCheck = await supabase.from('expense_entries').select('handledBy').limit(1);
  if (!camelCheck.error) {
    detectedHandledByStorage = 'handledBy';
    return 'handledBy';
  }
  if (!isMissingColumnError(camelCheck.error, 'handledBy')) {
    return 'note';
  }

  const snakeCheck = await supabase.from('expense_entries').select('handled_by').limit(1);
  if (!snakeCheck.error) {
    detectedHandledByStorage = 'handled_by';
    return 'handled_by';
  }
  if (!isMissingColumnError(snakeCheck.error, 'handled_by')) {
    return 'note';
  }

  detectedHandledByStorage = 'note';
  return 'note';
}

/**
 * Normalizes legacy handler spellings (such as `"Fazil"`) to `"Fadil"`.
 */
export function normalizeHandledByName(value?: string | null): string | undefined {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) return undefined;
  return trimmed.toLowerCase() === 'fazil' ? 'Fadil' : trimmed;
}

/**
 * Normalizes a raw `expense_entries` row from Supabase (supports `handledBy`, `handled_by`, or `[Handled by: ...]` in `note`).
 */
export function normalizeExpenseEntry(row: Record<string, any>): ExpenseEntry {
  const { handledBy: noteHandledBy, note: cleanNote } = extractHandledByFromNote(row.note);
  const rawHandledBy =
    typeof row.handledBy === 'string'
      ? row.handledBy.trim()
      : typeof row.handled_by === 'string'
        ? row.handled_by.trim()
        : '';

  const { handled_by: _ignoredSnakeHandledBy, ...rest } = row;

  return {
    ...(rest as ExpenseEntry),
    handledBy: normalizeHandledByName(rawHandledBy || noteHandledBy),
    note: cleanNote,
  };
}

async function fetchExistingNote(orgId: string, entryId: string): Promise<string | null> {
  const { data } = await supabase
    .from('expense_entries')
    .select('note')
    .eq('id', entryId)
    .eq('orgId', orgId)
    .maybeSingle();

  return typeof data?.note === 'string' ? data.note : null;
}

type ExpenseCreateInput = Omit<ExpenseEntry, 'id' | 'orgId' | 'createdAt' | 'userId'>;

interface PreparedExpenseRecord {
  normalized: ExpenseEntry;
  cleanNote: string | null;
  normalizedHandledBy: string | undefined;
  basePayload: Record<string, any>;
}

function prepareExpenseRecord(
  orgId: string,
  userId: string,
  createdAt: number,
  entry: ExpenseCreateInput
): PreparedExpenseRecord {
  const id = generateId();
  const normalizedHandledBy = normalizeHandledByName(entry.handledBy);
  const { note: cleanNote } = extractHandledByFromNote(entry.note);
  const { handledBy: _ignoredHandledBy, note: _ignoredNote, ...baseEntry } = entry;

  const basePayload = stripUndefined({
    ...baseEntry,
    ...(cleanNote ? { note: cleanNote } : {}),
    id,
    orgId,
    createdAt,
    userId,
  });

  const normalized = stripUndefined({
    ...baseEntry,
    id,
    orgId,
    createdAt,
    userId,
    handledBy: normalizedHandledBy,
    note: cleanNote,
  }) as ExpenseEntry;

  return {
    normalized,
    cleanNote,
    normalizedHandledBy,
    basePayload,
  };
}

function buildInsertPayloadForMode(
  record: PreparedExpenseRecord,
  mode: Exclude<HandledByStorageMode, 'unknown'>,
  uniformKeys: boolean
): Record<string, any> {
  const { basePayload, cleanNote, normalizedHandledBy } = record;

  if (mode === 'handledBy') {
    if (!normalizedHandledBy && !uniformKeys) return basePayload;
    return {
      ...basePayload,
      note: cleanNote ?? null,
      handledBy: normalizedHandledBy ?? null,
    };
  }

  if (mode === 'handled_by') {
    if (!normalizedHandledBy && !uniformKeys) return basePayload;
    return {
      ...basePayload,
      note: cleanNote ?? null,
      handled_by: normalizedHandledBy ?? null,
    };
  }

  const composedNote = composeNoteWithHandledBy(cleanNote, normalizedHandledBy);
  if (uniformKeys) {
    return {
      ...basePayload,
      note: composedNote ?? null,
    };
  }

  return stripUndefined({
    ...basePayload,
    note: composedNote ?? undefined,
  });
}

export const expenseService = {
  async getEntries(orgId: string): Promise<ExpenseEntry[]> {
    const { data, error } = await supabase
      .from('expense_entries')
      .select('*')
      .eq('orgId', orgId)
      .order('entryDate', { ascending: false })
      .order('createdAt', { ascending: false });

    if (error) {
      console.error('Error fetching expense entries:', error);
      throw new Error(error.message);
    }

    const rows = (data || []) as Record<string, any>[];
    if (rows.length > 0) {
      detectStorageFromRow(rows[0]);
    }

    return rows.map(normalizeExpenseEntry);
  },

  async createEntry(
    orgId: string,
    userId: string,
    entry: ExpenseCreateInput
  ): Promise<ExpenseEntry> {
    const prepared = prepareExpenseRecord(orgId, userId, Date.now(), entry);
    const mode = prepared.normalizedHandledBy ? await resolveHandledByStorage() : 'note';

    let { error } = await supabase
      .from('expense_entries')
      .insert(buildInsertPayloadForMode(prepared, mode, false));

    if (error && prepared.normalizedHandledBy && mode !== 'note' && isMissingColumnError(error)) {
      detectedHandledByStorage = 'note';
      ({ error } = await supabase
        .from('expense_entries')
        .insert(buildInsertPayloadForMode(prepared, 'note', false)));
    }

    if (error) {
      console.error('Error creating expense entry:', error);
      throw new Error(error.message || 'Failed to save entry.');
    }

    notifyDataChanged('expense_entries', orgId, 'insert');

    return prepared.normalized;
  },

  async createEntriesBulk(
    orgId: string,
    userId: string,
    entries: ExpenseCreateInput[]
  ): Promise<ExpenseEntry[]> {
    if (entries.length === 0) {
      return [];
    }

    const baseCreatedAt = Date.now();
    const preparedRecords = entries.map((entry, index) =>
      prepareExpenseRecord(orgId, userId, baseCreatedAt + index, entry)
    );

    const hasAnyHandledBy = preparedRecords.some((record) => Boolean(record.normalizedHandledBy));
    let activeMode: Exclude<HandledByStorageMode, 'unknown'> = hasAnyHandledBy
      ? await resolveHandledByStorage()
      : 'note';

    const CHUNK_SIZE = 200;
    for (let offset = 0; offset < preparedRecords.length; offset += CHUNK_SIZE) {
      const chunk = preparedRecords.slice(offset, offset + CHUNK_SIZE);
      const payloads = chunk.map((record) => buildInsertPayloadForMode(record, activeMode, true));

      let { error } = await supabase.from('expense_entries').insert(payloads);

      if (error && hasAnyHandledBy && activeMode !== 'note' && isMissingColumnError(error)) {
        detectedHandledByStorage = 'note';
        activeMode = 'note';
        const fallbackPayloads = chunk.map((record) =>
          buildInsertPayloadForMode(record, 'note', true)
        );
        ({ error } = await supabase.from('expense_entries').insert(fallbackPayloads));
      }

      if (error) {
        console.error('Error bulk importing expense entries:', error);
        throw new Error(error.message || 'Failed to import expense entries.');
      }
    }

    notifyDataChanged('expense_entries', orgId, 'insert');

    return preparedRecords.map((record) => record.normalized);
  },

  async updateEntry(
    orgId: string,
    entryId: string,
    updates: Partial<
      Pick<
        ExpenseEntry,
        | 'amount'
        | 'entryDate'
        | 'name'
        | 'type'
        | 'category'
        | 'handledBy'
        | 'note'
        | 'attachmentName'
        | 'attachmentDataUrl'
        | 'userRole'
      >
    >
  ): Promise<void> {
    const normalizedHandledBy =
      typeof updates.handledBy === 'string'
        ? updates.handledBy.trim() || null
        : updates.handledBy;

    const { handledBy: _ignoredHandledBy, note: _ignoredNote, ...restUpdates } = updates;
    const baseUpdates = stripUndefined(restUpdates);
    const hasHandledByUpdate = updates.handledBy !== undefined;
    const hasNoteUpdate = updates.note !== undefined;

    if (!hasHandledByUpdate && !hasNoteUpdate && Object.keys(baseUpdates).length === 0) {
      return;
    }

    const buildNoteFallbackUpdates = async () => {
      let existingRawNote: string | null = null;
      if ((hasHandledByUpdate && !hasNoteUpdate) || (hasNoteUpdate && !hasHandledByUpdate)) {
        existingRawNote = await fetchExistingNote(orgId, entryId);
      }

      const targetNote = hasNoteUpdate ? updates.note : existingRawNote;
      const targetHandledBy = hasHandledByUpdate
        ? normalizedHandledBy
        : extractHandledByFromNote(existingRawNote).handledBy;

      return {
        ...baseUpdates,
        note: composeNoteWithHandledBy(targetNote, targetHandledBy),
      };
    };

    let mode: Exclude<HandledByStorageMode, 'unknown'> = 'note';
    let payload: Record<string, any>;

    if (hasHandledByUpdate) {
      mode = await resolveHandledByStorage();
      if (mode === 'handledBy' || mode === 'handled_by') {
        const columnKey = mode;
        let cleanedNoteUpdate: { note: string | null } | Record<string, never> = {};

        if (hasNoteUpdate) {
          cleanedNoteUpdate = { note: extractHandledByFromNote(updates.note).note };
        } else if (normalizedHandledBy === null) {
          const existingRawNote = await fetchExistingNote(orgId, entryId);
          const { handledBy: tagInNote, note: strippedNote } = extractHandledByFromNote(existingRawNote);
          if (tagInNote) {
            cleanedNoteUpdate = { note: strippedNote };
          }
        }

        payload = {
          ...baseUpdates,
          [columnKey]: normalizedHandledBy,
          ...cleanedNoteUpdate,
        };
      } else {
        payload = await buildNoteFallbackUpdates();
      }
    } else if (hasNoteUpdate) {
      if (detectedHandledByStorage === 'note') {
        payload = await buildNoteFallbackUpdates();
      } else {
        payload = {
          ...baseUpdates,
          note: extractHandledByFromNote(updates.note).note,
        };
      }
    } else {
      payload = baseUpdates;
    }

    let { error } = await supabase
      .from('expense_entries')
      .update(payload)
      .eq('id', entryId)
      .eq('orgId', orgId);

    if (error && hasHandledByUpdate && mode !== 'note' && isMissingColumnError(error)) {
      detectedHandledByStorage = 'note';
      const fallbackPayload = await buildNoteFallbackUpdates();
      ({ error } = await supabase
        .from('expense_entries')
        .update(fallbackPayload)
        .eq('id', entryId)
        .eq('orgId', orgId));
    }

    if (error) {
      console.error('Error updating expense entry:', error);
      throw new Error(error.message || 'Failed to update entry.');
    }

    notifyDataChanged('expense_entries', orgId, 'update');
  },

  async deleteEntry(orgId: string, entryId: string): Promise<void> {
    const { error } = await supabase
      .from('expense_entries')
      .delete()
      .eq('id', entryId)
      .eq('orgId', orgId);

    if (error) {
      console.error('Error deleting expense entry:', error);
      throw new Error(error.message);
    }

    notifyDataChanged('expense_entries', orgId, 'delete');
  },
};
