// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { ReceiptPhotoError } from '../lib/images'
import { ReceiptBox, type ReceiptValue } from './ReceiptBox'

// The states of the receipt box in reference/splitit-receipts-reference.html ("Attach photo"),
// with the shrinking mocked: what matters here is what the person sees and what the form gets.

afterEach(cleanup)

type Shrink = (file: File) => Promise<{ blob: Blob; before: number; after: number }>

function renderBox(opts: { savedBytes?: number | null; shrink?: Shrink } = {}) {
  const savedBytes = opts.savedBytes ?? null
  const changes: ReceiptValue[] = []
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
        onBusyChange={(b) => busy.push(b)}
        shrink={opts.shrink ?? (() => Promise.reject(new Error('not used')))}
      />
    )
  }
  render(<Harness />)
  return { changes, busy }
}

/** A chosen file. Its contents don't matter: shrinking is mocked. */
const photo = () => new File([new Uint8Array(8)], 'receipt.jpg', { type: 'image/jpeg' })

async function pick(file: File = photo()) {
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Receipt photo file'), { target: { files: [file] } })
    await Promise.resolve()
  })
}

const shrunk: Shrink = () =>
  Promise.resolve({ blob: new Blob([new Uint8Array(10)]), before: 3_200_000, after: 180_000 })

describe('<ReceiptBox> adding an expense', () => {
  it('starts empty, with the prototype wording', () => {
    renderBox()
    expect(screen.getByText('Receipt photo')).toBeTruthy()
    expect(screen.getByText('(optional)')).toBeTruthy()
    expect(
      screen.getByText('Keep proof of what was paid. Only people in this group can see it.'),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Take or choose a photo' })).toBeTruthy()
  })

  it('shows "Shrinking the photo…" while it works, then the photo and how small it got', async () => {
    let finish: (v: Awaited<ReturnType<Shrink>>) => void = () => undefined
    const { changes, busy } = renderBox({
      shrink: () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    })
    await pick()
    expect(screen.getByRole('status').textContent).toBe('Shrinking the photo…')
    await act(async () => {
      finish({ blob: new Blob([new Uint8Array(10)]), before: 3_200_000, after: 180_000 })
      await Promise.resolve()
    })
    expect(screen.getByText('Photo added')).toBeTruthy()
    expect(screen.getByText('Shrunk from 3.2 MB to 180 KB. Saved inside the expense.')).toBeTruthy()
    // The preview is read from the shrunk photo, not the original file.
    expect((await screen.findByAltText('Receipt preview')).getAttribute('src')).toMatch(/^data:/)
    expect(changes.at(-1)).toMatchObject({ kind: 'new', before: 3_200_000, after: 180_000 })
    expect(busy).toEqual([true, false])
  })

  it('"Remove photo" goes back to no photo', async () => {
    const { changes } = renderBox({ shrink: shrunk })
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
    const { changes } = renderBox({ shrink: () => Promise.reject(new ReceiptPhotoError(message)) })
    await pick()
    expect(screen.getByRole('alert').textContent).toBe(message)
    expect(changes).toEqual([])
    expect(screen.getByRole('button', { name: 'Take or choose a photo' })).toBeTruthy()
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
    expect(screen.getByText('Receipt attached')).toBeTruthy()
  })

  it('replacing it with a new photo, then removing that, removes the saved one too', async () => {
    const { changes } = renderBox({ savedBytes: 140_000, shrink: shrunk })
    await pick()
    expect(changes.at(-1)).toMatchObject({ kind: 'new' })
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }))
    expect(changes.at(-1)).toEqual({ kind: 'remove' })
  })
})
