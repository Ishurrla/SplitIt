// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReceiptPhotoError } from '../lib/images'
import { ReaderDownloadError, type ScanProgress } from '../lib/ocr'
import type { ReceiptReading } from '../lib/receiptText'
import { ReceiptBox, type ReceiptSuggestion, type ReceiptValue } from './ReceiptBox'
import type { ScanReceipt } from '../lib/scanReceipt'

// The states of the receipt box in reference/splitit-receipts-reference.html, with shrinking and
// reading mocked: what matters here is what the person sees and what the form is told.

afterEach(cleanup)

type Shrink = (file: File) => Promise<{ blob: Blob; before: number; after: number }>

const shrunk: Shrink = () =>
  Promise.resolve({ blob: new Blob([new Uint8Array(10)]), before: 3_200_000, after: 180_000 })

/** A scan the test drives by hand: report progress, then finish with a reading or an error. */
function controlledScan() {
  let progress: (p: ScanProgress) => void = () => undefined
  let finish: (r: ReceiptReading) => void = () => undefined
  let fail: (e: Error) => void = () => undefined
  const scan = vi.fn<ScanReceipt>(
    (_photo, _currency, onProgress) =>
      new Promise((resolve, reject) => {
        progress = onProgress
        finish = resolve
        fail = reject
      }),
  )
  const step = async (f: () => void) => {
    await act(async () => {
      f()
      await Promise.resolve()
    })
  }
  return {
    scan,
    progress: (p: ScanProgress) =>
      step(() => {
        progress(p)
      }),
    finish: (r: ReceiptReading) =>
      step(() => {
        finish(r)
      }),
    fail: (e: Error) =>
      step(() => {
        fail(e)
      }),
  }
}

function renderBox(opts: { savedBytes?: number | null; shrink?: Shrink; scan?: ScanReceipt } = {}) {
  const savedBytes = opts.savedBytes ?? null
  const changes: ReceiptValue[] = []
  const suggestions: ReceiptSuggestion[] = []
  const busy: boolean[] = []
  function Harness() {
    const [value, setValue] = useState<ReceiptValue>(
      savedBytes === null ? { kind: 'none' } : { kind: 'keep' },
    )
    return (
      <ReceiptBox
        value={value}
        onChange={(v) => {
          changes.push(v)
          setValue(v)
        }}
        savedBytes={savedBytes}
        currency="NGN"
        onSuggest={(s) => suggestions.push(s)}
        onBusyChange={(b) => busy.push(b)}
        shrink={opts.shrink ?? shrunk}
        scan={opts.scan ?? (() => new Promise<ReceiptReading>(() => undefined))}
      />
    )
  }
  render(<Harness />)
  return { changes, suggestions, busy }
}

/** A chosen file. Its contents don't matter: shrinking and reading are mocked. */
const photo = () => new File([new Uint8Array(8)], 'receipt.jpg', { type: 'image/jpeg' })

async function pick(file: File = photo()) {
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Receipt photo file'), { target: { files: [file] } })
    await Promise.resolve()
  })
}

const announced = () => screen.getByRole('status').textContent
/** Visible text only: the screen-reader status line repeats some of it. */
const VISIBLE = { ignore: '[role=status], script, style' }
const untick = () => {
  fireEvent.click(screen.getByRole('checkbox', { name: 'Read the amount from the photo' }))
}

