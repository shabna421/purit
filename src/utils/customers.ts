import { Customer } from '../types';
import { supabase } from '../supabaseClient';

/**
 * Escapes LIKE/ILIKE wildcard characters so `.ilike('orgId', escapeLikePattern(orgId))`
 * performs an exact case-insensitive match.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function isPriorityCircleCustomerId(id?: string): boolean {
  if (!id) return false;
  const normalized = id.toLowerCase();
  return normalized.startsWith('cust_') || normalized.startsWith('pur-');
}

function extractCustomerSortTimestamp(customer: Customer): number | null {
  const rawCreated = customer.createdAt ?? customer.created_at;
  if (rawCreated !== undefined && rawCreated !== null && rawCreated !== '') {
    const numeric = typeof rawCreated === 'number' ? rawCreated : Number(rawCreated);
    if (!Number.isNaN(numeric) && Number.isFinite(numeric)) {
      return numeric;
    }
    const parsed = new Date(rawCreated).getTime();
    if (!Number.isNaN(parsed)) {
      return parsed;
    }
  }

  // Newly approved Purit Circle IDs embed a millisecond timestamp (e.g. cust_1796103068439_4igp2rs)
  const idMatch = customer.id?.match(/^(?:cust_|pur-)(\d+)/i);
  if (idMatch) {
    const parsed = Number(idMatch[1]);
    if (!Number.isNaN(parsed) && Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return null;
}

/**
 * Orders customers so newly inserted/approved records appear first at the top:
 * 1. Reverses natural insertion order when `reverseInput` is true.
 * 2. Prioritizes newly inserted Purit Circle IDs (`cust_...` or `PUR-...`) at the very top.
 * 3. Uses explicit `createdAt`/`created_at` or embedded ID timestamps descending when available.
 */
export function sortCustomersNewestFirst(
  customers: Customer[],
  options: { reverseInput?: boolean } = {}
): Customer[] {
  const { reverseInput = true } = options;
  const base = reverseInput ? customers.slice().reverse() : customers.slice();

  return base.sort((a, b) => {
    const aPriority = isPriorityCircleCustomerId(a.id);
    const bPriority = isPriorityCircleCustomerId(b.id);
    if (aPriority !== bPriority) {
      return aPriority ? -1 : 1;
    }

    const timeA = extractCustomerSortTimestamp(a);
    const timeB = extractCustomerSortTimestamp(b);
    if (timeA !== null && timeB !== null && timeA !== timeB) {
      return timeB - timeA;
    }
    if (timeA !== null && timeB === null) return -1;
    if (timeA === null && timeB !== null) return 1;

    return 0;
  });
}

export function formatCustomerDisplayLabel(customer: Pick<Customer, 'name' | 'shopName'>): string {
  const name = (customer.name || '').trim();
  const shop = (customer.shopName || '').trim();
  if (name && shop && name.toLowerCase() !== shop.toLowerCase()) {
    return `${name} (${shop})`;
  }
  return name || shop || 'Unnamed Customer';
}

const KNOWN_CUSTOMER_NAMES_PREFIX = 'purit_known_customer_names_';

function getKnownCustomerNameStorageKeys(orgId?: string): string[] {
  if (!orgId) return [];
  const lowerKey = `${KNOWN_CUSTOMER_NAMES_PREFIX}${orgId.toLowerCase()}`;
  const exactKey = `${KNOWN_CUSTOMER_NAMES_PREFIX}${orgId}`;
  return lowerKey === exactKey ? [lowerKey] : [lowerKey, exactKey];
}

/**
 * Persists a map of customerId -> customer name in localStorage so deleted
 * customers' original names remain recoverable in sales views.
 */
export function cacheKnownCustomerNames(
  orgId: string | undefined,
  customers: Array<Pick<Customer, 'id'> & Partial<Pick<Customer, 'name' | 'shopName'>>>
): void {
  if (typeof window === 'undefined' || !orgId || !Array.isArray(customers) || customers.length === 0) {
    return;
  }

  const storageKey = `${KNOWN_CUSTOMER_NAMES_PREFIX}${orgId.toLowerCase()}`;
  try {
    const raw = localStorage.getItem(storageKey);
    const existing: Record<string, string> = raw ? JSON.parse(raw) : {};
    let changed = false;

    for (const customer of customers) {
      if (!customer?.id) continue;
      const displayName = (customer.name || customer.shopName || '').trim();
      if (displayName && existing[customer.id] !== displayName) {
        existing[customer.id] = displayName;
        changed = true;
      }
    }

    if (changed) {
      localStorage.setItem(storageKey, JSON.stringify(existing));
    }
  } catch (err) {
    console.warn('Failed caching known customer names:', err);
  }
}

