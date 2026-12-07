import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { defineConfig, loadEnv, type Plugin } from 'vite'

// The signed-in screens load on first visit (src/app/router.tsx). The libraries every page needs
// go into their own files, so a change to the app's code doesn't make browsers download them again.
// Photo uploads only (src/lib/uploads.ts loads it on demand), so the live site, which has no
// uploads, never downloads it. A group also takes the dependencies of what it matches, so this one
// has the lowest priority: the shared Firebase code is claimed by the firebase group first.
const storageSdk = /node_modules[\\/](@firebase[\\/]storage|firebase[\\/]storage)[\\/]/
// "idb@", not "idb": tesseract.js depends on idb-keyval, which must stay out of the eager file.
const firebaseSdk = /node_modules[\\/].pnpm[\\/](@firebase|firebase|idb@|tslib)/

const vendor = [
  // A Firestore dependency; on its own so neither file passes Vite's 500 kB warning.
  { name: 're2js', test: /node_modules[\\/]re2js[\\/]/, priority: 10 },
  { name: 'firestore', test: /node_modules[\\/].pnpm[\\/]@firebase\+firestore/, priority: 2 },
  {
    name: 'firebase',
    test: (id: string) => firebaseSdk.test(id) && !storageSdk.test(id),
    priority: 1,
  },
  { name: 'storage', test: storageSdk },
  { name: 'react', test: /node_modules[\\/].pnpm[\\/](react|react-dom|scheduler|react-router)@/ },
  { name: 'query', test: /node_modules[\\/].pnpm[\\/]@tanstack/ },
]

/**
 * pnpm dev only: serves /api/<name> from server/ on the same origin as the app, as Vercel does
 * with api/[name].ts. Both end in the same handleApi (server/http/handle.ts).
 *
 * The Admin SDK reads its settings from process.env. With VITE_USE_EMULATORS=true they point at
 * the local emulators (and Storage only when VITE_STORAGE_UPLOADS=true, matching the client).
 * Otherwise FIREBASE_SERVICE_ACCOUNT from .env.local is used, which is never sent to the browser
 * because it has no VITE_ prefix.
 */
function devApi(env: Record<string, string>): Plugin {
  return {
    name: 'splitit-dev-api',
    apply: 'serve',
    configureServer(server) {
      if (env.VITE_USE_EMULATORS === 'true') {
        process.env.GCLOUD_PROJECT = env.VITE_FIREBASE_PROJECT_ID
        process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099'
        process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'
        if (env.VITE_STORAGE_UPLOADS === 'true') {
          process.env.FIREBASE_STORAGE_EMULATOR_HOST = '127.0.0.1:9199'
        }
      } else if (env.FIREBASE_SERVICE_ACCOUNT) {
        process.env.FIREBASE_SERVICE_ACCOUNT = env.FIREBASE_SERVICE_ACCOUNT
      }
      server.middlewares.use('/api', (req, res) => {
        // Loaded on each request, so edits to server/ apply without restarting pnpm dev.
        server
          .ssrLoadModule('/server/http/node.ts')
          .then((mod) =>
            (mod as typeof import('./server/http/node.ts')).serveApi(req, res, req.url ?? ''),
          )
          .catch((error: unknown) => {
            server.config.logger.error(`[api] ${String(error)}`)
            if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: { code: 'internal', message: 'Internal error' } }))
          })
      })
    },
  }
}

/**
 * Scan to fill (decision log 38) reads receipts in the browser with tesseract.js. Its worker, its
 * WebAssembly engine and the English data are served from this app, never a CDN: in dev from
 * node_modules, and copied into the build. The folder is named after the tesseract.js version, so
 * the files can be cached for a year (vercel.json) and a new version gets new URLs.
 *
 * Two engine builds are offered (with and without SIMD); each browser downloads one. The
 * manifest lists every file with its size, so the first scan can show download progress.
 */
function ocrFiles() {
  const root = process.cwd()
  const tesseractPkg = realpathSync(join(root, 'node_modules/tesseract.js/package.json'))
  const version = (JSON.parse(readFileSync(tesseractPkg, 'utf8')) as { version: string }).version
  const core = dirname(createRequire(tesseractPkg).resolve('tesseract.js-core/package.json'))
  const files: Record<string, string> = {
    'worker.min.js': join(dirname(tesseractPkg), 'dist/worker.min.js'),
    'tesseract-core-simd-lstm.js': join(core, 'tesseract-core-simd-lstm.js'),
    'tesseract-core-simd-lstm.wasm': join(core, 'tesseract-core-simd-lstm.wasm'),
    'tesseract-core-lstm.js': join(core, 'tesseract-core-lstm.js'),
    'tesseract-core-lstm.wasm': join(core, 'tesseract-core-lstm.wasm'),
    // best_int: the accurate English model, 2.95 MB instead of 10.9 MB for the full one.
    'eng.traineddata.gz': join(
      root,
      'node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
    ),
  }
  const bytes = Object.fromEntries(
    Object.entries(files).map(([name, path]) => [name, statSync(path).size]),
  )
  return {
    base: `/ocr/${version}/`,
    files,
    manifest: JSON.stringify({ version, bytes }),
  }
}

const CONTENT_TYPES: Record<string, string> = {
  js: 'text/javascript',
  wasm: 'application/wasm',
  gz: 'application/gzip',
  json: 'application/json',
}

function ocrAssets(): Plugin {
  const ocr = ocrFiles()
  return {
    name: 'splitit-ocr-assets',
    config: () => ({ define: { __OCR_BASE__: JSON.stringify(ocr.base) } }),
    configureServer(server) {
      server.middlewares.use(ocr.base, (req, res, next) => {
        const name = (req.url ?? '').replace(/^\//, '').split('?')[0] ?? ''
        const path = Object.hasOwn(ocr.files, name) ? ocr.files[name] : undefined
        const body = name === 'manifest.json' ? ocr.manifest : path ? readFileSync(path) : null
        if (body === null) {
          next()
          return
        }
        res.writeHead(200, {
          'Content-Type': CONTENT_TYPES[name.split('.').pop() ?? ''] ?? 'application/octet-stream',
          'Content-Length': String(Buffer.byteLength(body)),
          'Cache-Control': 'no-cache',
        })
        res.end(body)
      })
    },
    generateBundle() {
      const folder = ocr.base.slice(1)
      for (const [name, path] of Object.entries(ocr.files)) {
        this.emitFile({ type: 'asset', fileName: `${folder}${name}`, source: readFileSync(path) })
      }
      this.emitFile({ type: 'asset', fileName: `${folder}manifest.json`, source: ocr.manifest })
    },
  }
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss(), ocrAssets(), devApi(loadEnv(mode, process.cwd(), ''))],
  build: {
    rolldownOptions: {
      output: { codeSplitting: { groups: vendor } },
    },
  },
}))
