import type { CurrencyCode } from './money'
import { readPhotoText, type ScanProgress } from './ocr'
import { readReceiptText, type ReceiptReading } from './receiptText'

/** Reads a receipt photo and suggests a title and an amount. Replaceable in tests. */
export type ScanReceipt = (
  photo: Blob,
  currency: CurrencyCode,
  onProgress: (p: ScanProgress) => void,
) => Promise<ReceiptReading>

/** Reads the photo on this device (src/lib/ocr.ts), then picks out the title and the amount. */
export const scanOnDevice: ScanReceipt = async (photo, currency, onProgress) =>
  readReceiptText(await readPhotoText(photo, onProgress), currency)
