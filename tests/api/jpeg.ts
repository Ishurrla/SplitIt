// Small JPEG files for the receipt tests. The server checks the JPEG structure (markers and
// segment lengths), not the pixels, so these are made of real segments with filler image data.

function segment(marker: number, payload: number[]): number[] {
  const length = payload.length + 2
  return [0xff, marker, length >> 8, length & 0xff, ...payload]
}

const SOI = [0xff, 0xd8]
const EOI = [0xff, 0xd9]
const JFIF = segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0])
const QUANT = segment(0xdb, [0, ...Array.from({ length: 64 }, () => 1)])
const FRAME = segment(0xc0, [8, 0, 16, 0, 16, 1, 1, 0x11, 0])
const SCAN = segment(0xda, [1, 1, 0, 0, 0x3f, 0])
/** An EXIF segment with a made-up GPS tag in it, which the server must remove. */
export const EXIF_SEGMENT = segment(0xe1, [
  ...Array.from('Exif\0\0GPS 6.4281N 3.4219E', (ch) => ch.charCodeAt(0)),
])

/** A JPEG of exactly `size` bytes, optionally carrying an EXIF segment. */
export function jpeg(size = 2_000, opts: { exif?: boolean } = {}): Buffer {
  const head = [...SOI, ...JFIF, ...(opts.exif ? EXIF_SEGMENT : []), ...QUANT, ...FRAME, ...SCAN]
  const fill = size - head.length - EOI.length
  if (fill < 1) throw new Error(`A test JPEG needs at least ${head.length + 3} bytes`)
  // Image data never contains a bare 0xFF, so any byte value below it will do.
  const data = Array.from({ length: fill }, (_, i) => (i * 7) % 255)
  return Buffer.from([...head, ...data, ...EOI])
}

export const base64 = (bytes: Buffer | Uint8Array) => Buffer.from(bytes).toString('base64')

/** The first bytes of a PNG: a real image, but not a JPEG. */
export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
