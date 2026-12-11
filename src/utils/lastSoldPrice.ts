import { Item, Sale, SaleLine } from '../types';
import { getRecordTimestampMs, normalizeTimestampMs } from './salesMetrics';

export type LastSoldItemPrice = {
  unitPrice: number;
  timestamp: number;
};

export type LastSoldPriceCustomer = {
  id: string;
  name?: string | null;
  shopName?: string | null;
};

export type SaleCustomerObjectLike = {
  id?: string | number | null;
  customerId?: string | number | null;
  name?: string | null;
  customerName?: string | null;
  customer_name?: string | null;
  shopName?: string | null;
  shop_name?: string | null;
};

export type SaleLineLike = Partial<SaleLine> & {
  id?: string | number | null;
  item_id?: string | number | null;
  productId?: string | number | null;
  product_id?: string | number | null;
  sku?: string | null;
  itemSku?: string | null;
  item_sku?: string | null;
  productSku?: string | null;
  product_sku?: string | null;
  name?: string | null;
  itemName?: string | null;
  productName?: string | null;
  item_name?: string | null;
  product_name?: string | null;
  title?: string | null;
  price?: number | string | null;
  sellingPrice?: number | string | null;
  rate?: number | string | null;
  unit_price?: number | string | null;
  selling_price?: number | string | null;
  unitRate?: number | string | null;
  unit_rate?: number | string | null;
  salePrice?: number | string | null;
  sale_price?: number | string | null;
  sellPrice?: number | string | null;
  sell_price?: number | string | null;
  itemPrice?: number | string | null;
  item_price?: number | string | null;
  mrp?: number | string | null;
  total?: number | string | null;
  amount?: number | string | null;
  qty?: number | string | null;
  count?: number | string | null;
  item?: { id?: string | number | null; name?: string | null; sku?: string | null } | null;
  product?: { id?: string | number | null; name?: string | null; sku?: string | null } | null;
};

export type RawSaleItemsContainer =
  | SaleLineLike[]
  | Record<string, SaleLineLike>
  | string
  | null
  | undefined;

export type SaleLike = Omit<Sale, 'items' | 'timestamp' | 'customerId'> & {
  customerId?: string | number | null;
  customer_id?: string | number | null;
  customerName?: string | null;
  customer_name?: string | null;
  customer?: string | SaleCustomerObjectLike | null;
  shopName?: string | null;
  shop_name?: string | null;
  customerShopName?: string | null;
  customer_shop_name?: string | null;
  partyName?: string | null;
  party_name?: string | null;
  clientName?: string | null;
  client_name?: string | null;
  items?: RawSaleItemsContainer;
  cart?: RawSaleItemsContainer;
  products?: RawSaleItemsContainer;
  lineItems?: RawSaleItemsContainer;
  line_items?: RawSaleItemsContainer;
  saleItems?: RawSaleItemsContainer;
  sale_items?: RawSaleItemsContainer;
  orderItems?: RawSaleItemsContainer;
  order_items?: RawSaleItemsContainer;
  billItems?: RawSaleItemsContainer;
  bill_items?: RawSaleItemsContainer;
  timestamp?: unknown;
  saleDate?: unknown;
  sale_date?: unknown;
  invoiceDate?: unknown;
  invoice_date?: unknown;
  date?: unknown;
  createdAt?: unknown;
  created_at?: unknown;
  updatedAt?: unknown;
  updated_at?: unknown;
  isDeleted?: boolean;
  deleted?: boolean;
  deletedAt?: unknown;
  isVoid?: boolean;
  voided?: boolean;
  isDraft?: boolean;
};

const EXCLUDED_STATUSES = new Set([
  'cancelled',
  'canceled',
  'void',
  'voided',
  'deleted',
  'draft',
]);

const TRAILING_BALANCE_PATTERN = /\s*\(\s*bal(?:ance)?\s*[:=]?\s*[^)]*\)\s*$/i;

export function normalizeLookupText(value: unknown): string {
  return typeof value === 'string'
    ? value.replace(/\\/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
    : '';
}

/**
 * Normalizes a customer name/shop string and strips any trailing `(Bal: ...)` display suffix.
 */
export function normalizeCustomerName(value: unknown): string {
  let normalized = normalizeLookupText(value);
  while (normalized && TRAILING_BALANCE_PATTERN.test(normalized)) {
    normalized = normalized.replace(TRAILING_BALANCE_PATTERN, '').trim();
  }
  return normalized;
}

function normalizeIdValue(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value).trim();
  return '';
}

function makeItemIdPriceKey(itemId: string): string {
  return `id:${itemId.trim().toLowerCase()}`;
}

function makeItemNamePriceKey(itemName: string): string {
  return `name:${normalizeLookupText(itemName)}`;
}

