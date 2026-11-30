import { spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'

// Vercel's Node runtime refuses require() of an ES module (ERR_REQUIRE_ESM), which plain Node 24
// allows. firebase-admin is CommonJS, so one ES-module-only package anywhere in what it requires
// crashes every /api call on Vercel while every local test passes (decision log 35: jwks-rsa 4
// requiring jose 6). This loads what the API uses with require() of ES modules turned off.
it('firebase-admin loads without require() of ES modules, as on Vercel', () => {
  const modules = [
    'firebase-admin/app',
    'firebase-admin/auth',
    'firebase-admin/firestore',
    'firebase-admin/storage',
  ]
  const result = spawnSync(
    process.execPath,
    [
      '--no-experimental-require-module',
      '-e',
      `for (const m of ${JSON.stringify(modules)}) require(m); console.log('loaded')`,
    ],
    { encoding: 'utf8', cwd: process.cwd() },
  )
  expect(result.stderr).not.toMatch(/ERR_REQUIRE_ESM|ERR_REQUIRE_ASYNC_MODULE/)
  expect(result.stdout.trim()).toBe('loaded')
  expect(result.status).toBe(0)
})
