import { useRef, useState } from 'react'
import { ReceiptPhotoError, formatBytes, shrinkReceipt } from '../lib/images'
import { formatMinor, type CurrencyCode } from '../lib/money'
import { ReaderDownloadError } from '../lib/ocr'
import { scanOnDevice, type ScanReceipt } from '../lib/scanReceipt'
import type { AmountCandidate } from '../lib/receiptText'
import { useBlobDataUrl } from '../lib/useBlobDataUrl'
import { Button } from '../ui/Button'
import { Icon } from '../ui/Icon'

// The receipt photo part of the expense form, as in reference/splitit-receipts-reference.html
// ("Scan to fill"). The photo is shrunk as soon as it is chosen (to be stored with the expense),
// and, unless "Read the amount from the photo" is unticked, read in the browser to suggest a title
// and an amount (decision log 38). Suggestions only: the form tags them and never saves on its own.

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

/** A suggestion for the form from a scanned receipt. */
export interface ReceiptSuggestion {
  title: string | null
  amountMinor?: number
}

type Scan =
  | { stage: 'idle' }
  | { stage: 'downloading'; loaded: number; total: number }
  | { stage: 'reading' }
  | { stage: 'done' }
  | { stage: 'several'; title: string | null; candidates: AmountCandidate[] }
  | { stage: 'none' }
  | { stage: 'failed' }

/** The two slow, browser-only steps, replaceable in tests. */
export interface ReceiptTools {
  /** Shrinks a chosen photo. */
  shrink?: (file: File) => Promise<{ blob: Blob; before: number; after: number }>
  /** Reads a photo. */
  scan?: ScanReceipt
}

interface ReceiptBoxProps {
  value: ReceiptValue
  onChange: (value: ReceiptValue) => void
  /** Editing an expense that has a receipt: its size. Null for a new expense or no receipt. */
  savedBytes: number | null
  /** The group's currency, which decides how amounts on the receipt are read. */
  currency: CurrencyCode
  /** Called with what the scan suggests. */
  onSuggest: (suggestion: ReceiptSuggestion) => void
  /** True while a chosen photo is being shrunk; the form waits before saving. */
  onBusyChange?: (busy: boolean) => void
  /** Shrinks a chosen photo. Replaced in tests. */
  shrink?: (file: File) => Promise<{ blob: Blob; before: number; after: number }>
  /** Reads a photo. Replaced in tests. */
  scan?: ScanReceipt
}

const HINT = 'text-[.88rem] text-muted'

/** What a screen reader hears as the scan moves on. Progress is announced in tens of percent. */
function announcement(scan: Scan, shrinking: boolean): string {
  if (shrinking) return 'Shrinking the photo…'
  switch (scan.stage) {
    case 'downloading':
      return `Downloading the reader, ${Math.floor((scan.loaded / Math.max(1, scan.total)) * 10) * 10}%`
    case 'reading':
      return 'Reading the receipt…'
    case 'done':
      return 'Filled in from the receipt. Check the title and the amount.'
    case 'several':
      return 'Found more than one amount. Choose the total.'
    case 'none':
      return "Couldn't read this photo. Type the amount yourself."
    case 'failed':
      return "Couldn't download the reader."
    default:
      return ''
  }
}

