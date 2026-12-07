import firebase from 'firebase/compat/app'
import { describe, expect, it } from 'vitest'
import {
  RECEIPT_MAX_BYTES,
  RECEIPTS_PER_GROUP,
  RECEIPTS_PER_PROJECT,
} from '../../server/shared/schemas'
import { admin, client, expectCode, read, useEmulators, type TestClient } from './harness'
import { EXIF_SEGMENT, PNG, base64, jpeg } from './jpeg'
import { balancesOf, newId, pay, save, setupGroup } from './scenario'

// saveReceipt and deleteReceipt: receipt photos stored in Firestore (decision log 36).
useEmulators()

const saveReceipt = (c: TestClient, groupId: string, expenseId: string, photo: Buffer = jpeg()) =>
  c.call('saveReceipt', { groupId, expenseId, dataBase64: base64(photo) }) as Promise<{
    bytes: number
    replaced: boolean
  }>
const deleteReceipt = (c: TestClient, groupId: string, expenseId: string) =>
  c.call('deleteReceipt', { groupId, expenseId })

const receiptDoc = (groupId: string, expenseId: string) =>
  read(`groups/${groupId}/receipts/${expenseId}`)
const expenseDoc = (groupId: string, expenseId: string) =>
  read(`groups/${groupId}/expenses/${expenseId}`)
const groupDoc = (groupId: string) => read(`groups/${groupId}`)
const projectReceipts = async () =>
  ((await read('meta/usage'))?.receipts as number | undefined) ?? 0
const storedBytes = async (groupId: string, expenseId: string) =>
  ((await receiptDoc(groupId, expenseId))?.data as firebase.firestore.Blob).toUint8Array()
const receiptIds = (groupId: string) =>
  admin(async (db) =>
    (await db.collection(`groups/${groupId}/receipts`).get()).docs.map((d) => d.id),
  )
const activityKinds = (groupId: string) =>
  admin(async (db) =>
    (await db.collection(`groups/${groupId}/activity`).get()).docs.map(
      (d) => d.data().kind as string,
    ),
  )

/** Ada, Bayo and Chi; Ada paid ₦100 for herself and Bayo. */
async function adaPaidForTwo() {
  const { groupId, people } = await setupGroup(['Ada', 'Bayo', 'Chi'])
  const [a, b, c] = people as [TestClient, TestClient, TestClient]
  const { expenseId } = await save(a, groupId, {
    title: 'Fuel and tolls',
    amountMinor: 10_000,
    paidBy: a.uid,
    splits: { [a.uid]: 5_000, [b.uid]: 5_000 },
  })
  return { groupId, a, b, c, expenseId }
}

