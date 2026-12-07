# SplitIt data model

Cloud Firestore, region `europe-west1`. A PNG of the diagram for printing is in [data-model.png](data-model.png). The diagram source is [data-model.mmd](data-model.mmd); run `pnpm diagram` after changing it.

## Three ideas behind the model

1. **Almost everything lives under a group.** Expenses, receipts, payments, members and activity are subcollections of `groups/{gid}`. One rule check, "is there a member document for me in this group?", protects all of them.
2. **Clients read, the API writes.** The browser may write only its own `users/{uid}` document. Every change to a group (creating it, joining, adding an expense, recording a payment) goes through the API (`POST /api/<name>`, code in `server/`; these were callable Cloud Functions until decision log 34). Each call uses the Admin SDK and does all its checks inside one transaction.
3. **Money is whole numbers.** Every amount is an integer in the currency's smallest unit: kobo, cents, pence, or yen (yen has no smaller unit). There are no floats anywhere. Each group has a single currency, and amounts in different currencies are never added together.

## Diagram

```mermaid
erDiagram
  users["users/{uid}"] {
    string uid PK "document id = Auth uid"
    string displayName
    string email "from Auth token, read-only"
    string photoURL "Google photo or null, read-only"
    string photoPath "avatars/{uid}/... or null"
    string defaultCurrency "NGN USD GBP EUR GHS KES ZAR CAD JPY"
    bool weeklyReminders
    timestamp createdAt
  }

  groups["groups/{gid}"] {
    string gid PK
    string name
    string cover "beach flat dinner trip plain"
    string coverPath "covers/{gid}/... or null"
    string currency "fixed when the group is created"
    string createdBy FK "users.uid"
    array memberIds "uid list, for queries and rules"
    map balances "uid to integer minor units, sums to 0"
    map pastMembers "uid to name, for people who left"
    int expenseCount "kept by saveExpense and deleteExpense"
    int receiptCount "kept by saveReceipt, deleteReceipt, deleteExpense"
    timestamp createdAt
  }

  members["groups/{gid}/members/{uid}"] {
    string uid PK, FK "document id = users.uid"
    string role "owner or member"
    string displayName "copied from users"
    string photoPath "copied from users"
    string photoURL "copied from users"
    timestamp joinedAt
  }

  expenses["groups/{gid}/expenses/{eid}"] {
    string eid PK
    string title
    int amountMinor "integer, more than 0"
    string paidBy FK "users.uid, a member"
    string createdBy FK "users.uid, only editor"
    map splits "uid to integer, sums to amountMinor"
    array splitUserIds "keys of splits"
    bool hasReceipt "a photo in receipts/{eid}"
    int receiptBytes "size of that photo, 0 if none"
    timestamp createdAt
    timestamp updatedAt
  }

  payments["groups/{gid}/payments/{pid}"] {
    string pid PK
    string from FK "users.uid, payer"
    string to FK "users.uid, receiver"
    int amountMinor "integer, more than 0"
    string createdBy FK "users.uid"
    timestamp createdAt
  }

  activity["groups/{gid}/activity/{aid}"] {
    string aid PK
    string actorId FK "users.uid"
    string kind "expense.added, payment.recorded, member.joined ..."
    map payload "small summary for the timeline"
    timestamp createdAt
  }

  receipts["groups/{gid}/receipts/{eid}"] {
    string eid PK, FK "document id = expenses.eid"
    bytes data "the JPEG, at most 260,000 bytes"
    string mime "image/jpeg"
    int bytes "size of data"
    string createdBy FK "users.uid, who added the expense"
    timestamp createdAt
  }

  usage["meta/usage"] {
    int receipts "in the whole project, at most 2,000"
  }

  invites["invites/{token}"] {
    string token PK "random, unguessable"
    string groupId FK "groups.gid"
    string email "null for link invites"
    string invitedBy FK "users.uid"
    timestamp acceptedAt "email invites only"
    timestamp expiresAt "7 days after creation"
    timestamp createdAt
  }

  groups ||--|{ members : "has"
  groups ||--o{ expenses : "contains"
  expenses ||--o| receipts : "has at most one"
  groups ||--o{ payments : "contains"
  groups ||--o{ activity : "logs"
  groups ||--o{ invites : "invited by"
  users ||--o{ members : "is"
  users ||--o{ groups : "createdBy"
  users ||--o{ expenses : "paidBy, createdBy, splits"
  users ||--o{ payments : "from, to"
  users ||--o{ activity : "actorId"
  users ||--o{ invites : "invitedBy"
```

## Who can read and write what

"API only" means no browser can write it directly, not even the group owner. The rules deny the write. The API writes it with the Admin SDK after verifying the caller's ID token and checking the request.

