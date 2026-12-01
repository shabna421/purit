import { Customer } from '../types';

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