function makeItemSkuPriceKey(itemSku: string): string {
  return `sku:${normalizeLookupText(itemSku)}`;
}

function extractSaleLineItemId(line: SaleLineLike): string {
  const candidates = [
    line.itemId,
    line.productId,
    line.item_id,
    line.product_id,
    line.id,
    line.item?.id,
    line.product?.id,
  ];
  for (const candidate of candidates) {
    const normalized = normalizeIdValue(candidate);
    if (normalized) return normalized;
  }
  return '';
}

function extractSaleLineQuantity(line: SaleLineLike): number | null {
  const candidates = [line.quantity, line.qty, line.count];
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined || candidate === '') continue;
    const parsed = Number(candidate);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function parseNumericPrice(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const direct = Number(trimmed);
    if (Number.isFinite(direct) && direct >= 0) return direct;

    const cleaned = trimmed.replace(/,/g, '').replace(/^(?:rs\.?|inr|₹|\$)\s*/i, '');
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

export function extractSaleLineUnitPrice(line: SaleLineLike): number | null {
  const candidates = [
    line.unitPrice,
    line.price,
    line.sellingPrice,
    line.rate,
    line.unit_price,
    line.selling_price,
    line.unitRate,
    line.unit_rate,
    line.salePrice,
    line.sale_price,
    line.sellPrice,
    line.sell_price,
    line.itemPrice,
    line.item_price,
    line.mrp,
  ];
  let zeroFallback: number | null = null;
  for (const candidate of candidates) {
    const parsed = parseNumericPrice(candidate);
    if (parsed === null) continue;
    if (parsed > 0) return parsed;
    if (zeroFallback === null) zeroFallback = parsed;
  }

  const quantity = extractSaleLineQuantity(line);
  if (quantity !== null && quantity > 0) {
    for (const totalCandidate of [line.subtotal, line.total, line.amount]) {
      const parsedTotal = parseNumericPrice(totalCandidate);
      if (parsedTotal !== null && parsedTotal > 0) {
        return Math.round(((parsedTotal / quantity) + Number.EPSILON) * 100) / 100;
      }
      if (parsedTotal === 0 && zeroFallback === null) {
        zeroFallback = 0;
      }
    }
  }

  return zeroFallback;
}

function parseRawLineItemsContainer(rawItems: RawSaleItemsContainer): SaleLineLike[] {
  if (Array.isArray(rawItems)) return rawItems;
  if (typeof rawItems === 'string') {
    let current: unknown = rawItems;
    for (let depth = 0; depth < 2 && typeof current === 'string'; depth++) {
      try {
        current = JSON.parse(current);
      } catch {
        return [];
      }
    }
    if (Array.isArray(current)) return current;
    if (current && typeof current === 'object') {
      return Object.values(current as Record<string, SaleLineLike>);
    }
    return [];
  }
  if (rawItems && typeof rawItems === 'object') {
    return Object.values(rawItems);
  }
  return [];
}

export function parseSaleItems(sale: SaleLike): SaleLineLike[] {
  const containers: RawSaleItemsContainer[] = [
    sale.items,
    sale.cart,
    sale.products,
    sale.lineItems,
    sale.line_items,
    sale.saleItems,
    sale.sale_items,
    sale.orderItems,
    sale.order_items,
    sale.billItems,
    sale.bill_items,
  ];

  for (const container of containers) {
    const parsed = parseRawLineItemsContainer(container);
    if (parsed.length > 0) return parsed;
  }

  return [];
}

function parseSaleCustomerObject(rawCustomer: SaleLike['customer']): SaleCustomerObjectLike | null {
  if (!rawCustomer) return null;
  if (typeof rawCustomer === 'object') return rawCustomer;
  if (typeof rawCustomer === 'string') {
    const trimmed = rawCustomer.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as SaleCustomerObjectLike;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

function looksLikeTextCustomerName(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^(?:cust_|pur-)/i.test(trimmed)) return false;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) return false;
  return /[a-z]/i.test(trimmed);
}

function extractSaleCustomerId(sale: SaleLike): string {
  const customerObj = parseSaleCustomerObject(sale.customer);
  return (
    normalizeIdValue(sale.customerId) ||
    normalizeIdValue(sale.customer_id) ||
    normalizeIdValue(customerObj?.id) ||
    normalizeIdValue(customerObj?.customerId)
  );
}

function extractSaleCustomerNames(sale: SaleLike): string[] {
  const customerObj = parseSaleCustomerObject(sale.customer);
  const rawCustomerString =
    typeof sale.customer === 'string' && !sale.customer.trim().startsWith('{')
      ? sale.customer
      : undefined;
  const rawCustomerIdAsName =
    typeof sale.customerId === 'string' && looksLikeTextCustomerName(sale.customerId)
      ? sale.customerId
      : undefined;
  const rawCandidates = [
    sale.customerName,
    sale.customer_name,
    rawCustomerString,
    customerObj?.name,
    customerObj?.customerName,
    customerObj?.customer_name,
    customerObj?.shopName,
    customerObj?.shop_name,
    sale.shopName,
    sale.shop_name,
    sale.customerShopName,
    sale.customer_shop_name,
    sale.partyName,
    sale.party_name,
    sale.clientName,
    sale.client_name,
    rawCustomerIdAsName,
  ];

  const normalized = new Set<string>();
  for (const candidate of rawCandidates) {
    const norm = normalizeCustomerName(candidate);
    if (norm) normalized.add(norm);
  }
  return Array.from(normalized);
}

export type CustomerMatchReason = 'customerId' | 'customerName' | null;

export function getSaleCustomerMatchReason(
  sale: SaleLike,
  customerId: string,
  customerName?: string | null,
  customerShopName?: string | null
): CustomerMatchReason {
  const normalizedTargetId = customerId.trim();
  const saleCustomerId = extractSaleCustomerId(sale);

  if (normalizedTargetId && saleCustomerId.toLowerCase() === normalizedTargetId.toLowerCase()) {
    return 'customerId';
  }

  const targetNames = new Set<string>();
  const normalizedName = normalizeCustomerName(customerName);
  const normalizedShopName = normalizeCustomerName(customerShopName);

  if (normalizedName) targetNames.add(normalizedName);
  if (normalizedShopName) targetNames.add(normalizedShopName);
  if (normalizedName && normalizedShopName && normalizedName !== normalizedShopName) {
    targetNames.add(normalizeCustomerName(`${customerName} (${customerShopName})`));
    targetNames.add(normalizeCustomerName(`${customerShopName} (${customerName})`));
    targetNames.add(normalizeCustomerName(`${customerName} - ${customerShopName}`));
    targetNames.add(normalizeCustomerName(`${customerShopName} - ${customerName}`));
  }

  if (targetNames.size === 0) return null;

  const saleNames = extractSaleCustomerNames(sale);
  return saleNames.some((name) => targetNames.has(name)) ? 'customerName' : null;
}

export function isSaleMatchingCustomer(
  sale: SaleLike,
  customerId: string,
  customerName?: string | null,
  customerShopName?: string | null
): boolean {
  return getSaleCustomerMatchReason(sale, customerId, customerName, customerShopName) !== null;
}

export function isExcludedSale(sale: SaleLike): boolean {
  const normalizedStatus = normalizeLookupText(sale.status);
  if (EXCLUDED_STATUSES.has(normalizedStatus)) return true;

  return Boolean(
    sale.isDeleted === true ||
      sale.deleted === true ||
      sale.deletedAt ||
      sale.isVoid === true ||
      sale.voided === true ||
      sale.isDraft === true
  );
}

export function getSaleHistoryTimestampMs(sale: SaleLike): number {
  const primary = getRecordTimestampMs(sale as Record<string, unknown>);
  if (primary !== null) return primary;

  return (
    normalizeTimestampMs(sale.updatedAt ?? sale.updated_at) ??
    0
  );
}

function collectLineItemNames(line: SaleLineLike, catalogItem?: Item | null): string[] {
  const candidates = [
    line.name,
    line.itemName,
    line.productName,
    line.item_name,
    line.product_name,
    line.title,
    line.item?.name,
    line.product?.name,
    catalogItem?.name,
  ];

  const names: string[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    const normalized = normalizeLookupText(candidate);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      names.push(normalized);
    }
  }

  return names;
}

