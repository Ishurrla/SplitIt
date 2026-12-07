import { useSyncExternalStore } from 'react'

// Photos whose upload failed after their expense was saved. The expense is never lost because of
// its photo: the photo waits here, and the ledger row offers "Try again". Kept in memory only, so
// a page reload drops it and the expense simply has no receipt (decision log 36).

export interface PendingReceipt {
  blob: Blob
  bytes: number
}

const pending = new Map<string, PendingReceipt>()
const listeners = new Set<() => void>()
let version = 0

const key = (groupId: string, expenseId: string) => `${groupId}/${expenseId}`

function changed() {
  version += 1
  for (const listener of listeners) listener()
}

export function setPendingReceipt(groupId: string, expenseId: string, receipt: PendingReceipt) {
  pending.set(key(groupId, expenseId), receipt)
  changed()
}

export function clearPendingReceipt(groupId: string, expenseId: string) {
  if (pending.delete(key(groupId, expenseId))) changed()
}

export function getPendingReceipt(groupId: string, expenseId: string): PendingReceipt | undefined {
  return pending.get(key(groupId, expenseId))
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Re-renders when any pending photo is added or cleared. */
export function usePendingReceipts(): number {
  return useSyncExternalStore(subscribe, () => version)
}
