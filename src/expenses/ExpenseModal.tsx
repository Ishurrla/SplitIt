import { useQueryClient } from '@tanstack/react-query'
import { collection, doc } from 'firebase/firestore'
import { useState } from 'react'
import { refreshGroup } from '../groups/queries'
import type { Group, Member } from '../groups/types'
import { callableErrorMessage, deleteReceipt, saveExpense, saveReceipt } from '../lib/callables'
import { db } from '../lib/firebase'
import { formatBytes } from '../lib/images'
import { formatMinor } from '../lib/money'
import { blobToBase64 } from '../lib/receipts'
import { Modal } from '../ui/Modal'
import { useToast } from '../ui/toastContext'
import { ExpenseForm, type ExpenseFormValues } from './ExpenseForm'
import { clearPendingReceipt, setPendingReceipt } from './pendingReceipts'
import type { Expense } from './types'

interface ExpenseModalProps {
  group: Group
  members: readonly Member[]
  me: string
  /** The expense being edited; omit to add a new one. */
  expense?: Expense
  onClose: () => void
}

/**
 * Add or edit an expense. The expense is saved first, then its receipt photo (decision log 36):
 * if the photo fails, the expense stays saved, the photo waits in memory, and the ledger row offers
 * "Try again". Nothing about the photo can lose the expense.
 */
export function ExpenseModal({ group, members, me, expense, onClose }: ExpenseModalProps) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)

  async function onSubmit(values: ExpenseFormValues) {
    setBusy(true)
    setServerError(null)
    const expenseId = expense?.id ?? doc(collection(db, 'groups', group.id, 'expenses')).id
    try {
      await saveExpense({
        groupId: group.id,
        expenseId,
        title: values.title,
        amountMinor: values.amountMinor,
        paidBy: values.paidBy,
        splits: values.splits,
      })
    } catch (e) {
      setServerError(callableErrorMessage(e))
      setBusy(false)
      return
    }

    // The expense is saved. From here on the dialog closes whatever happens to the photo.
    let photoNote = ''
    const receipt = values.receipt
    if (receipt.kind === 'new') {
      try {
        const { bytes } = await saveReceipt({
          groupId: group.id,
          expenseId,
          dataBase64: await blobToBase64(receipt.blob),
        })
        clearPendingReceipt(group.id, expenseId)
        photoNote = ` Receipt saved with it (${formatBytes(bytes)}).`
      } catch (e) {
        setPendingReceipt(group.id, expenseId, { blob: receipt.blob, bytes: receipt.after })
        photoNote = ` But the photo didn't upload: ${callableErrorMessage(e)} Use "Try again" on the expense.`
      }
    } else if (receipt.kind === 'remove' && expense?.hasReceipt) {
      try {
        await deleteReceipt({ groupId: group.id, expenseId })
        photoNote = ' Receipt removed.'
      } catch (e) {
        photoNote = ` But the photo wasn't removed: ${callableErrorMessage(e)} Edit it to try again.`
      }
    }

    await refreshGroup(queryClient, group.id)
    onClose()
    toast(
      (expense
        ? `Updated ${values.title}.`
        : `Added ${values.title}, ${formatMinor(values.amountMinor, group.currency)}.`) + photoNote,
    )
  }

  const formMembers = members.map((m) => ({
    uid: m.uid,
    displayName: m.displayName,
    photoPath: m.photoPath,
    photoURL: m.photoURL,
  }))

  return (
    <Modal
      title={expense ? 'Edit expense' : 'Add an expense'}
      description={
        expense
          ? 'Balances update for everyone as soon as you save.'
          : `Everyone in ${group.name} sees it right away.`
      }
      onClose={onClose}
    >
      <ExpenseForm
        currency={group.currency}
        members={formMembers}
        me={me}
        initial={
          expense
            ? {
                title: expense.title,
                amountMinor: expense.amountMinor,
                paidBy: expense.paidBy,
                splits: expense.splits,
                receiptBytes: expense.hasReceipt ? (expense.receiptBytes ?? 0) : null,
              }
            : undefined
        }
        submitLabel={expense ? 'Save changes' : 'Add expense'}
        busy={busy}
        serverError={serverError}
        onSubmit={(v) => void onSubmit(v)}
        onCancel={onClose}
      />
    </Modal>
  )
}
