import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { handleApi } from './handle.js'

// Runs the API on plain Node: inside the Vite dev server (pnpm dev), and on its own for the API
// tests. It only turns Node's request into a Web Request and back; everything else happens in
// handleApi, the same function api/[name].ts calls on Vercel.

/** Bodies bigger than this aren't read at all; every handler's own limit is far smaller. */
const MAX_READ_BYTES = 8 * 1024 * 1024

/**
 * The whole request body, read before handleApi runs, as Vercel does before calling a function.
 * Reading it all means the answer never goes out while the client is still uploading, which
 * makes Node close the connection and the browser report a network error instead of a 413.
 * handleApi then applies the handler's own limit (32 KB, or 400 KB for saveReceipt) to it.
 * Null when the body is over MAX_READ_BYTES.
 */
async function readWholeBody(req: IncomingMessage): Promise<Buffer | null> {
  const parts: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_READ_BYTES) return null
    parts.push(chunk)
  }
  return Buffer.concat(parts)
}

/** Handles one request. `path` is the part after /api/, for example "createGroup". */
export async function serveApi(req: IncomingMessage, res: ServerResponse, path: string) {
  const name = decodeURIComponent(path.split('?')[0] ?? '').replace(/^\/+/, '')
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') headers.set(key, value)
    else if (Array.isArray(value)) for (const v of value) headers.append(key, v)
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
  const body = hasBody ? await readWholeBody(req) : null
  if (hasBody && body === null) {
    res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8', Connection: 'close' })
    res.end(
      JSON.stringify({
        error: { code: 'invalid-argument', message: 'That request is too large.' },
      }),
    )
    req.destroy()
    return
  }
  const request = new Request(`http://${req.headers.host ?? 'localhost'}/api/${name}`, {
    method: req.method ?? 'GET',
    headers,
    body: body ? new Uint8Array(body) : null,
  })

  const response = await handleApi(name, request)
  res.writeHead(response.status, Object.fromEntries(response.headers))
  res.end(Buffer.from(await response.arrayBuffer()))
}

/** A server answering /api/<name> and nothing else. Used by the API tests (tests/api). */
export function startApiServer(port: number): Promise<Server> {
  const server = createServer((req, res) => {
    const url = req.url ?? '/'
    if (!url.startsWith('/api/')) {
      res.writeHead(404).end()
      return
    }
    serveApi(req, res, url.slice('/api/'.length)).catch((error: unknown) => {
      console.error(error)
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      resolve(server)
    })
  })
}