describe('saveReceipt', () => {
  it('stores the photo apart from the expense, and puts only small fields on the expense', async () => {
    const { groupId, a, expenseId } = await adaPaidForTwo()
    const before = await projectReceipts()
    const photo = jpeg(3_000)
    await expect(saveReceipt(a, groupId, expenseId, photo)).resolves.toEqual({
      bytes: 3_000,
      replaced: false,
    })

    const receipt = await receiptDoc(groupId, expenseId)
    expect(receipt).toMatchObject({ mime: 'image/jpeg', bytes: 3_000, createdBy: a.uid })
    expect(Buffer.from(await storedBytes(groupId, expenseId)).equals(photo)).toBe(true)

    const expense = await expenseDoc(groupId, expenseId)
    expect(expense).toMatchObject({ hasReceipt: true, receiptBytes: 3_000 })
    expect(expense).not.toHaveProperty('data')
    expect((await groupDoc(groupId))?.receiptCount).toBe(1)
    expect(await projectReceipts()).toBe(before + 1)
    expect(await activityKinds(groupId)).toContain('receipt.added')
  })

  it('removes EXIF and other metadata before storing the photo', async () => {
    const { groupId, a, expenseId } = await adaPaidForTwo()
    const withExif = jpeg(3_000, { exif: true })
    const { bytes } = await saveReceipt(a, groupId, expenseId, withExif)
    expect(bytes).toBe(3_000 - EXIF_SEGMENT.length)
    const stored = Buffer.from(await storedBytes(groupId, expenseId))
    expect(stored.includes(Buffer.from('Exif'))).toBe(false)
    expect(stored.includes(Buffer.from('GPS'))).toBe(false)
    expect(stored.equals(jpeg(3_000 - EXIF_SEGMENT.length))).toBe(true)
  })

  it('refuses an outsider, the same for a group that does not exist', async () => {
    const { groupId, expenseId } = await adaPaidForTwo()
    const outsider = await client({ profile: 'Olu' })
    await expectCode(saveReceipt(outsider, groupId, expenseId), 'permission-denied')
    await expectCode(saveReceipt(outsider, 'noSuchGroup', expenseId), 'permission-denied')
    await expectCode(
      saveReceipt(await client({ signedOut: true }), groupId, expenseId),
      'unauthenticated',
    )
    expect(await receiptDoc(groupId, expenseId)).toBeUndefined()
  })

  it('refuses a member who did not add the expense', async () => {
    const { groupId, b, c, expenseId } = await adaPaidForTwo()
    await expectCode(saveReceipt(b, groupId, expenseId), 'permission-denied', /Only Ada/)
    await expectCode(saveReceipt(c, groupId, expenseId), 'permission-denied', /Only Ada/)
    expect(await receiptDoc(groupId, expenseId)).toBeUndefined()
  })

  it('refuses an expense that does not exist', async () => {
    const { groupId, a } = await adaPaidForTwo()
    await expectCode(saveReceipt(a, groupId, newId()), 'not-found')
  })

  it('refuses a frozen expense (someone in it has left)', async () => {
    const { groupId, a, b, expenseId } = await adaPaidForTwo()
    await pay(b, groupId, b, a, 5_000)
    await b.call('leaveGroup', { groupId })
    await expectCode(saveReceipt(a, groupId, expenseId), 'failed-precondition', /Bayo has left/)
    expect(await receiptDoc(groupId, expenseId)).toBeUndefined()
  })

  it('refuses anything that is not a JPEG', async () => {
    const { groupId, a, expenseId } = await adaPaidForTwo()
    const send = (dataBase64: string) => a.call('saveReceipt', { groupId, expenseId, dataBase64 })
    await expectCode(send(base64(PNG)), 'invalid-argument', /JPEG/)
    await expectCode(send(base64(Buffer.from('hello, this is not a photo'))), 'invalid-argument')
    await expectCode(send('not base64 at all!'), 'invalid-argument')
    await expectCode(send(''), 'invalid-argument')
    // Starts and ends like a JPEG, but the segments inside are broken.
    const broken = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x40, 0x00, 1, 2, 0xff, 0xd9])
    await expectCode(send(base64(broken)), 'invalid-argument', /damaged/)
    expect(await receiptDoc(groupId, expenseId)).toBeUndefined()
  })

  it(`accepts exactly ${RECEIPT_MAX_BYTES} bytes and refuses one more`, async () => {
    const { groupId, a, expenseId } = await adaPaidForTwo()
    await expectCode(
      saveReceipt(a, groupId, expenseId, jpeg(RECEIPT_MAX_BYTES + 1)),
      'invalid-argument',
      /too large/,
    )
    await expectCode(saveReceipt(a, groupId, expenseId, jpeg(300_000)), 'invalid-argument')
    expect(await receiptDoc(groupId, expenseId)).toBeUndefined()
    await expect(saveReceipt(a, groupId, expenseId, jpeg(RECEIPT_MAX_BYTES))).resolves.toEqual({
      bytes: RECEIPT_MAX_BYTES,
      replaced: false,
    })
  })

  it('replaces the photo: one receipt per expense, counts unchanged', async () => {
    const { groupId, a, expenseId } = await adaPaidForTwo()
    await saveReceipt(a, groupId, expenseId, jpeg(2_000))
    const before = await projectReceipts()
    await expect(saveReceipt(a, groupId, expenseId, jpeg(4_000))).resolves.toEqual({
      bytes: 4_000,
      replaced: true,
    })
    expect(await expenseDoc(groupId, expenseId)).toMatchObject({ receiptBytes: 4_000 })
    expect(await receiptIds(groupId)).toEqual([expenseId])
    expect((await groupDoc(groupId))?.receiptCount).toBe(1)
    expect(await projectReceipts()).toBe(before)
  })

  it(`refuses the receipt after ${RECEIPTS_PER_GROUP} in a group, but still allows replacing one`, async () => {
    const { groupId, a, expenseId } = await adaPaidForTwo()
    const { expenseId: other } = await save(a, groupId, {
      amountMinor: 100,
      paidBy: a.uid,
      splits: { [a.uid]: 100 },
    })
    await saveReceipt(a, groupId, expenseId)
    // As if the group already had the most it can keep.
    await admin((db) => db.doc(`groups/${groupId}`).update({ receiptCount: RECEIPTS_PER_GROUP }))
    await expectCode(
      saveReceipt(a, groupId, other),
      'resource-exhausted',
      /already has 100 receipts/,
    )
    await expect(saveReceipt(a, groupId, expenseId, jpeg(2_500))).resolves.toMatchObject({
      replaced: true,
    })
  })

  it(`refuses new receipts once the project holds ${RECEIPTS_PER_PROJECT}`, async () => {
    const { groupId, a, expenseId } = await adaPaidForTwo()
    const before = await projectReceipts()
    await admin((db) => db.doc('meta/usage').set({ receipts: RECEIPTS_PER_PROJECT }))
    try {
      await expectCode(saveReceipt(a, groupId, expenseId), 'resource-exhausted', /run out of room/)
      expect(await receiptDoc(groupId, expenseId)).toBeUndefined()
    } finally {
      await admin((db) => db.doc('meta/usage').set({ receipts: before }))
    }
  })

  it('never moves money', async () => {
    const { groupId, a, expenseId } = await adaPaidForTwo()
    const before = await balancesOf(groupId)
    await saveReceipt(a, groupId, expenseId)
    await saveReceipt(a, groupId, expenseId, jpeg(5_000))
    await deleteReceipt(a, groupId, expenseId)
    expect(await balancesOf(groupId)).toEqual(before)
  })

  it('editing the expense keeps its receipt', async () => {
    const { groupId, a, b, expenseId } = await adaPaidForTwo()
    await saveReceipt(a, groupId, expenseId, jpeg(2_200))
    await save(a, groupId, {
      expenseId,
      title: 'Fuel, tolls and parking',
      amountMinor: 12_000,
      paidBy: a.uid,
      splits: { [a.uid]: 6_000, [b.uid]: 6_000 },
    })
    expect(await expenseDoc(groupId, expenseId)).toMatchObject({
      title: 'Fuel, tolls and parking',
      hasReceipt: true,
      receiptBytes: 2_200,
    })
    expect(await receiptDoc(groupId, expenseId)).toBeDefined()
  })

  it('two receipts saved at the same moment cannot pass the group cap', async () => {
    // Several rounds, as for payments (decision log 34): exactly one of the two may take the last
    // place. Without the transaction both would read 99 and both would be stored.
    for (let round = 0; round < 3; round++) {
      const { groupId, a, b } = await adaPaidForTwo()
      const [mine, theirs] = await Promise.all([
        save(a, groupId, { amountMinor: 300, paidBy: a.uid, splits: { [a.uid]: 300 } }),
        save(b, groupId, { amountMinor: 400, paidBy: b.uid, splits: { [b.uid]: 400 } }),
      ])
      await admin((db) =>
        db.doc(`groups/${groupId}`).update({ receiptCount: RECEIPTS_PER_GROUP - 1 }),
      )
      const results = await Promise.allSettled([
        saveReceipt(a, groupId, mine.expenseId),
        saveReceipt(b, groupId, theirs.expenseId),
      ])
      expect(
        results.filter((r) => r.status === 'fulfilled'),
        `round ${round}`,
      ).toHaveLength(1)
      for (const r of results) {
        if (r.status === 'rejected') {
          expect((r.reason as { code: string }).code).toBe('functions/resource-exhausted')
        }
      }
      expect((await groupDoc(groupId))?.receiptCount, `round ${round}`).toBe(RECEIPTS_PER_GROUP)
      expect(await receiptIds(groupId), `round ${round}`).toHaveLength(1)
    }
  })
})

