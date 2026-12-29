import { downloadBlob } from './reporting';

export interface SharePdfViaWhatsAppOptions {
  blob: Blob;
  filename: string;
}

export interface SharePdfResult {
  mode: 'native' | 'fallback' | 'cancelled';
}

export async function sharePdfViaWhatsApp({
  blob,
  filename,
}: SharePdfViaWhatsAppOptions): Promise<SharePdfResult> {
  const pdfFile = new File([blob], filename, { type: 'application/pdf' });

  const canNativeShareFile =
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function' &&
    (() => {
      try {
        return navigator.canShare({ files: [pdfFile] });
      } catch {
        return false;
      }
    })();

  if (canNativeShareFile) {
    try {
      await navigator.share({
        files: [pdfFile],
      });
      return { mode: 'native' };
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        return { mode: 'cancelled' };
      }
      // Fall through to direct PDF download if native share fails unexpectedly
      console.warn('Native PDF share failed, falling back to direct download:', error);
    }
  }

  // Fallback for desktop / browsers without file-sharing support:
  // download the PDF directly without opening a pre-filled WhatsApp message.
  downloadBlob(blob, filename);
  return { mode: 'fallback' };
}
