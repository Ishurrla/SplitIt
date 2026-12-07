// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiCallError } from '../lib/apiClient'
import { getPendingReceipt, setPendingReceipt } from './pendingReceipts'
import { ReceiptRetry } from './ReceiptRetry'

// The ledger row's "Try again" after an expense saved but its photo didn't upload.

const toast = vi.fn()
vi.mock('../lib/firebase', () => ({ auth: { currentUser: null }, db: {} }))
vi.mock('../ui/toastContext', () => ({ useToast: () => toast }))
vi.mock('../groups/queries', () => ({ refreshGroup: vi.fn(() => Promise.resolve()) }))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }))

afterEach(() => {
  cleanup()
  toast.mockReset()
})

const photo = () => new Blob([Uint8Array.from([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' })

async function clickTryAgain() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Try uploading the receipt photo/ }))
    await new Promise((r) => setTimeout(r, 0))
  })
}

describe('<ReceiptRetry>', () => {
  it('says the photo did not upload, and uploads the kept photo on "Try again"', async () => {
    setPendingReceipt('g1', 'e1', { blob: photo(), bytes: 4 })
    const upload = vi.fn(() => Promise.resolve({ bytes: 4, replaced: false }))
    render(<ReceiptRetry groupId="g1" expenseId="e1" title="Fuel" upload={upload} />)
    expect(screen.getByText(/Photo didn.t upload/)).toBeTruthy()
    await clickTryAgain()
    expect(upload).toHaveBeenCalledWith({ groupId: 'g1', expenseId: 'e1', dataBase64: '/9j/2Q==' })
    expect(getPendingReceipt('g1', 'e1')).toBeUndefined()
    expect(toast).toHaveBeenCalledWith('Receipt saved with Fuel (1 KB).')
  })

  it('keeps the photo for another try when the upload fails again', async () => {
    setPendingReceipt('g1', 'e2', { blob: photo(), bytes: 4 })
    const upload = vi.fn(() =>
      Promise.reject(new ApiCallError('unavailable', "Couldn't reach the server.")),
    )
    render(<ReceiptRetry groupId="g1" expenseId="e2" title="Fuel" upload={upload} />)
    await clickTryAgain()
    expect(getPendingReceipt('g1', 'e2')).toBeDefined()
    expect(toast).toHaveBeenCalledWith(
      "The photo still didn't upload. Couldn't reach the server. Check your connection and try again.",
    )
    expect(screen.getByRole('button', { name: /Try uploading/ }).textContent).toBe('Try again')
  })
})