describe('deleteReceipt', () => {
  it('removes the photo and clears the expense fields and counts', async () => {
    const { groupId, a, expenseId } = await adaPaidForTwo()
    await saveReceipt(a, groupId, expenseId)
    const before = await projectReceipts()
    await expect(deleteReceipt(a, groupId, expenseId)).resolves.toEqual({ ok: true })
    expect(await receiptDoc(groupId, expenseId)).toBeUndefined()
    expect(await expenseDoc(groupId, expenseId)).toMatchObject({
      hasReceipt: false,
      receiptBytes: 0,
    })
    expect((await groupDoc(groupId))?.receiptCount).toBe(0)
    expect(await projectReceipts()).toBe(before - 1)
    expect(await activityKinds(groupId)).toContain('receipt.removed')
    await expectCode(deleteReceipt(a, groupId, expenseId), 'not-found', /no receipt/)
  })

  it('refuses everyone but the person who added the expense', async () => {
    const { groupId, a, b, expenseId } = await adaPaidForTwo()
    await saveReceipt(a, groupId, expenseId)
    await expectCode(deleteReceipt(b, groupId, expenseId), 'permission-denied')
    await expectCode(
      deleteReceipt(await client({ profile: 'Olu' }), groupId, expenseId),
      'permission-denied',
    )
    expect(await receiptDoc(groupId, expenseId)).toBeDefined()
  })
})