export function getCachedKnownCustomerName(orgId: string | undefined, customerId: string): string {
  if (typeof window === 'undefined' || !orgId || !customerId) return '';

  for (const storageKey of getKnownCustomerNameStorageKeys(orgId)) {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      const matched = typeof parsed?.[customerId] === 'string' ? parsed[customerId].trim() : '';
      if (matched) return matched;
    } catch {
      // Ignore malformed localStorage values
    }
  }

  return '';
}

export function resolveSaleCustomerDisplayName({
  customerId,
  customers,
  deletedCustomerNames,
  orgId,
  saleCustomerName,
  fallbackLabel = 'Unknown Customer',
}: {
  customerId: string;
  customers: Customer[];
  deletedCustomerNames?: Record<string, string>;
  orgId?: string;
  saleCustomerName?: string;
  fallbackLabel?: string;
}): string {
  const activeCustomer = customers.find((customer) => customer.id === customerId);
  if (activeCustomer) {
    const activeName = (activeCustomer.name || activeCustomer.shopName || '').trim();
    return activeName || fallbackLabel;
  }

  const originalName =
    (typeof deletedCustomerNames?.[customerId] === 'string' ? deletedCustomerNames[customerId].trim() : '') ||
    (typeof saleCustomerName === 'string' ? saleCustomerName.trim() : '') ||
    getCachedKnownCustomerName(orgId, customerId);

  if (originalName) {
    return `${fallbackLabel} (${originalName})`;
  }

  return fallbackLabel;
}

/**
 * Updates cached customerName values inside localStorage dispenser records (`purit_dispensers_<orgId>`)
 * whenever a customer's name or shopName is edited in Purit ERP.
 */
export function syncDispenserCustomerNames(
  orgId: string,
  updated: Customer,
  previous?: Customer | null
): void {
  if (typeof window === 'undefined' || !orgId) return;

  const keys = [`purit_dispensers_${orgId}`, 'purit_dispensers_default'];
  const prevNames = new Set(
    [
      previous?.name,
      previous?.shopName,
      previous ? formatCustomerDisplayLabel(previous) : undefined,
      previous?.name && previous?.shopName ? `${previous.name} (${previous.shopName})` : undefined,
    ]
      .map((v) => (v || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const nextLabel = updated.shopName ? `${updated.name} (${updated.shopName})` : updated.name;

  for (const storageKey of keys) {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) continue;
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) continue;

      let changed = false;
      const nextList = list.map((rec: any) => {
        if (!rec || typeof rec !== 'object') return rec;
        const idMatches = rec.customerId && rec.customerId === updated.id;
        const nameMatches =
          !rec.customerId &&
          typeof rec.customerName === 'string' &&
          prevNames.has(rec.customerName.trim().toLowerCase());

        if (!idMatches && !nameMatches) return rec;
        if (rec.customerId === updated.id && rec.customerName === nextLabel) return rec;

        changed = true;
        return {
          ...rec,
          customerId: updated.id,
          customerName: nextLabel,
        };
      });

      if (changed) {
        localStorage.setItem(storageKey, JSON.stringify(nextList));
        window.dispatchEvent(new CustomEvent('purit_dispensers_updated', { detail: nextList }));
      }
    } catch (err) {
      console.warn('Failed to sync dispenser customer names:', err);
    }
  }
}

const missingCircleTables = new Set<string>();

function isMissingColumnError(error: any): boolean {
  const code = String(error?.code || '');
  const message = String(error?.message || '').toLowerCase();
  return code === '42703' || code === 'PGRST204' || (message.includes('column') && message.includes('does not exist'));
}

function isMissingTableError(error: any): boolean {
  if (isMissingColumnError(error)) return false;
  const code = String(error?.code || '');
  const message = String(error?.message || '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    message.includes('could not find the table') ||
    (message.includes('relation') && message.includes('does not exist'))
  );
}

function buildCircleRestaurantUpdatePayload(
  row: Record<string, any>,
  previous: Customer | null,
  updated: Customer
): Record<string, any> {
  const nextName = (updated.name || '').trim();
  const nextShopName = (updated.shopName || '').trim();
  const prevName = (previous?.name || '').trim();
  const prevShopName = (previous?.shopName || '').trim();

  const nameChanged = Boolean(previous) && nextName !== prevName;
  const shopNameChanged = Boolean(previous) && nextShopName !== prevShopName;

  // Prefer the field the user actually edited for the primary restaurant_name display column
  const restaurantDisplayName =
    nameChanged && !shopNameChanged
      ? nextName || nextShopName
      : nextShopName || nextName;

  const payload: Record<string, any> = {};

  if ('restaurant_name' in row && restaurantDisplayName) {
    payload.restaurant_name = restaurantDisplayName;
  }
  if ('name' in row && nextName) {
    payload.name = nextName;
  }
  if ('shop_name' in row) {
    payload.shop_name = nextShopName || nextName;
  }
  if ('shopName' in row) {
    payload.shopName = nextShopName || nextName;
  }
  if ('phone' in row && updated.phone !== undefined) {
    payload.phone = updated.phone;
  }
  if ('email' in row && updated.email !== undefined) {
    payload.email = updated.email;
  }
  if ('address' in row && updated.address !== undefined) {
    payload.address = updated.address;
  }
  if ('city' in row && updated.address) {
    const parts = updated.address.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length > 0) {
      payload.city = parts[parts.length - 1];
    }
  }

  return payload;
}

