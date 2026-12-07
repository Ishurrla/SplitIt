import type { Worker } from 'tesseract.js'

// Reads the text on a receipt photo, entirely in the browser (decision log 38). The photo is never
// sent anywhere for scanning. tesseract.js and its files (about 4 MB over the network) are loaded only when someone
// scans, from this app's own /ocr/<version>/ folder (vite.config.ts), never from a CDN.
//
// The first time, the files are downloaded here first, so the form can show progress; tesseract.js
// then finds them in the browser cache. A flag in localStorage remembers that this was done.

export type ScanProgress =
  { stage: 'downloading'; loaded: number; total: number } | { stage: 'reading' }

/** The reader's files couldn't be downloaded (offline, say). */
export class ReaderDownloadError extends Error {}

const BASE = () => __OCR_BASE__
const READY_KEY = () => `splitit-ocr-ready:${BASE()}`
/** The photo is drawn at most this big on its long side before reading: small print stays legible. */
const READ_MAX_SIDE = 2000
/** The worker is closed after this long without a scan, to give its memory back. */
const IDLE_MS = 2 * 60_000

/** True when the browser runs WebAssembly SIMD (the same probe as tesseract.js's own check). */
function hasSimd(): boolean {
  try {
    return WebAssembly.validate(
      Uint8Array.from([
        0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0,
        253, 15, 253, 98, 11,
      ]),
    )
  } catch {
    return false
  }
}

const coreName = () => (hasSimd() ? 'tesseract-core-simd-lstm' : 'tesseract-core-lstm')

/** The files this browser needs: the worker, one engine build and the English data. */
function filesToFetch(): string[] {
  const core = coreName()
  return ['worker.min.js', `${core}.js`, `${core}.wasm`, 'eng.traineddata.gz']
}

function readyBefore(): boolean {
  try {
    return localStorage.getItem(READY_KEY()) === '1'
  } catch {
    return false
  }
}

/** Downloads the reader's files once, reporting bytes as they arrive. */
async function download(onProgress: (p: ScanProgress) => void): Promise<void> {
  if (readyBefore()) return
  try {
    const manifest = (await (await fetch(`${BASE()}manifest.json`)).json()) as {
      bytes: Record<string, number>
    }
    const names = filesToFetch()
    const total = names.reduce((sum, name) => sum + (manifest.bytes[name] ?? 0), 0)
    let loaded = 0
    onProgress({ stage: 'downloading', loaded, total })
    for (const name of names) {
      const response = await fetch(`${BASE()}${name}`)
      if (!response.ok || !response.body) throw new Error(`${name}: ${response.status}`)
      const reader = response.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        loaded += value.byteLength
        onProgress({ stage: 'downloading', loaded: Math.min(loaded, total), total })
      }
    }
    localStorage.setItem(READY_KEY(), '1')
  } catch (e) {
    throw new ReaderDownloadError(e instanceof Error ? e.message : "Couldn't download the reader.")
  }
}

let worker: Promise<Worker> | null = null
let idleTimer: ReturnType<typeof setTimeout> | undefined

function getWorker(): Promise<Worker> {
  worker ??= import('tesseract.js').then(({ createWorker, OEM }) =>
    createWorker('eng', OEM.LSTM_ONLY, {
      workerPath: `${BASE()}worker.min.js`,
      corePath: `${BASE()}${coreName()}.js`,
      langPath: BASE().replace(/\/$/, ''),
      gzip: true,
      // Load the worker from its own URL on this site (no blob: URL), and leave caching to the
      // browser: the files are cached for a year under a versioned path.
      workerBlobURL: false,
      cacheMethod: 'none',
    }),
  )
  return worker
}

function closeWhenIdle() {
  clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    const current = worker
    worker = null
    void current?.then((w) => w.terminate())
  }, IDLE_MS)
}

/** The photo, right way up and at most READ_MAX_SIDE px, as a PNG for the reader. */
async function preparePhoto(photo: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(photo, { imageOrientation: 'from-image' })
  const scale = Math.min(1, READ_MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This browser cannot read photos.')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b)
      else reject(new Error('This browser cannot read photos.'))
    }, 'image/png')
  })
}

/** The text on a receipt photo. Downloads the reader first if this browser hasn't yet. */
export async function readPhotoText(
  photo: Blob,
  onProgress: (p: ScanProgress) => void,
): Promise<string> {
  await download(onProgress)
  onProgress({ stage: 'reading' })
  const [w, image] = await Promise.all([getWorker(), preparePhoto(photo)])
  try {
    const { data } = await w.recognize(image)
    return data.text
  } finally {
    closeWhenIdle()
  }
}