function collectLineItemSkus(line: SaleLineLike, catalogItem?: Item | null): string[] {
  const candidates = [
    line.sku,
    line.itemSku,
    line.item_sku,
    line.productSku,
    line.product_sku,
    line.item?.sku,
    line.product?.sku,
    catalogItem?.sku,
  ];

  const skus: string[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    const normalized = normalizeLookupText(candidate);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      skus.push(normalized);
    }
  }

  return skus;
}

/**
 * Merges realtime org sales with fetched full org sales, deduplicating by sale ID.
 * Preserves realtime sales so older bills matched only by customerName are never lost.
 */
export function mergeCustomerAndRealtimeSales(
  realtimeSales: SaleLike[],
  customerSales: SaleLike[]
): SaleLike[] {
  const mergedById = new Map<string, SaleLike>();
  const unkeyedSales: SaleLike[] = [];

  for (const sale of realtimeSales) {
    if (!sale) continue;
    if (sale.id) {
      mergedById.set(sale.id, sale);
    } else {
      unkeyedSales.push(sale);
    }
  }

  for (const sale of customerSales) {
    if (!sale) continue;
    if (sale.id) {
      mergedById.set(sale.id, sale);
    } else {
      unkeyedSales.push(sale);
    }
  }

  return [...Array.from(mergedById.values()), ...unkeyedSales];
}

