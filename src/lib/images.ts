import { RECEIPT_MAX_BYTES, RECEIPT_TARGET_BYTES } from '../../server/shared/schemas'

// Photos chosen in the browser.
// - Covers and profile photos (Storage, emulators only): checked, then shrunk to a JPEG of at
//   most 1600px on the long side, well under the 5 MB limit that storage.rules enforces.
// - Receipts (Firestore, everywhere): shrunk much further, to under about 250 KB, because each one
//   is stored inside a Firestore document (decision log 36).

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024
const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp']
export const ACCEPT_ATTR = ACCEPTED.join(',')

/** What is wrong with the chosen file, in words for the person, or null if it is fine. */
export function imageProblem(file: Pick<File, 'type' | 'size'>): string | null {
  if (!ACCEPTED.includes(file.type))
    return 'That file is not a photo. Choose a JPG, PNG or WebP image.'
  if (file.size >= MAX_UPLOAD_BYTES) return 'That photo is 5 MB or more. Choose a smaller one.'
  return null
}

/** The size to draw at so the long side is at most `max`, keeping the shape. Never enlarges. */
export function fitWithin(
  width: number,
  height: number,
  max: number,
): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

/** Re-encodes the photo as a JPEG no larger than `max` px on its long side. */
export async function resizeToJpeg(file: Blob, max = 1600, quality = 0.85): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const size = fitWithin(bitmap.width, bitmap.height, max)
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This browser cannot resize photos.')
  ctx.drawImage(bitmap, 0, 0, size.width, size.height)
  bitmap.close()
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob)
        else reject(new Error('Could not read that photo. Try another.'))
      },
      'image/jpeg',
      quality,
    )
  })
}

/** A random file name, so a new upload never overwrites a photo someone is still looking at. */
export function newPhotoName(): string {
  return `${crypto.randomUUID()}.jpg`
}

// ---------- receipts ----------

/** The largest photo anyone can pick for a receipt, before shrinking. */
export const RECEIPT_PICK_MAX_BYTES = 15_000_000

/** Long side in px and JPEG quality, tried in order until the photo is small enough. */
export const RECEIPT_LADDER: readonly (readonly [maxSide: number, quality: number])[] = [
  [1000, 0.72],
  [800, 0.6],
  [640, 0.5],
]

/** A photo that can't be used as a receipt; the message is for the person. */
export class ReceiptPhotoError extends Error {}

/** Draws the photo with its long side at most `maxSide` px and encodes it as a JPEG. */
export type JpegEncoder = (maxSide: number, quality: number) => Promise<Blob>

/** What is wrong with the chosen file, in the prototype's words, or null if it can be tried. */
export function receiptFileProblem(file: Pick<File, 'type' | 'size'>): string | null {
  if (!file.type.startsWith('image/')) return 'That file is not a photo. Choose a JPG or PNG.'
  if (file.size > RECEIPT_PICK_MAX_BYTES) return 'That photo is very large. Try one under 15 MB.'
  return null
}

/**
 * Tries each step of the ladder and keeps the first result under the target size. The last step
 * is kept if it is still within what the server stores; anything bigger is refused here rather
 * than sent to be refused.
 */
export async function shrinkWithLadder(encode: JpegEncoder): Promise<Blob> {
  let last: Blob | null = null
  for (const [maxSide, quality] of RECEIPT_LADDER) {
    last = await encode(maxSide, quality)
    if (last.size < RECEIPT_TARGET_BYTES) return last
  }
  if (last && last.size <= RECEIPT_MAX_BYTES) return last
  throw new ReceiptPhotoError("Couldn't make this photo small enough. Try another.")
}

/** Shrinks a chosen photo for a receipt: a JPEG of about 100 to 250 KB. */
export async function shrinkReceipt(
  file: File,
): Promise<{ blob: Blob; before: number; after: number }> {
  const problem = receiptFileProblem(file)
  if (problem) throw new ReceiptPhotoError(problem)
  let bitmap: ImageBitmap
  try {
    // from-image: a phone photo taken sideways is drawn the right way up.
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new ReceiptPhotoError('Could not read that photo. Try another.')
  }
  try {
    const blob = await shrinkWithLadder((maxSide, quality) => {
      const size = fitWithin(bitmap.width, bitmap.height, maxSide)
      const canvas = document.createElement('canvas')
      canvas.width = size.width
      canvas.height = size.height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new ReceiptPhotoError('Could not read that photo. Try another.')
      ctx.drawImage(bitmap, 0, 0, size.width, size.height)
      return new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (blob) => {
            if (blob) resolve(blob)
            else reject(new ReceiptPhotoError('Could not read that photo. Try another.'))
          },
          'image/jpeg',
          quality,
        )
      })
    })
    return { blob, before: file.size, after: blob.size }
  } finally {
    bitmap.close()
  }
}

/** A size for people, as in the prototype: "180 KB", "3.2 MB" (1 KB = 1,000 bytes). */
export function formatBytes(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} MB`
  return `${Math.max(1, Math.round(n / 1_000))} KB`
}
