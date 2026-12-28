export interface OpenWhatsAppPdfLinkOptions {
  phone?: string | null;
  url: string;
}

/**
 * Cleans a phone number into digits suitable for `https://wa.me/<phone>`.
 * - Strips all non-digit characters.
 * - Normalizes 11-digit numbers starting with `0` and 10-digit local Indian numbers to `91...`.
 */
export function cleanPhoneForWhatsApp(phone?: string | null): string {
  if (!phone) return '';
  let digits = phone.replace(/\D/g, '');
  if (!digits) return '';

  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.length === 10) {
    digits = `91${digits}`;
  }

  return digits;
}

/**
 * Builds an absolute URL rooted at the current app origin.
 */
export function buildAppUrl(path: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${origin}${normalizedPath}`;
}

/**
 * Opens WhatsApp directly via `wa.me` with ONLY the direct link to view/download the PDF
 * (no summary text, no native Web Share API / share sheet picker).
 */
export function openWhatsAppPdfLink({ phone, url }: OpenWhatsAppPdfLinkOptions): string {
  const cleanedPhone = cleanPhoneForWhatsApp(phone);
  const encodedText = encodeURIComponent(url);
  const whatsappUrl = cleanedPhone
    ? `https://wa.me/${cleanedPhone}?text=${encodedText}`
    : `https://wa.me/?text=${encodedText}`;

  if (typeof window !== 'undefined') {
    window.open(whatsappUrl, '_blank', 'noopener,noreferrer');
  }

  return whatsappUrl;
}
