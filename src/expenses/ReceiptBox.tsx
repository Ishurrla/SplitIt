import { useRef, useState } from 'react'
import { ReceiptPhotoError, formatBytes, shrinkReceipt } from '../lib/images'
import { useBlobDataUrl } from '../lib/useBlobDataUrl'
import { Button } from '../ui/Button'
import { Icon } from '../ui/Icon'

// The receipt photo part of the expense form, as in the "Attach photo" mode of
// reference/splitit-receipts-reference.html. The photo is shrunk here, as soon as it is chosen,
// so the form can say how small it got; the dialog around the form saves it after the expense.

/** What should happen to the receipt when the expense is saved. */
export type ReceiptValue =
  /** No photo (and none saved). */
  | { kind: 'none' }
  /** Editing: the saved photo stays as it is. */
  | { kind: 'keep' }
  /** Editing: the saved photo is removed. */
  | { kind: 'remove' }
  /** A new photo, already shrunk to a small JPEG. Replaces the saved one, if any. */
  | { kind: 'new'; blob: Blob; before: number; after: number }

interface ReceiptBoxProps {
  value: ReceiptValue
  onChange: (value: ReceiptValue) => void
  /** Editing an expense that has a receipt: its size. Null for a new expense or no receipt. */
  savedBytes: number | null
  /** True while a chosen photo is being shrunk; the form waits before saving. */
  onBusyChange?: (busy: boolean) => void
  /** Shrinks a chosen photo. Replaced in tests. */
  shrink?: (file: File) => Promise<{ blob: Blob; before: number; after: number }>
}

const HINT = 'text-[.88rem] text-muted'

export function ReceiptBox({
  value,
  onChange,
  savedBytes,
  onBusyChange,
  shrink = shrinkReceipt,
}: ReceiptBoxProps) {
  const fileInput = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const preview = useBlobDataUrl(value.kind === 'new' ? value.blob : null)

  async function onFile(file: File | undefined) {
    if (!file) return
    setError(null)
    setBusy(true)
    onBusyChange?.(true)
    try {
      onChange({ kind: 'new', ...(await shrink(file)) })
    } catch (e) {
      setError(
        e instanceof ReceiptPhotoError ? e.message : 'Could not read that photo. Try another.',
      )
    } finally {
      setBusy(false)
      onBusyChange?.(false)
    }
  }

  const choose = () => {
    fileInput.current?.click()
  }
  // Removing goes back to "no photo", or, when editing, to removing the saved one.
  const remove = () => {
    onChange(savedBytes === null ? { kind: 'none' } : { kind: 'remove' })
  }
  const removeButton = (
    <Button variant="link" onClick={remove}>
      Remove photo
    </Button>
  )

  let body
  if (busy) {
    body = (
      <p role="status" className="font-semibold">
        Shrinking the photo…
      </p>
    )
  } else if (value.kind === 'new') {
    body = (
      <div className="flex items-start gap-4">
        <div className="h-[104px] w-[84px] flex-none overflow-hidden rounded-tick border-[1.5px] border-solid border-ink bg-wash">
          {preview ? (
            <img src={preview} alt="Receipt preview" className="block size-full object-cover" />
          ) : null}
        </div>
        <div className="min-w-0">
          <p className="font-semibold">Photo added</p>
          <p className={`${HINT} mt-0.5`}>
            Shrunk from {formatBytes(value.before)} to {formatBytes(value.after)}. Saved inside the
            expense.
          </p>
          <p className="mt-2">{removeButton}</p>
        </div>
      </div>
    )
  } else if (value.kind === 'keep' && savedBytes !== null) {
    body = (
      <>
        <p className="font-semibold">Receipt attached</p>
        <p className={`${HINT} mt-0.5`}>Stored with this expense · {formatBytes(savedBytes)}</p>
        <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          <Button variant="link" onClick={choose}>
            Replace photo
          </Button>
          {removeButton}
        </p>
      </>
    )
  } else {
    body = (
      <>
        <p className="text-[.95rem] font-semibold">
          Receipt photo <span className="font-normal text-muted">(optional)</span>
        </p>
        <p className={`${HINT} mt-0.5`}>
          {value.kind === 'remove'
            ? 'The saved photo will be removed when you save.'
            : 'Keep proof of what was paid. Only people in this group can see it.'}
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button onClick={choose}>
            <Icon name="photo" className="size-4" /> Take or choose a photo
          </Button>
          {value.kind === 'remove' ? (
            <Button
              variant="link"
              onClick={() => {
                onChange({ kind: 'keep' })
              }}
            >
              Keep the saved photo
            </Button>
          ) : null}
        </div>
      </>
    )
  }

  return (
    <section
      aria-label="Receipt photo"
      className="mt-[22px] rounded-[3px] border-[1.5px] border-dashed border-muted px-4 py-3.5 text-[.92rem]"
    >
      {body}
      {error ? (
        <p role="alert" className="mt-2 text-[.9rem] text-red">
          {error}
        </p>
      ) : null}
      <input
        ref={fileInput}
        type="file"
        accept="image/*"
        hidden
        aria-label="Receipt photo file"
        onChange={(e) => {
          void onFile(e.target.files?.[0])
          e.target.value = ''
        }}
      />
    </section>
  )
}
