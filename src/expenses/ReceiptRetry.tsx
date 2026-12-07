import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { refreshGroup } from '../groups/queries'
import { callableErrorMessage, saveReceipt } from '../lib/callables'
import { formatBytes } from '../lib/images'
import { blobToBase64 } from '../lib/receipts'
import { Button } from '../ui/Button'
import { useToast } from '../ui/toastContext'
import { clearPendingReceipt, getPendingReceipt } from './pendingReceipts'

/**
 * On a ledger row whose expense saved but whose photo didn't upload: says so and offers
 * "Try again" with the photo kept in memory (pendingReceipts.ts).
 */
export function ReceiptRetry({
  groupId,
  expenseId,
  title,
  upload = saveReceipt,
}: {
  groupId: string
  expenseId: string
  title: string
  /** The saveReceipt call. Replaced in tests. */
  upload?: typeof saveReceipt
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [busy, setBusy] = useState(false)

  async function retry() {
    const pending = getPendingReceipt(groupId, expenseId)
    if (!pending) return
    setBusy(true)
    try {
      const { bytes } = await upload({
        groupId,
        expenseId,
        dataBase64: await blobToBase64(pending.blob),
      })
      clearPendingReceipt(groupId, expenseId)
      await refreshGroup(queryClient, groupId)
      toast(`Receipt saved with ${title} (${formatBytes(bytes)}).`)
    } catch (e) {
      toast(`The photo still didn't upload. ${callableErrorMessage(e)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <span className="ml-2 inline-flex flex-wrap items-baseline gap-x-2 text-[.85rem] font-normal text-red">
      Photo didn&apos;t upload ·
      <Button
        variant="link"
        disabled={busy}
        aria-label={`Try uploading the receipt photo for ${title} again`}
        onClick={() => void retry()}
      >
        {busy ? 'Uploading…' : 'Try again'}
      </Button>
    </span>
  )
}