/**
 * Finds the most recent non-cancelled sale price per item for a specific customer.
 * Matches customer by customerId with fallback to normalized customerName/shopName,
 * parses items/cart/products line containers, extracts unitPrice/price/sellingPrice/rate,
 * and indexes items by both itemId and normalized item/product name.
 */
export function buildLastSoldItemPricesMap(
  sales: SaleLike[],
  customer: string | LastSoldPriceCustomer,
  itemsById?: Map<string, Item>
): Map<string, LastSoldItemPrice> {
  const priceMap = new Map<string, LastSoldItemPrice>();
  const customerId = typeof customer === 'string' ? customer.trim() : (customer.id || '').trim();
  const customerName = typeof customer === 'string' ? '' : (customer.name || '');
  const customerShopName = typeof customer === 'string' ? '' : (customer.shopName || '');

  if (
    (!customerId && !normalizeCustomerName(customerName) && !normalizeCustomerName(customerShopName)) ||
    sales.length === 0
  ) {
    return priceMap;
  }

  const sortedSales = sales
    .filter((sale) => !isExcludedSale(sale) && isSaleMatchingCustomer(sale, customerId, customerName, customerShopName))
    .map((sale) => ({
      sale,
      timestampMs: getSaleHistoryTimestampMs(sale),
    }))
    .sort((a, b) => b.timestampMs - a.timestampMs);

  for (const { sale, timestampMs } of sortedSales) {
    for (const line of parseSaleItems(sale)) {
      if (!line || typeof line !== 'object') continue;

      const qty = extractSaleLineQuantity(line);
      if (qty !== null && qty <= 0) {
        continue;
      }

      const unitPrice = extractSaleLineUnitPrice(line);
      if (unitPrice === null) continue;

      const rawItemId = extractSaleLineItemId(line);
      const catalogItem = rawItemId && itemsById ? itemsById.get(rawItemId) : undefined;
      const itemNames = collectLineItemNames(line, catalogItem);
      const itemSkus = collectLineItemSkus(line, catalogItem);

      if (!rawItemId && itemNames.length === 0 && itemSkus.length === 0) continue;

      const entry: LastSoldItemPrice = {
        unitPrice,
        timestamp: timestampMs,
      };

      if (rawItemId) {
        const idKey = makeItemIdPriceKey(rawItemId);
        if (!priceMap.has(idKey)) {
          priceMap.set(idKey, entry);
        }
      }

      for (const normalizedItemName of itemNames) {
        const nameKey = makeItemNamePriceKey(normalizedItemName);
        if (!priceMap.has(nameKey)) {
          priceMap.set(nameKey, entry);
        }
      }

      for (const normalizedSku of itemSkus) {
        const skuKey = makeItemSkuPriceKey(normalizedSku);
        if (!priceMap.has(skuKey)) {
          priceMap.set(skuKey, entry);
        }
      }
    }
  }

  return priceMap;
}

/**
 * Looks up the last sold price for a cart line item by itemId first, then normalized item name, then SKU.
 */
export function getLastSoldPriceForCartItem(
  priceMap: Map<string, LastSoldItemPrice>,
  line: SaleLineLike,
  item?: (Item & { itemName?: string; productName?: string }) | null
): LastSoldItemPrice | undefined {
  const itemId = extractSaleLineItemId(line);

  if (itemId) {
    const byId = priceMap.get(makeItemIdPriceKey(itemId)) ?? priceMap.get(itemId);
    if (byId) return byId;
  }

  const candidateNames = [
    item?.name,
    item?.itemName,
    item?.productName,
    line.name,
    line.itemName,
    line.productName,
    line.item_name,
    line.product_name,
    line.title,
  ];

  for (const candidateName of candidateNames) {
    const normalized = normalizeLookupText(candidateName);
    if (normalized) {
      const matched = priceMap.get(makeItemNamePriceKey(normalized));
      if (matched) return matched;
    }
  }

  const candidateSkus = [
    item?.sku,
    line.sku,
    line.itemSku,
    line.item_sku,
    line.productSku,
    line.product_sku,
  ];

  for (const candidateSku of candidateSkus) {
    const normalized = normalizeLookupText(candidateSku);
    if (normalized) {
      const matched = priceMap.get(makeItemSkuPriceKey(normalized));
      if (matched) return matched;
    }
  }

  return undefined;
}