/**
 * Syncs edited customer details to any linked Purit Circle restaurant table (`circle_restaurants` / `restaurants`)
 * when present in Supabase, matching by `erp_customer_id`, `customer_id`, or `phone`.
 * Missing tables or columns are safely skipped so ERP updates never break.
 */
export async function syncLinkedCircleRestaurantRecord(
  previous: Customer | null,
  updated: Customer
): Promise<void> {
  const candidateTables = ['circle_restaurants', 'restaurants'];
  const matchClauses: Array<{ column: string; value: string }> = [
    { column: 'erp_customer_id', value: updated.id },
    { column: 'customer_id', value: updated.id },
  ];

  const phones = Array.from(
    new Set([updated.phone, previous?.phone].map((p) => (p || '').trim()).filter(Boolean))
  );
  for (const phone of phones) {
    matchClauses.push({ column: 'phone', value: phone });
  }

  for (const table of candidateTables) {
    if (missingCircleTables.has(table)) continue;

    const matchedRowsById = new Map<string, Record<string, any>>();

    for (const clause of matchClauses) {
      try {
        const { data, error } = await supabase
          .from(table)
          .select('*')
          .eq(clause.column, clause.value);

        if (error) {
          if (isMissingTableError(error)) {
            missingCircleTables.add(table);
            break;
          }
          if (isMissingColumnError(error)) {
            continue;
          }
          console.warn(`[CircleSync] Lookup on ${table}.${clause.column} failed:`, error.message);
          continue;
        }

        if (Array.isArray(data)) {
          for (const row of data) {
            if (row && typeof row === 'object') {
              const rowKey = String(row.id ?? JSON.stringify(row));
              matchedRowsById.set(rowKey, row);
            }
          }
        }
      } catch (err) {
        console.warn(`[CircleSync] Unexpected error querying ${table}:`, err);
      }
    }

    if (missingCircleTables.has(table) || matchedRowsById.size === 0) {
      continue;
    }

    for (const row of matchedRowsById.values()) {
      const payload = buildCircleRestaurantUpdatePayload(row, previous, updated);
      if (Object.keys(payload).length === 0 || row.id === undefined) continue;

      try {
        const { error: updateErr } = await supabase
          .from(table)
          .update(payload)
          .eq('id', row.id);

        if (updateErr) {
          console.warn(`[CircleSync] Failed updating ${table} row ${row.id}:`, updateErr.message);
        }
      } catch (err) {
        console.warn(`[CircleSync] Unexpected error updating ${table} row ${row.id}:`, err);
      }
    }
  }
}

/**
 * Removes or unlinks any references to a deleted customer from `purit_customer_dispensers`
 * and `purit_dispensers_<orgId>` in localStorage so deleted customers cannot linger or reappear.
 */
