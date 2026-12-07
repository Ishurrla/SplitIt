import { FieldValue, getFirestore, type Transaction } from 'firebase-admin/firestore'
import { logger } from '../lib/log.js'
import { rebalance, peopleIn, total, type ExpenseMoney } from '../lib/balances.js'
import { ApiError } from '../lib/errors.js'
import { defineHandler, parseInput, requireAuth } from '../lib/request.js'
import {
  addActivity,
  groupRef,
  memberRef,
  readMembership,
  type GroupDoc,
  type MemberDoc,
} from '../lib/groups.js'
import { deleteExpenseInput, saveExpenseInput, type SaveExpenseResult } from '../shared/schemas.js'

/** groups/{gid}/expenses/{eid} as stored. */
export interface ExpenseDoc extends ExpenseMoney {
  title: string
  createdBy: string
  /** Keys of splits, so expenses can be queried by person. */
  splitUserIds: string[]
  /**
   * Whether groups/{gid}/receipts/{eid} exists, and its size. Only these small fields live on the
   * expense, so the ledger's live listener never downloads photos (decision log 36). Kept by
   * saveReceipt and deleteReceipt; missing on older expenses, which means no receipt.
   */
  hasReceipt?: boolean
  receiptBytes?: number
  createdAt: FieldValue
  updatedAt: FieldValue
}

export const expenseRef = (gid: string, eid: string) =>
  groupRef(gid).collection('expenses').doc(eid)
export const receiptRef = (gid: string, eid: string) =>
  groupRef(gid).collection('receipts').doc(eid)
/** Project-wide counters; no client can read or write them (the rules' catch-all). */
export const usageRef = () => getFirestore().doc('meta/usage')

/** A name for someone in this group or who used to be. */
async function nameOf(tx: Transaction, gid: string, group: GroupDoc, uid: string): Promise<string> {
  const past = group.pastMembers[uid]
  if (past) return past.displayName
  const snap = await tx.get(memberRef(gid, uid))
  return (snap.data() as MemberDoc | undefined)?.displayName ?? 'someone'
}

/**
 * The checks shared by editing and deleting: only the person who added an expense may change it,
 * and not once someone in it has left (their balance is gone, so it could never be settled).
 * All reads; call before any write in the transaction.
 */
export async function assertCanChange(
  tx: Transaction,
  gid: string,
  group: GroupDoc,
  old: ExpenseDoc,
  uid: string,
) {
  if (old.createdBy !== uid) {
    const name = await nameOf(tx, gid, group, old.createdBy)
    throw new ApiError('permission-denied', `Only ${name} can edit or delete this.`)
  }
  const gone = peopleIn(old).find((p) => !group.memberIds.includes(p))
  if (gone) {
    const name = await nameOf(tx, gid, group, gone)
    throw new ApiError(
      'failed-precondition',
      `${name} has left the group, so this expense can no longer be changed.`,
    )
  }
}

/** A balance change must never create or destroy money. */
function assertBalanced(balances: Record<string, number>) {
  if (total(balances) !== 0) {
    logger.error('Balances would not sum to zero', { balances })
    throw new ApiError(
      'internal',
      'Something went wrong working out the balances. Nothing was saved.',
    )
  }
}

/**
 * Adds an expense, or edits one you added. In one transaction: checks you are a member, that the
 * payer and everyone in the split are members, that the splits add up to the amount (the schema),
 * writes the expense, moves the group's balances by exactly the difference, and logs it.
 */
export const saveExpense = defineHandler<SaveExpenseResult>(async (request) => {
  const uid = requireAuth(request)
  const input = parseInput(saveExpenseInput, request.data)
  const { groupId, expenseId } = input

  const after: ExpenseMoney = {
    amountMinor: input.amountMinor,
    paidBy: input.paidBy,
    splits: input.splits,
  }

  const result = await getFirestore().runTransaction(async (tx) => {
    const { group } = await readMembership(tx, groupId, uid)
    const ref = expenseRef(groupId, expenseId)
    const snap = await tx.get(ref)
    const old = snap.exists ? (snap.data() as ExpenseDoc) : null
    if (old) await assertCanChange(tx, groupId, group, old, uid)

    if (!group.memberIds.includes(input.paidBy)) {
      throw new ApiError(
        'invalid-argument',
        "The person who paid isn't in this group. Choose someone else.",
      )
    }
    if (Object.keys(input.splits).some((p) => !group.memberIds.includes(p))) {
      throw new ApiError(
        'invalid-argument',
        "Someone in the split isn't in this group. Untick them and try again.",
      )
    }

    const balances = rebalance(group.balances, old, after)
    assertBalanced(balances)

    const fields = {
      title: input.title,
      amountMinor: input.amountMinor,
      paidBy: input.paidBy,
      splits: input.splits,
      splitUserIds: Object.keys(input.splits),
      updatedAt: FieldValue.serverTimestamp(),
    }
    const activity = { title: input.title, amountMinor: input.amountMinor, expenseId }
    if (old) {
      tx.update(ref, fields)
      tx.update(groupRef(groupId), { balances })
      addActivity(tx, groupId, uid, 'expense.edited', activity)
    } else {
      const doc: ExpenseDoc = {
        ...fields,
        // An edit leaves these alone: the receipt has its own calls (receipts.ts).
        hasReceipt: false,
        receiptBytes: 0,
        createdBy: uid,
        createdAt: FieldValue.serverTimestamp(),
      }
      tx.create(ref, doc)
      tx.update(groupRef(groupId), { balances, expenseCount: FieldValue.increment(1) })
      addActivity(tx, groupId, uid, 'expense.added', activity)
    }
    return { created: !old }
  })

  return { expenseId, created: result.created }
})

/**
 * Deletes an expense you added, taking exactly its effect back out of the balances. Its receipt,
 * if it has one, goes in the same transaction, so no receipt is ever left without its expense.
 */
export const deleteExpense = defineHandler<{ ok: true }>(async (request) => {
  const uid = requireAuth(request)
  const { groupId, expenseId } = parseInput(deleteExpenseInput, request.data)

  await getFirestore().runTransaction(async (tx) => {
    const { group } = await readMembership(tx, groupId, uid)
    const ref = expenseRef(groupId, expenseId)
    const snap = await tx.get(ref)
    if (!snap.exists) throw new ApiError('not-found', 'That expense has already been deleted.')
    const old = snap.data() as ExpenseDoc
    await assertCanChange(tx, groupId, group, old, uid)

    const balances = rebalance(group.balances, old, null)
    assertBalanced(balances)
    tx.delete(ref)
    if (old.hasReceipt) {
      tx.delete(receiptRef(groupId, expenseId))
      tx.update(groupRef(groupId), {
        balances,
        expenseCount: FieldValue.increment(-1),
        receiptCount: FieldValue.increment(-1),
      })
      tx.set(usageRef(), { receipts: FieldValue.increment(-1) }, { merge: true })
    } else {
      tx.update(groupRef(groupId), { balances, expenseCount: FieldValue.increment(-1) })
    }
    addActivity(tx, groupId, uid, 'expense.deleted', {
      title: old.title,
      amountMinor: old.amountMinor,
      expenseId,
    })
  })
  return { ok: true }
})
