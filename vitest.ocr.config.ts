import { defineConfig } from 'vitest/config'

// Real OCR on the fixture receipts (tests/ocr). A slow measurement, kept out of `pnpm test`.
// Run with `pnpm ocr:fixtures`; it writes docs/ocr-fixtures.md.
export default defineConfig({
  test: {
    include: ['tests/ocr/**/*.test.ts'],
    testTimeout: 300_000,
    hookTimeout: 120_000,
  },
})