export function clearDeletedCustomerCaches(
  orgId: string,
  deletedCustomer: Pick<Customer, 'id'> & Partial<Pick<Customer, 'name' | 'shopName'>>
): void {
  if (typeof window === 'undefined') return;

  const customerId = deletedCustomer.id;
  if (!customerId) return;

  // 1. Remove per-customer dispenser count overrides
  try {
    const rawCustomerDispensers = localStorage.getItem('purit_customer_dispensers');
    if (rawCustomerDispensers) {
      const parsed = JSON.parse(rawCustomerDispensers);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && customerId in parsed) {
        delete parsed[customerId];
        localStorage.setItem('purit_customer_dispensers', JSON.stringify(parsed));
        window.dispatchEvent(new CustomEvent('purit_customer_dispensers_updated', { detail: parsed }));
      }
    }
  } catch (err) {
    console.warn('Failed clearing purit_customer_dispensers cache:', err);
  }

  // 2. Remove dispenser records tied to the deleted customer
  const dispenserKeys = Array.from(
    new Set([orgId ? `purit_dispensers_${orgId}` : '', 'purit_dispensers_default'].filter(Boolean))
  );
  const candidateNames = new Set(
    [
      deletedCustomer.name,
      deletedCustomer.shopName,
      deletedCustomer.name || deletedCustomer.shopName
        ? formatCustomerDisplayLabel({
            name: deletedCustomer.name || '',
            shopName: deletedCustomer.shopName,
          })
        : undefined,
      deletedCustomer.name && deletedCustomer.shopName
        ? `${deletedCustomer.name} (${deletedCustomer.shopName})`
        : undefined,
    ]
      .map((v) => (v || '').trim().toLowerCase())
      .filter(Boolean)
  );

  for (const storageKey of dispenserKeys) {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) continue;
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) continue;

      const filtered = list.filter((rec: any) => {
        if (!rec || typeof rec !== 'object') return false;
        if (rec.customerId && rec.customerId === customerId) return false;
        if (
          !rec.customerId &&
          candidateNames.size > 0 &&
          typeof rec.customerName === 'string' &&
          candidateNames.has(rec.customerName.trim().toLowerCase())
        ) {
          return false;
        }
        return true;
      });

      if (filtered.length !== list.length) {
        localStorage.setItem(storageKey, JSON.stringify(filtered));
        window.dispatchEvent(new CustomEvent('purit_dispensers_updated', { detail: filtered }));
      }
    } catch (err) {
      console.warn(`Failed clearing ${storageKey} cache:`, err);
    }
  }
}

/**
 * Prunes any stale customerId entries from localStorage caches that no longer exist
 * in the authoritative cloud customer list.
 */
export function pruneStaleCustomerCaches(orgId: string, activeCustomers: Customer[]): void {
  if (typeof window === 'undefined') return;

  const activeIds = new Set(activeCustomers.map((c) => c.id).filter(Boolean));

  // 1. Prune purit_customer_dispensers
  try {
    const raw = localStorage.getItem('purit_customer_dispensers');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        let changed = false;
        const next: Record<string, any> = {};
        for (const [custId, val] of Object.entries(parsed)) {
          if (activeIds.has(custId)) {
            next[custId] = val;
          } else {
            changed = true;
          }
        }
        if (changed) {
          localStorage.setItem('purit_customer_dispensers', JSON.stringify(next));
          window.dispatchEvent(new CustomEvent('purit_customer_dispensers_updated', { detail: next }));
        }
      }
    }
  } catch (err) {
    console.warn('Failed pruning purit_customer_dispensers cache:', err);
  }

  // 2. Prune dispenser records with explicit customerId that no longer exist
  const dispenserKeys = Array.from(
    new Set([orgId ? `purit_dispensers_${orgId}` : '', 'purit_dispensers_default'].filter(Boolean))
  );
  for (const storageKey of dispenserKeys) {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) continue;
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) continue;

      const filtered = list.filter((rec: any) => {
        if (!rec || typeof rec !== 'object') return false;
        if (rec.customerId && !activeIds.has(rec.customerId)) return false;
        return true;
      });

      if (filtered.length !== list.length) {
        localStorage.setItem(storageKey, JSON.stringify(filtered));
        window.dispatchEvent(new CustomEvent('purit_dispensers_updated', { detail: filtered }));
      }
    } catch (err) {
      console.warn(`Failed pruning ${storageKey} cache:`, err);
    }
  }
}

/**
 * Unlinks any Purit Circle restaurant rows (`circle_restaurants` / `restaurants`) that reference
 * a deleted ERP customer so foreign keys or linked references do not block deletion.
 * Missing tables or columns are safely skipped.
 */
export async function unlinkDeletedCircleRestaurantRecord(customer: Customer): Promise<void> {
  const candidateTables = ['circle_restaurants', 'restaurants'];
  const matchColumns = ['erp_customer_id', 'customer_id'];

  for (const table of candidateTables) {
    if (missingCircleTables.has(table)) continue;

    for (const column of matchColumns) {
      try {
        const { data, error } = await supabase
          .from(table)
          .select('id')
          .eq(column, customer.id);

        if (error) {
          if (isMissingTableError(error)) {
            missingCircleTables.add(table);
            break;
          }
          if (isMissingColumnError(error)) {
            continue;
          }
          console.warn(`[CircleSync] Lookup on ${table}.${column} failed:`, error.message);
          continue;
        }

        if (!Array.isArray(data) || data.length === 0) continue;

        for (const row of data) {
          if (!row?.id) continue;
          const { error: unlinkErr } = await supabase
            .from(table)
            .update({ [column]: null })
            .eq('id', row.id);

          if (unlinkErr) {
            console.warn(`[CircleSync] Failed unlinking ${table}.${column} row ${row.id}:`, unlinkErr.message);
          }
        }
      } catch (err) {
        console.warn(`[CircleSync] Unexpected error unlinking ${table}.${column}:`, err);
      }
    }
  }
}
