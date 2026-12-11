import { Item } from '../types';

export function getItemDisplayName(item?: Item | null) {
  if (!item) return 'Unknown Item';
  return item.isDeleted ? `Deleted Item - ${item.name}` : item.name;
}

export function getItemSkuLabel(item?: Item | null) {
  if (!item?.sku) return 'NO-SKU';
  return item.sku;
}

/**
 * Matches 5L foam products such as "FOAM PURIT 5L", "Foam 5 Ltr", "5 Liter Foam", etc.
 */
export function isFiveLtrFoamItem(name?: string | null): boolean {
  if (!name) return false;
  const normalized = name
    .toLowerCase()
    .replace(/\\/g, '')
    .replace(/[-_.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const hasFoam = /(?:^|[^a-z])foam(?:[^a-z]|$)/.test(normalized);
  const hasFiveLitre = /(?:^|[^0-9])5\s*(?:ltrs?|liters?|litres?|l)(?:[^a-z0-9]|$|(?=foam))/.test(normalized);
  return hasFoam && hasFiveLitre;
}