describe('<ReceiptBox> before a photo', () => {
  it('offers a photo, with "Read the amount from the photo" ticked', () => {
    renderBox()
    expect(
      screen.getByText(
        'Add the receipt and SplitIt will suggest the amount. You always check it first.',
      ),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Take or choose a photo' })).toBeTruthy()
    const tick = screen.getByRole('checkbox', { name: 'Read the amount from the photo' })
    expect((tick as HTMLInputElement).checked).toBe(true)
  })

  it('unticked, it is only about keeping the photo', () => {
    renderBox()
    untick()
    expect(
      screen.getByText('Keep proof of what was paid. Only people in this group can see it.'),
    ).toBeTruthy()
  })
})

describe('<ReceiptBox> scanning', () => {
  it('the first time: "Downloading the reader (about 4 MB, once)" with progress, then reading', async () => {
    const s = controlledScan()
    const { busy } = renderBox({ scan: s.scan })
    await pick()
    expect(busy).toEqual([true, false])
    await s.progress({ stage: 'downloading', loaded: 2_404_421, total: 6_011_052 })
    expect(screen.getByText('Downloading the reader (about 4 MB, once)')).toBeTruthy()
    const bar = screen.getByRole('progressbar', { name: 'Downloading the reader' })
    expect(bar.getAttribute('aria-valuenow')).toBe('40')
    expect(screen.getByText(/40% · 2\.4 MB of 6\.0 MB/)).toBeTruthy()
    expect(announced()).toBe('Downloading the reader, 40%')

    await s.progress({ stage: 'reading' })
    expect(screen.getByText('Reading the receipt…', VISIBLE)).toBeTruthy()
    expect(
      screen.getByText('This happens on your device. The photo is not uploaded for scanning.'),
    ).toBeTruthy()
    expect(announced()).toBe('Reading the receipt…')
    // The sweep line over the thumbnail (hidden with reduced motion, see tokens.css).
    expect(document.querySelector('.scan-sweep')).not.toBeNull()
  })

  it('a clear reading fills in the title and the amount, then says to check them', async () => {
    const s = controlledScan()
    const { suggestions } = renderBox({ scan: s.scan })
    await pick()
    await s.finish({ kind: 'clear', title: 'Shoprite Lekki', amountMinor: 1_763_000 })
    expect(suggestions).toEqual([{ title: 'Shoprite Lekki', amountMinor: 1_763_000 }])
    expect(
      screen.getByText(/Filled in from the receipt\. Change anything that looks wrong\./),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Scan again' })).toBeTruthy()
    expect(document.querySelector('.scan-sweep')).toBeNull()
    expect(announced()).toBe('Filled in from the receipt. Check the title and the amount.')
    expect(s.scan).toHaveBeenCalledWith(expect.any(File), 'NGN', expect.any(Function))
  })

  it('several amounts: the picker, most likely marked; picking one fills it in', async () => {
    const s = controlledScan()
    const { suggestions } = renderBox({ scan: s.scan })
    await pick()
    await s.finish({
      kind: 'several',
      title: 'Corner Shop',
      candidates: [
        { label: 'Total', amountMinor: 1_800_000, likely: true },
        { label: 'Sub-total', amountMinor: 2_000_000, likely: false },
      ],
    })
    expect(screen.getByText('Found more than one amount.')).toBeTruthy()
    expect(screen.getByText('Which one is the total?')).toBeTruthy()
    const list = within(screen.getByRole('list', { name: 'Amounts found on the receipt' }))
    const options = list.getAllByRole('button')
    expect(options.map((b) => b.textContent)).toEqual([
      'Total (most likely)₦18,000',
      'Sub-total₦20,000',
    ])
    expect(suggestions).toEqual([])
    fireEvent.click(options[1] as HTMLElement)
    expect(suggestions).toEqual([{ title: 'Corner Shop', amountMinor: 2_000_000 }])
    expect(screen.queryByRole('list', { name: 'Amounts found on the receipt' })).toBeNull()
  })

  it('nothing readable: "Couldn\'t read this photo", type it or choose another', async () => {
    const s = controlledScan()
    const { suggestions } = renderBox({ scan: s.scan })
    await pick()
    await s.finish({ kind: 'none', title: null })
    expect(screen.getByText("Couldn't read this photo.")).toBeTruthy()
    expect(screen.getByRole('button', { name: 'choose another photo' })).toBeTruthy()
    expect(suggestions).toEqual([])
    expect(announced()).toBe("Couldn't read this photo. Type the amount yourself.")
  })

  it('the reader could not be downloaded: says so and offers to scan again', async () => {
    const s = controlledScan()
    renderBox({ scan: s.scan })
    await pick()
    await s.fail(new ReaderDownloadError('offline'))
    expect(screen.getByText("Couldn't download the reader.", VISIBLE)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'scan again' }))
    expect(s.scan).toHaveBeenCalledTimes(2)
  })

  it('unticked: the photo is only attached, with "Scan for the amount" for later', async () => {
    const s = controlledScan()
    const { suggestions } = renderBox({ scan: s.scan })
    untick()
    await pick()
    expect(s.scan).not.toHaveBeenCalled()
    expect(screen.getByText('Photo added')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Scan for the amount' }))
    await s.finish({ kind: 'clear', title: null, amountMinor: 500_000 })
    expect(suggestions).toEqual([{ title: null, amountMinor: 500_000 }])
  })

  it('a result that arrives after the photo was removed is ignored', async () => {
    const s = controlledScan()
    const { suggestions } = renderBox({ scan: s.scan })
    await pick()
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }))
    await s.finish({ kind: 'clear', title: 'Late', amountMinor: 1 })
    expect(suggestions).toEqual([])
    expect(screen.getByRole('button', { name: 'Take or choose a photo' })).toBeTruthy()
  })
})

