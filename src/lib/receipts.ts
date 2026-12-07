import { doc, getDoc, type Bytes } from 'firebase/firestore'
import { db } from './firebase'

// Receipt photos live in groups/{gid}/receipts/{eid} (decision log 36). They are read one at a
// time, only when someone opens a receipt, never through a listener: the ledger only sees the
// expense's hasReceipt and receiptBytes.

/** One receipt photo, as a Blob the viewer can show. The rules let only group members read it. */
export async function loadReceipt(
  groupId: string,
  expenseId: string,
): Promise<{ blob: Blob; bytes: number }> {
  const snap = await getDoc(doc(db, 'groups', groupId, 'receipts', expenseId))
  if (!snap.exists()) throw new Error('This receipt has been removed.')
  const data = snap.data() as { data: Bytes; bytes: number }
  const bytes = data.data.toUint8Array()
  return { blob: new Blob([bytes as BlobPart], { type: 'image/jpeg' }), bytes: data.bytes }
}

/** A Blob as base64, for the saveReceipt request (JSON can't carry raw bytes). */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  // In slices: String.fromCharCode with 250,000 arguments at once overflows the call stack.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}