| Collection                    | Who can read                                                                             | Who can write                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users/{uid}`                 | Only you.                                                                                | You create it on first sign-in (`email` and `photoURL` must match your sign-in; no uploaded photo yet). Afterwards you can change `defaultCurrency` and `weeklyReminders` directly. `displayName` and `photoPath` change only through the `updateProfile` call, because they are copied onto your member documents. `email`, `photoURL` and `createdAt` never change. |
| `groups/{gid}`                | Members of the group (your uid is in `memberIds`).                                       | API only: `createGroup`, `updateGroup` (owner: name and cover, never the currency), and the membership calls. `balances` changes only inside the expense and payment calls, in the same transaction as the expense or payment.                                                                                                                                        |
| `groups/{gid}/members/{uid}`  | Members of the same group.                                                               | API only: `createGroup`, `acceptInvite`, `leaveGroup`, `removeMember`, and `updateProfile` for the copied name and photo. A client writing here could promote itself to owner.                                                                                                                                                                                        |
| `groups/{gid}/expenses/{eid}` | Members of the group.                                                                    | API only: `saveExpense`, `deleteExpense`. Each checks that you are a member, the payer and everyone in the split are members, and the splits add up exactly to the amount. Only the person who created an expense can edit or delete it.                                                                                                                              |
| `groups/{gid}/payments/{pid}` | Members of the group.                                                                    | API only: `recordPayment`, called by the payer or the receiver. It can't be more than the payer owes or the receiver is owed at that moment, and it is never edited or deleted.                                                                                                                                                                                       |
| `groups/{gid}/receipts/{eid}` | Members of the group, one at a time when a receipt is opened (never through a listener). | API only: `saveReceipt` and `deleteReceipt` (the person who added the expense, not when it is frozen) and `deleteExpense`. The photo is a Bytes field of at most 260,000 bytes with its metadata removed. The expense only carries `hasReceipt` and `receiptBytes`, so the ledger's listener never downloads photos.                                                  |
| `meta/usage`                  | Nobody.                                                                                  | API only: the project-wide receipt count, kept in each receipt transaction so photos can't fill Spark's free 1 GiB.                                                                                                                                                                                                                                                   |
| `groups/{gid}/activity/{aid}` | Members of the group.                                                                    | API only. Written in the same transaction as the change it describes.                                                                                                                                                                                                                                                                                                 |
| `invites/{token}`             | The group's owner, to list pending invites.                                              | API only: `createInvite` (any member), `acceptInvite`. People opening a link never read this collection; the join screen calls `invitePreview(token)`, which returns only the group name, the inviter's name and whether the invite works for you.                                                                                                                    |
| Anything else                 | Nobody.                                                                                  | Nobody (default deny).                                                                                                                                                                                                                                                                                                                                                |

Signed-out visitors can read nothing in Firestore.

### Files (Cloud Storage)

| Path                   | Who can read          | Who can write                                    |
| ---------------------- | --------------------- | ------------------------------------------------ |
| `avatars/{uid}/{file}` | Anyone.               | Only you, in your own folder. Image, under 5 MB. |
| `covers/{gid}/{file}`  | Members of the group. | The group's owner. Image, under 5 MB.            |

## Notes for the review

- **No access looks the same as not found.** If you ask for a group you are not in, or one that doesn't exist, Firestore fails the request with `permission-denied`. It does not return an empty result. The app shows the same "You're not in this group" screen in both cases, so nobody can probe which group ids exist.
- **`memberIds` and `members` are both kept.** `memberIds` on the group document lets the Groups page run one query (`where memberIds array-contains me`) and lets the group rule check membership with no extra reads. The `members/{uid}` documents hold each person's role and display name, and let subcollection rules check membership with one `exists()`. The API updates both in the same transaction.
- **Names and photos are copied onto `members`.** That way the group screens never read other people's `users` documents, and email addresses stay private. When you change your name or photo, the `updateProfile` call updates your profile and the copy in each group you are in.
- **Splits are a map inside the expense** (`{ uid: amountMinor }`), so there is no separate splits collection. `splitUserIds` repeats the map's keys so expenses can be queried by person.
- **Each rule check costs at most one document read**, well under the limit of 10 document accesses per request.

- **Leaving keeps the past readable.** You can leave (or be removed) only with a zero balance. Your member document is deleted, which ends your access, and your name moves to `pastMembers` on the group so old expenses can still say who paid. If the owner leaves, the longest-standing member becomes owner; if the last member leaves, the group, its invites and its files are deleted.
- **Expenses involving someone who left are frozen.** Leaving needs a zero balance, so their old expenses stay correct, but editing or deleting one would move a balance that no longer exists. `saveExpense` and `deleteExpense` refuse, and the ledger shows "Bayo (left)" and says why.
- **The currency never changes.** The brief says it locks after the first expense; there is no reason to change it before then either, so no API call can change it at all.
- **A group has at most 50 members** (`MAX_MEMBERS`), which keeps `memberIds` and `balances` small.

## Changes from the prototype's Data model page

| Prototype                                    | Here                                                      | Why                                                                                                                                                                                       |
| -------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users.photoURL` only                        | `photoURL` (Google, read-only) and `photoPath` (uploaded) | The brief lists `photoPath`. Avatars use the upload first, then the Google photo, then the illustrated fallback, so both are needed.                                                      |
| `users` has no settings                      | adds `defaultCurrency`, `weeklyReminders`                 | From the brief: the Settings page and the weekly email need them.                                                                                                                         |
| `users` readable by people who share a group | readable only by yourself                                 | Rules can't check "do we share a group?" without knowing which group, and the check would cost several reads. Copying name and photo onto `members` avoids this and keeps emails private. |
| `members` has `role`, `joinedAt`             | adds `displayName`, `photoPath`, `photoURL`               | The copies described in the row above.                                                                                                                                                    |
| `groups` without `coverPath`                 | adds `coverPath`                                          | Uploaded cover photos.                                                                                                                                                                    |
| `expenses` without `updatedAt`               | adds `updatedAt`                                          | Edits are allowed, so the edit time is recorded.                                                                                                                                          |
| `payments` without `createdBy`               | adds `createdBy`                                          | The payer and the person who recorded the payment can be different people.                                                                                                                |
