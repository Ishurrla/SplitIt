import { FieldValue, getFirestore, type Transaction } from 'firebase-admin/firestore'
import { ApiError } from '../lib/errors.js'
import { addActivity, groupRef, readMembership } from '../lib/groups.js'
import { looksLikeJpeg, stripJpegMetadata } from '../lib/jpeg.js'
import { defineHandler, parseInput, requireAuth } from '../lib/request.js'
import {
  RECEIPT_MAX_BYTES,
  RECEIPTS_PER_GROUP,
  RECEIPTS_PER_PROJECT,
  deleteReceiptInput,
  saveReceiptInput,
  type SaveReceiptResult,
} from '../shared/schemas.js'
import { assertCanChange, expenseRef, receiptRef, usageRef, type ExpenseDoc } from './expenses.js'

// Receipt photos, stored in Firestore because Cloud Storage needs the paid Blaze plan
// (decision log 36). Each one is its own document, groups/{gid}/receipts/{eid}, so the ledger's
// live listener on expenses never downloads a photo; the expense only carries hasReceipt and
// receiptBytes. Members read receipts directly (firestore.rules); only these calls write them.

/** groups/{gid}/receipts/{eid} as stored. */
interface ReceiptDoc {
  data: Buffer
  mime: 'image/jpeg'
  bytes: number
  createdBy: string
  createdAt: FieldValue
}

/** A request body of about 350 KB (the base64 of a 260 KB photo) needs more than the 32 KB default. */
const RECEIPT_BODY_BYTES = 400 * 1024

/** The checks both calls share, all reads: member, expense exists, creator, not frozen. */
async function readExpenseForReceipt(tx: Transaction, gid: string, eid: string, uid: string) {
  const { group } = await readMembership(tx, gid, uid)
  const snap = await tx.get(expenseRef(gid, eid))
  if (!snap.exists) {
    throw new ApiError('not-found', 'That expense has been deleted. The photo was not saved.')
  }
  const expense = snap.data() as ExpenseDoc
  await assertCanChange(tx, gid, group, expense, uid)
  return { group, expense }
}

/** The photo as bytes to store: a real JPEG, small enough, without its metadata. */
function receiptBytes(dataBase64: string): Buffer {
  const decoded = Buffer.from(dataBase64, 'base64')
  if (decoded.length > RECEIPT_MAX_BYTES) {
    throw new ApiError(
      'invalid-argument',
      'That photo is too large to keep. Make it smaller, then try again.',
    )
  }
  if (!looksLikeJpeg(decoded)) {
    throw new ApiError('invalid-argument', 'Receipts must be JPEG photos.')
  }
  const stripped = stripJpegMetadata(decoded)
  if (!stripped) throw new ApiError('invalid-argument', 'That photo is damaged. Try another.')
  return Buffer.from(stripped)
}

/**
 * Attaches a receipt photo to an expense you added, or replaces its photo. In one transaction:
 * the same checks as editing the expense, the group and project caps, the receipt document, the
 * expense's hasReceipt and receiptBytes, the counts, and an activity entry.
 */
export const saveReceipt = defineHandler<SaveReceiptResult>(
  async (request) => {
    const uid = requireAuth(request)
    const { groupId, expenseId, dataBase64 } = parseInput(saveReceiptInput, request.data)
    const data = receiptBytes(dataBase64)

    return getFirestore().runTransaction(async (tx) => {
      const { group, expense } = await readExpenseForReceipt(tx, groupId, expenseId, uid)
      const [existing, usage] = await Promise.all([
        tx.get(receiptRef(groupId, expenseId)),
        tx.get(usageRef()),
      ])
      const replaced = existing.exists
      if (!replaced) {
        if ((group.receiptCount ?? 0) >= RECEIPTS_PER_GROUP) {
          throw new ApiError(
            'resource-exhausted',
            `This group already has ${RECEIPTS_PER_GROUP} receipts, the most it can keep. Remove an old one first.`,
          )
        }
        const projectReceipts = (usage.data() as { receipts?: number } | undefined)?.receipts ?? 0
        if (projectReceipts >= RECEIPTS_PER_PROJECT) {
          throw new ApiError(
            'resource-exhausted',
            'SplitIt has run out of room for receipt photos. The expense is saved without one.',
          )
        }
      }

      const doc: ReceiptDoc = {
        data,
        mime: 'image/jpeg',
        bytes: data.length,
        createdBy: uid,
        createdAt: FieldValue.serverTimestamp(),
      }
      tx.set(receiptRef(groupId, expenseId), doc)
      tx.update(expenseRef(groupId, expenseId), { hasReceipt: true, receiptBytes: data.length })
      if (!replaced) {
        tx.update(groupRef(groupId), { receiptCount: FieldValue.increment(1) })
        tx.set(usageRef(), { receipts: FieldValue.increment(1) }, { merge: true })
      }
      addActivity(tx, groupId, uid, 'receipt.added', { title: expense.title, expenseId })
      return { bytes: data.length, replaced }
    })
  },
  { maxBodyBytes: RECEIPT_BODY_BYTES },
)

/** Removes the receipt photo from an expense you added. */
export const deleteReceipt = defineHandler<{ ok: true }>(async (request) => {
  const uid = requireAuth(request)
  const { groupId, expenseId } = parseInput(deleteReceiptInput, request.data)

  await getFirestore().runTransaction(async (tx) => {
    const { expense } = await readExpenseForReceipt(tx, groupId, expenseId, uid)
    const existing = await tx.get(receiptRef(groupId, expenseId))
    if (!existing.exists) {
      throw new ApiError('not-found', 'This expense has no receipt photo.')
    }
    tx.delete(receiptRef(groupId, expenseId))
    tx.update(expenseRef(groupId, expenseId), { hasReceipt: false, receiptBytes: 0 })
    tx.update(groupRef(groupId), { receiptCount: FieldValue.increment(-1) })
    tx.set(usageRef(), { receipts: FieldValue.increment(-1) }, { merge: true })
    addActivity(tx, groupId, uid, 'receipt.removed', { title: expense.title, expenseId })
  })
  return { ok: true }
})