describe('<ReceiptBox> the photo itself', () => {
  it('shows "Shrinking the photo…", then the photo and how small it got', async () => {
    let finish: (v: Awaited<ReturnType<Shrink>>) => void = () => undefined
    const { changes } = renderBox({
      shrink: () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    })
    untick()
    await pick()
    expect(announced()).toBe('Shrinking the photo…')
    await act(async () => {
      finish({ blob: new Blob([new Uint8Array(10)]), before: 3_200_000, after: 180_000 })
      await Promise.resolve()
    })
    expect(screen.getByText('Photo added')).toBeTruthy()
    expect(screen.getByText('Shrunk from 3.2 MB to 180 KB. Saved inside the expense.')).toBeTruthy()
    expect((await screen.findByAltText('Receipt preview')).getAttribute('src')).toMatch(/^data:/)
    expect(changes.at(-1)).toMatchObject({ kind: 'new', before: 3_200_000, after: 180_000 })
  })

  it('a photo that was already small just says its size', async () => {
    renderBox({
      shrink: () =>
        Promise.resolve({ blob: new Blob([new Uint8Array(10)]), before: 120_307, after: 121_000 }),
    })
    untick()
    await pick()
    expect(screen.getByText('121 KB, already small. Saved inside the expense.')).toBeTruthy()
  })

  it('"Remove photo" goes back to no photo', async () => {
    const { changes } = renderBox()
    await pick()
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }))
    expect(changes.at(-1)).toEqual({ kind: 'none' })
    expect(screen.getByRole('button', { name: 'Take or choose a photo' })).toBeTruthy()
  })

  it.each([
    ['That file is not a photo. Choose a JPG or PNG.'],
    ['That photo is very large. Try one under 15 MB.'],
    ["Couldn't make this photo small enough. Try another."],
  ])('shows the problem in plain words: %s', async (message) => {
    const s = controlledScan()
    const { changes } = renderBox({
      shrink: () => Promise.reject(new ReceiptPhotoError(message)),
      scan: s.scan,
    })
    await pick()
    expect(screen.getByRole('alert').textContent).toBe(message)
    expect(changes).toEqual([])
    expect(s.scan).not.toHaveBeenCalled()
  })

  it('any other failure reads as "Could not read that photo"', async () => {
    renderBox({ shrink: () => Promise.reject(new Error('canvas exploded')) })
    await pick()
    expect(screen.getByRole('alert').textContent).toBe('Could not read that photo. Try another.')
  })
})

describe('<ReceiptBox> editing an expense that has a receipt', () => {
  it('shows the saved photo by its size, without loading it', () => {
    renderBox({ savedBytes: 140_000 })
    expect(screen.getByText('Receipt attached')).toBeTruthy()
    expect(screen.getByText('Stored with this expense · 140 KB')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Replace photo' })).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('"Remove photo" marks it for removal, and "Keep the saved photo" undoes that', () => {
    const { changes } = renderBox({ savedBytes: 140_000 })
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }))
    expect(changes.at(-1)).toEqual({ kind: 'remove' })
    expect(screen.getByText('The saved photo will be removed when you save.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep the saved photo' }))
    expect(changes.at(-1)).toEqual({ kind: 'keep' })
  })

  it('replacing it with a new photo, then removing that, removes the saved one too', async () => {
    const { changes } = renderBox({ savedBytes: 140_000 })
    await pick()
    expect(changes.at(-1)).toMatchObject({ kind: 'new' })
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }))
    expect(changes.at(-1)).toEqual({ kind: 'remove' })
  })
})
