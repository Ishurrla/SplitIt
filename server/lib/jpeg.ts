// Checks and cleans a receipt photo before it is stored (decision log 36).
//
// The browser re-encodes every photo through a canvas, which already drops metadata. Someone
// calling the API directly could still send a JPEG carrying EXIF (GPS location, camera serial),
// so the server removes every APP1 to APP15 and COM segment itself. APP0 (JFIF) stays: some
// decoders use it. No image library: a JPEG is a list of length-prefixed segments up to the
// start of the image data, which is copied unchanged.

const SOI = 0xd8 // start of image
const EOI = 0xd9 // end of image
const SOS = 0xda // start of scan: compressed image data follows, up to EOI
const APP1 = 0xe1
const APP15 = 0xef
const COM = 0xfe

/** Starts with the JPEG start-of-image marker and ends with end-of-image. */
export function looksLikeJpeg(bytes: Uint8Array): boolean {
  const n = bytes.length
  return (
    n >= 4 &&
    bytes[0] === 0xff &&
    bytes[1] === SOI &&
    bytes[2] === 0xff &&
    bytes[n - 2] === 0xff &&
    bytes[n - 1] === EOI
  )
}

/**
 * The same JPEG without metadata segments (APP1 to APP15 and comments), or null when the segment
 * structure is broken. Only call on bytes that pass looksLikeJpeg.
 */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array | null {
  const kept: Uint8Array[] = [bytes.subarray(0, 2)]
  let i = 2
  for (;;) {
    // Markers may be preceded by any number of 0xFF fill bytes.
    if (i >= bytes.length || bytes[i] !== 0xff) return null
    while (i < bytes.length && bytes[i] === 0xff) i++
    const marker = bytes[i]
    if (marker === undefined) return null
    const start = i - 1
    i++
    if (marker === EOI) return null // no image data at all
    // Every marker before the image data carries a two-byte length that includes itself.
    const hi = bytes[i]
    const lo = bytes[i + 1]
    if (hi === undefined || lo === undefined) return null
    const length = (hi << 8) | lo
    if (length < 2 || i + length > bytes.length) return null
    const end = i + length
    if (marker === SOS) {
      kept.push(bytes.subarray(start)) // the scan header, the image data and EOI, unchanged
      break
    }
    const isMetadata = (marker >= APP1 && marker <= APP15) || marker === COM
    if (!isMetadata) kept.push(bytes.subarray(start, end))
    i = end
  }
  const out = new Uint8Array(kept.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of kept) {
    out.set(part, at)
    at += part.length
  }
  return out
}
