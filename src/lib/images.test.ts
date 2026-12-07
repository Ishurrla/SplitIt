import { describe, expect, it } from 'vitest'
import {
  MAX_UPLOAD_BYTES,
  RECEIPT_LADDER,
  fitWithin,
  formatBytes,
  imageProblem,
  receiptFileProblem,
  shrinkWithLadder,
  type JpegEncoder,
} from './images'

describe('imageProblem', () => {
  it('accepts JPEG, PNG and WebP under 5 MB', () => {
    expect(imageProblem({ type: 'image/jpeg', size: 1000 })).toBeNull()
    expect(imageProblem({ type: 'image/png', size: MAX_UPLOAD_BYTES - 1 })).toBeNull()
    expect(imageProblem({ type: 'image/webp', size: 1 })).toBeNull()
  })

  it('rejects other types, SVG included', () => {
    expect(imageProblem({ type: 'image/svg+xml', size: 10 })).toMatch(/not a photo/)
    expect(imageProblem({ type: 'application/pdf', size: 10 })).toMatch(/not a photo/)
    expect(imageProblem({ type: '', size: 10 })).toMatch(/not a photo/)
  })

  it('rejects 5 MB and over, matching storage.rules', () => {
    expect(imageProblem({ type: 'image/jpeg', size: MAX_UPLOAD_BYTES })).toMatch(/5 MB/)
  })
})

describe('fitWithin', () => {
  it('shrinks the long side to the limit and keeps the shape', () => {
    expect(fitWithin(4000, 3000, 1600)).toEqual({ width: 1600, height: 1200 })
    expect(fitWithin(1080, 1920, 1600)).toEqual({ width: 900, height: 1600 })
  })

  it('never enlarges a small photo', () => {
    expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 })
  })
})

describe('receiptFileProblem', () => {
  it("takes any image up to 15 MB, with the prototype's messages otherwise", () => {
    expect(receiptFileProblem({ type: 'image/jpeg', size: 15_000_000 })).toBeNull()
    expect(receiptFileProblem({ type: 'image/heic', size: 3_000_000 })).toBeNull()
    expect(receiptFileProblem({ type: 'application/pdf', size: 100 })).toBe(
      'That file is not a photo. Choose a JPG or PNG.',
    )
    expect(receiptFileProblem({ type: 'image/jpeg', size: 15_000_001 })).toBe(
      'That photo is very large. Try one under 15 MB.',
    )
  })
})

describe('shrinkWithLadder', () => {
  /** A fake encoder: each step of the ladder gives a blob of the next size in the list. */
  function encoderGiving(sizes: number[]) {
    const calls: [number, number][] = []
    let i = 0
    const encode: JpegEncoder = (maxSide, quality) => {
      calls.push([maxSide, quality])
      return Promise.resolve(new Blob([new Uint8Array(sizes[i++] ?? 0)]))
    }
    return { encode, calls }
  }

  it('is 1000px at 0.72, then 800px at 0.6, then 640px at 0.5', () => {
    expect(RECEIPT_LADDER).toEqual([
      [1000, 0.72],
      [800, 0.6],
      [640, 0.5],
    ])
  })

  it('stops at the first step under 250 KB', async () => {
    const { encode, calls } = encoderGiving([180_000])
    expect((await shrinkWithLadder(encode)).size).toBe(180_000)
    expect(calls).toEqual([[1000, 0.72]])
  })

  it('goes down the ladder while the photo is too big', async () => {
    const { encode, calls } = encoderGiving([400_000, 249_999])
    expect((await shrinkWithLadder(encode)).size).toBe(249_999)
    expect(calls).toEqual([
      [1000, 0.72],
      [800, 0.6],
    ])
  })

  it('exactly 250,000 bytes is not under the target, so it tries the next step', async () => {
    const { encode, calls } = encoderGiving([250_000, 120_000])
    expect((await shrinkWithLadder(encode)).size).toBe(120_000)
    expect(calls).toHaveLength(2)
  })

  it('keeps the last step if the server can still store it', async () => {
    const { encode, calls } = encoderGiving([500_000, 400_000, 260_000])
    expect((await shrinkWithLadder(encode)).size).toBe(260_000)
    expect(calls).toHaveLength(3)
  })

  it('refuses a photo that is still too big after the last step', async () => {
    const { encode } = encoderGiving([900_000, 700_000, 260_001])
    await expect(shrinkWithLadder(encode)).rejects.toThrow(
      "Couldn't make this photo small enough. Try another.",
    )
  })
})

describe('formatBytes', () => {
  it('rounds like the prototype', () => {
    expect(formatBytes(180_400)).toBe('180 KB')
    expect(formatBytes(120)).toBe('1 KB')
    expect(formatBytes(3_240_000)).toBe('3.2 MB')
  })
})