describe('receipts and the rest of the group', () => {
  it('deleting the expense deletes its receipt in the same step', async () => {
    const { groupId, a, expenseId } = await adaPaidForTwo()
    await saveReceipt(a, groupId, expenseId)
    const before = await projectReceipts()
    await a.call('deleteExpense', { groupId, expenseId })
    expect(await receiptDoc(groupId, expenseId)).toBeUndefined()
    expect((await groupDoc(groupId))?.receiptCount).toBe(0)
    expect(await projectReceipts()).toBe(before - 1)
  })

  it('the last member leaving deletes the group and every receipt in it', async () => {
    const { groupId, people } = await setupGroup(['Solo'])
    const [solo] = people as [TestClient]
    const ids: string[] = []
    for (const amount of [100, 200, 300]) {
      const { expenseId } = await save(solo, groupId, {
        amountMinor: amount,
        paidBy: solo.uid,
        splits: { [solo.uid]: amount },
      })
      await saveReceipt(solo, groupId, expenseId)
      ids.push(expenseId)
    }
    const before = await projectReceipts()
    await expect(solo.call('leaveGroup', { groupId })).resolves.toEqual({ groupDeleted: true })
    expect(await groupDoc(groupId)).toBeUndefined()
    expect(await receiptIds(groupId)).toEqual([])
    expect(await projectReceipts()).toBe(before - 3)
  })

  it('a member leaving or being removed leaves no receipt without its expense', async () => {
    const { groupId, a, b, c, expenseId } = await adaPaidForTwo()
    await saveReceipt(a, groupId, expenseId)
    // Chi adds one for herself, then is removed; Bayo settles up, then leaves.
    const { expenseId: chis } = await save(c, groupId, {
      amountMinor: 700,
      paidBy: c.uid,
      splits: { [c.uid]: 700 },
    })
    await saveReceipt(c, groupId, chis)
    await a.call('removeMember', { groupId, uid: c.uid })
    await pay(b, groupId, b, a, 5_000)
    await b.call('leaveGroup', { groupId })

    const receipts = (await receiptIds(groupId)).sort()
    expect(receipts).toEqual([expenseId, chis].sort())
    for (const id of receipts) {
      expect(await expenseDoc(groupId, id)).toMatchObject({ hasReceipt: true })
    }
    expect((await groupDoc(groupId))?.receiptCount).toBe(2)
  })
})
