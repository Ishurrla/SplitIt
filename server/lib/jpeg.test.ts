import { describe, expect, it } from 'vitest'
import { looksLikeJpeg, stripJpegMetadata } from './jpeg.js'

/** A segment: FF marker, then a two-byte length that counts itself, then the payload. */
function segment(marker: number, payload: number[]): number[] {
  const length = payload.length + 2
  return [0xff, marker, length >> 8, length & 0xff, ...payload]
}

const SOI = [0xff, 0xd8]
const EOI = [0xff, 0xd9]
const APP0 = segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0x00]) // "JFIF\0"
const EXIF = segment(0xe1, [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 1, 2, 3, 4]) // "Exif\0\0" + data
const XMP = segment(0xe1, [0x68, 0x74, 0x74, 0x70, 9, 9]) // another APP1
const ICC = segment(0xe2, [7, 7, 7])
const COMMENT = segment(0xfe, [0x68, 0x69]) // "hi"
const DQT = segment(0xdb, [0, 1, 2, 3])
const SOF = segment(0xc0, [8, 0, 1, 0, 1, 1, 1, 0x11, 0])
const SOS = segment(0xda, [1, 1, 0, 0, 0x3f, 0])
const SCAN_DATA = [0x12, 0xff, 0x00, 0x34, 0x56] // includes a stuffed FF 00, which is not a marker

const jpeg = (...parts: number[][]) => Uint8Array.from(parts.flat())

describe('looksLikeJpeg', () => {
  it('needs the start and end markers', () => {
    expect(looksLikeJpeg(jpeg(SOI, APP0, SOS, SCAN_DATA, EOI))).toBe(true)
    expect(looksLikeJpeg(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0]))).toBe(false) // PNG
    expect(looksLikeJpeg(jpeg(SOI, APP0, SOS, SCAN_DATA))).toBe(false) // cut off
    expect(looksLikeJpeg(Uint8Array.from([0xff, 0xd8]))).toBe(false)
  })
})

describe('stripJpegMetadata', () => {
  it('drops EXIF, XMP, ICC and comments, keeps JFIF, tables, frame and the image data', () => {
    const input = jpeg(SOI, APP0, EXIF, XMP, ICC, COMMENT, DQT, SOF, SOS, SCAN_DATA, EOI)
    expect(stripJpegMetadata(input)).toEqual(jpeg(SOI, APP0, DQT, SOF, SOS, SCAN_DATA, EOI))
  })

  it('leaves a JPEG without metadata byte for byte the same', () => {
    const input = jpeg(SOI, APP0, DQT, SOF, SOS, SCAN_DATA, EOI)
    expect(stripJpegMetadata(input)).toEqual(input)
  })

  it('skips 0xFF fill bytes before a marker', () => {
    const input = jpeg(SOI, [0xff, 0xff], EXIF, DQT, SOS, SCAN_DATA, EOI)
    expect(stripJpegMetadata(input)).toEqual(jpeg(SOI, DQT, SOS, SCAN_DATA, EOI))
  })

  it('refuses a broken structure', () => {
    // A length that runs past the end of the file.
    expect(stripJpegMetadata(jpeg(SOI, [0xff, 0xe1, 0x40, 0x00, 1, 2], EOI))).toBeNull()
    // No image data before the end.
    expect(stripJpegMetadata(jpeg(SOI, APP0, EOI))).toBeNull()
    // Junk where a marker should be.
    expect(stripJpegMetadata(jpeg(SOI, [0x00, 0x01], SOS, SCAN_DATA, EOI))).toBeNull()
    // A length below its own two bytes.
    expect(stripJpegMetadata(jpeg(SOI, [0xff, 0xdb, 0x00, 0x01], SOS, SCAN_DATA, EOI))).toBeNull()
  })
})