export function ReceiptBox({
  value,
  onChange,
  savedBytes,
  currency,
  onSuggest,
  onBusyChange,
  shrink = shrinkReceipt,
  scan = scanOnDevice,
}: ReceiptBoxProps) {
  const fileInput = useRef<HTMLInputElement>(null)
  const [shrinking, setShrinking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [readAmount, setReadAmount] = useState(true)
  /** The photo as chosen, kept to read again: reading the full-size photo beats the shrunk one. */
  const [original, setOriginal] = useState<File | null>(null)
  const [scanState, setScanState] = useState<Scan>({ stage: 'idle' })
  /** Each scan's number, so a scan that finishes after the photo changed is ignored. */
  const scanRun = useRef(0)
  const preview = useBlobDataUrl(value.kind === 'new' ? value.blob : null)

  async function runScan(photo: File) {
    const run = ++scanRun.current
    const stillCurrent = () => run === scanRun.current
    setScanState({ stage: 'reading' })
    try {
      const reading = await scan(photo, currency, (p) => {
        if (stillCurrent()) setScanState(p)
      })
      if (!stillCurrent()) return
      if (reading.kind === 'clear') {
        onSuggest({ title: reading.title, amountMinor: reading.amountMinor })
        setScanState({ stage: 'done' })
      } else if (reading.kind === 'several') {
        setScanState({ stage: 'several', title: reading.title, candidates: reading.candidates })
      } else {
        setScanState({ stage: 'none' })
      }
    } catch (e) {
      if (!stillCurrent()) return
      setScanState({ stage: e instanceof ReaderDownloadError ? 'failed' : 'none' })
    }
  }

  async function onFile(file: File | undefined) {
    if (!file) return
    setError(null)
    setShrinking(true)
    onBusyChange?.(true)
    scanRun.current++ // a scan of the previous photo no longer counts
    setScanState({ stage: 'idle' })
    try {
      onChange({ kind: 'new', ...(await shrink(file)) })
      setOriginal(file)
      if (readAmount) void runScan(file)
    } catch (e) {
      setError(
        e instanceof ReceiptPhotoError ? e.message : 'Could not read that photo. Try another.',
      )
    } finally {
      setShrinking(false)
      onBusyChange?.(false)
    }
  }

  const choose = () => {
    fileInput.current?.click()
  }
  // Removing goes back to "no photo", or, when editing, to removing the saved one.
  const remove = () => {
    scanRun.current++
    setOriginal(null)
    setScanState({ stage: 'idle' })
    onChange(savedBytes === null ? { kind: 'none' } : { kind: 'remove' })
  }
  const pick = (c: AmountCandidate) => {
    if (scanState.stage !== 'several') return
    onSuggest({ title: scanState.title, amountMinor: c.amountMinor })
    setScanState({ stage: 'done' })
  }
  const scanAgain = (label: string) =>
    original ? (
      <Button variant="link" onClick={() => void runScan(original)}>
        {label}
      </Button>
    ) : null

  let body
  let picker = null
  if (shrinking) {
    body = <p className="font-semibold">Shrinking the photo…</p>
  } else if (value.kind === 'new') {
    const reading = scanState.stage === 'reading' || scanState.stage === 'downloading'
    let info
    switch (scanState.stage) {
      case 'downloading': {
        const percent = Math.floor((scanState.loaded / Math.max(1, scanState.total)) * 100)
        info = (
          <>
            <p className="font-semibold">Downloading the reader (about 4 MB, once)</p>
            <div
              role="progressbar"
              aria-label="Downloading the reader"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              className="mt-2 h-1.5 w-full max-w-[220px] overflow-hidden rounded-[2px] bg-wash"
            >
              <div className="h-full bg-biro" style={{ width: `${percent}%` }} />
            </div>
            <p className={`${HINT} mt-1`}>
              {percent}% · {formatBytes(scanState.loaded)} of {formatBytes(scanState.total)}. After
              this, scans start straight away. The photo stays on your device.
            </p>
          </>
        )
        break
      }
      case 'reading':
        info = (
          <>
            <p className="font-semibold">Reading the receipt…</p>
            <p className={`${HINT} mt-0.5`}>
              This happens on your device. The photo is not uploaded for scanning.
            </p>
          </>
        )
        break
      case 'several':
        info = (
          <>
            <p className="font-semibold">Found more than one amount.</p>
            <p className={`${HINT} mt-0.5`}>Which one is the total?</p>
          </>
        )
        picker = (
          <ul className="mt-2.5 list-none p-0" aria-label="Amounts found on the receipt">
            {scanState.candidates.map((c) => (
              <li key={`${c.label}-${c.amountMinor}`}>
                <button
                  type="button"
                  onClick={() => {
                    pick(c)
                  }}
                  className="flex w-full items-baseline justify-between gap-3 border-b border-rule px-2 py-2 text-left hover:bg-wash"
                >
                  <span>
                    {c.label}
                    {c.likely ? <small className="text-muted"> (most likely)</small> : null}
                  </span>
                  <span className="font-mono text-[.92em]">
                    {formatMinor(c.amountMinor, currency)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )
        break
      case 'none':
        info = (
          <>
            <p className="font-semibold text-red">Couldn&apos;t read this photo.</p>
            <p className={`${HINT} mt-0.5`}>
              Type the amount yourself, or{' '}
              <Button variant="link" onClick={choose}>
                choose another photo
              </Button>
              .
            </p>
          </>
        )
        break
      case 'failed':
        info = (
          <>
            <p className="font-semibold text-red">Couldn&apos;t download the reader.</p>
            <p className={`${HINT} mt-0.5`}>
              Check your connection, then {scanAgain('scan again')}. You can always type the amount
              yourself.
            </p>
          </>
        )
        break
      default:
        info = (
          <>
            <p className="font-semibold">Photo added</p>
            <p className={`${HINT} mt-0.5`}>
              {value.after < value.before
                ? `Shrunk from ${formatBytes(value.before)} to ${formatBytes(value.after)}.`
                : `${formatBytes(value.after)}, already small.`}{' '}
              Saved inside the expense.
            </p>
            {scanState.stage === 'done' ? (
              <p className={`${HINT} mt-2`}>
                Filled in from the receipt. Change anything that looks wrong.{' '}
                {scanAgain('Scan again')}
              </p>
            ) : original ? (
              <p className="mt-2">{scanAgain('Scan for the amount')}</p>
            ) : null}
          </>
        )
    }
    body = (
      <div className="flex items-start gap-4">
        <div
          className={`relative h-[104px] w-[84px] flex-none overflow-hidden rounded-tick border-[1.5px] border-solid border-ink bg-wash ${reading ? 'scan-sweep' : ''}`}
        >
          {preview ? (
            <img src={preview} alt="Receipt preview" className="block size-full object-cover" />
          ) : null}
        </div>
        <div className="min-w-0">
          {info}
          <p className="mt-2">
            <Button variant="link" onClick={remove}>
              Remove photo
            </Button>
          </p>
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
          <Button variant="link" onClick={remove}>
            Remove photo
          </Button>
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
            : readAmount
              ? 'Add the receipt and SplitIt will suggest the amount. You always check it first.'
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
        <label className="mt-3 flex cursor-pointer items-center gap-2.5 text-[.92rem] font-medium">
          <input
            type="checkbox"
            checked={readAmount}
            onChange={(e) => {
              setReadAmount(e.target.checked)
            }}
            className="size-[18px] accent-biro"
          />
          Read the amount from the photo
        </label>
      </>
    )
  }

  return (
    <section
      aria-label="Receipt photo"
      className="mt-[22px] rounded-[3px] border-[1.5px] border-dashed border-muted px-4 py-3.5 text-[.92rem]"
    >
      {body}
      {picker}
      {error ? (
        <p role="alert" className="mt-2 text-[.9rem] text-red">
          {error}
        </p>
      ) : null}
      <p role="status" aria-live="polite" className="sr-only">
        {announcement(scanState, shrinking)}
      </p>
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
