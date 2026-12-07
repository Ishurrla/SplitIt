# Plan: receipts (attach a photo, then scan to fill)

Status: **Step A approved; Step B built** (decision log 38), English only, waiting for tests on real receipts. Approved answers: 1 yes, 2 yes (no new dependency), 3 yes (one locked counter document), 4 yes (Edit can still add the photo), 5 yes for Step B only.

Source of truth for look, copy and interaction: [reference/splitit-receipts-reference.html](../reference/splitit-receipts-reference.html). The brief calls it `reference/splitit-receipts.html`; this is the only receipts prototype in the folder. I read the whole file and will click through every state in the browser during Step A. None of its JavaScript is ported.

Two steps, each stopping for review:

- **Step A:** attach a photo, stored in Firestore.
- **Step B:** scan to fill. It depends on a new dependency, so §8 asks for approval.

## 1. Data model

### New: `groups/{gid}/receipts/{eid}`

The document id is the expense id.

| Field       | Type                | Notes                                                  |
| ----------- | ------------------- | ------------------------------------------------------ |
| `data`      | Firestore **Bytes** | The JPEG, at most 260,000 bytes                        |
| `mime`      | string              | Always `'image/jpeg'`                                  |
| `bytes`     | number              | Decoded size in bytes                                  |
| `createdBy` | uid                 | The expense creator (the only person who can write it) |
| `createdAt` | server timestamp    | Reset when the photo is replaced                       |

**Why Bytes, not a base64 string:** Bytes are stored at their real size, while base64 adds a third. The request still carries base64, because JSON can't carry raw bytes. The server decodes it once, checks it, and stores Bytes. The client SDK reads Bytes back as a `Uint8Array`, which becomes a `Blob` URL for the viewer.

**Index exemption (my addition):** a Bytes field is indexed by default, and that indexing costs storage and write time. A `fieldOverrides` entry in `firestore.indexes.json` turns indexing off for `receipts.data`. Nothing ever queries it.

### Changed: `groups/{gid}/expenses/{eid}`

- **Removed:** `receiptPath`. The live site never had any receipts, because uploads were hidden. Only emulator data had them, and `pnpm seed` recreates that, so no migration is needed.
- **Added:** `hasReceipt` (boolean) and `receiptBytes` (number, 0 when there's none). These are the only receipt fields the ledger listener ever downloads.

### Changed: `groups/{gid}` (my addition)

- **Added `receiptCount`**, kept in the same transaction as every receipt change, exactly like `expenseCount`. The 100-per-group cap then needs no count query inside a transaction. A missing field counts as 0, so existing groups keep working.

### Activity

- `receipt.added`: "Ada added a receipt to Fuel and tolls". A replacement logs this too.
- `receipt.removed`: "Ada removed the receipt from Fuel and tolls". **My addition; the brief only asks for "added".** Without it, a photo can disappear from an expense with no trace in the timeline. Say if you'd rather not have it.
- Both appear under the Activity page's **Expenses** filter.

## 2. Limits

- **Sizes are decimal:** 1 KB = 1,000 bytes, which is what the prototype's `kb()` shows.

| Limit                          | Value                        | Enforced by                                 |
| ------------------------------ | ---------------------------- | ------------------------------------------- |
| File picked, before shrinking  | 15 MB, `image/*` only        | Client                                      |
| Shrink target                  | under 250,000 bytes          | Client (the size ladder)                    |
| Stored photo                   | **260,000 bytes, real JPEG** | Server (decoded size and magic bytes)       |
| Receipts per group             | 100                          | Server (`receiptCount`, in the transaction) |
| Receipts per expense           | 1 (replacing allowed)        | Data model (document id = expense id)       |
| Request body, `saveReceipt`    | 400 KB (409,600 bytes)       | Transport (§3)                              |
| Request body, every other call | 32 KB, unchanged             | Transport                                   |

- **What counts as a "real JPEG":** the decoded bytes start with `FF D8 FF` and end with `FF D9`.
- **The input is checked before decoding.** The base64 string must contain only base64 characters, and its length is checked against the cap before it's decoded at all.

**The ladder has a gap.** The prototype accepts whatever 640 px at quality 0.5 produces, even if that's still over 250 KB. Usually it won't be, but a very noisy photo can be. If the last step is still over **260,000** bytes, the client refuses the photo with "Couldn't make this photo small enough. Try another." That's new copy; the server would refuse it anyway.

**The canvas fallback is dropped.** If the canvas fails, the prototype keeps the original file, which may be a PNG or a 10 MB photo. The app shows "Could not read that photo. Try another." instead, because the server accepts only JPEG.

**Phone-photo rotation:** decoding uses `createImageBitmap(file, { imageOrientation: 'from-image' })`, so phone photos aren't saved sideways.

**iPhone HEIC photos:** Chrome on desktop can't decode them, so they get the "Could not read" message there. Safari can decode them, and iOS's camera picker hands over a JPEG anyway.

## 3. Server

All handlers live in `server/handlers/` and are served through `api/[name].ts` like the others.

**`saveReceipt { groupId, expenseId, dataBase64 }`** runs these steps in one transaction:

1. `requireAuth`, then zod validation, which includes the base64 shape and length.
2. Decode the photo, check the size, and check the JPEG markers.
3. `readMembership`: the caller must be a member.
4. The expense must exist, or the call fails with `not-found`.
5. `assertCanChange` (the same code `saveExpense` uses for edits): only the creator, and not when the expense is frozen because someone in it has left.
6. Read the existing receipt. If there's none and `receiptCount` is already 100, fail with `resource-exhausted`: "This group has 100 receipts, the most it can keep. Remove an old one first."
7. Write the receipt document, set `hasReceipt` and `receiptBytes` on the expense, add 1 to `receiptCount` (new receipts only), and add the activity entry.

It returns `{ bytes, replaced }`.

**`deleteReceipt { groupId, expenseId }`** runs the same checks. It deletes the document, clears the two flags, subtracts 1 from `receiptCount`, and logs `receipt.removed`. If there's no receipt it fails with `not-found`.

**`deleteExpense`** deletes `receipts/{eid}` and subtracts 1 from `receiptCount` in its existing transaction. Its Storage clean-up of `receipts/…` goes away.

**`saveExpense`:**

- `receiptPath` leaves the input schema. Sending it gets `invalid-argument`, like any unknown field.
- An edit keeps `hasReceipt` and `receiptBytes` as they are.
- A new expense starts with `hasReceipt: false` and `receiptBytes: 0`.
- `assertReceipt` and `deleteFileQuietly` are deleted.

**Group deletion:** `leaveGroup` already uses `recursiveDelete(groupRef)`, which removes every subcollection, `receipts` included. I'll prove that with a test rather than assume it. The `receipts/` prefix leaves its Storage clean-up; covers stay.

**Removing a member (my reading of the brief):**

- **What happens:** their expenses stay in the group, frozen, so their receipts stay with those expenses.
- **Why that's no orphan:** each receipt still belongs to a live expense, and other members can still open it.
- **What the tests check:** after a member leaves or is removed, every receipt still belongs to an existing expense with `hasReceipt: true`. Tell me if you meant something else.

**Separate body limits:**

- `defineHandler(fn, { maxBodyBytes })` attaches the limit to the handler itself. Only the two receipt handlers set it, to 409,600 bytes.
- `handleApi` already looks the handler up before reading the body, so it reads `handler.maxBodyBytes ?? MAX_BODY_BYTES` (32 KB). Nothing else changes.
- **Tests:** `saveReceipt` accepts a body of about 350 KB, `settleUp` refuses the same body with 413, and `saveReceipt` refuses about 500 KB with 413.
- **Vercel's own limit** is 4.5 MB per request, far above both.

**Photo metadata (a question for you):** the browser's canvas drops all metadata when it re-encodes a photo, including EXIF location. Someone calling the API directly with a hand-made JPEG could still store location data. It would be their own photo, visible only to their group. I can strip the metadata segments (APP1 to APP15) on the server in about 30 lines, with a test. **I recommend it**, but it isn't in the brief, so say yes or no.

## 4. Rules

- **`firestore.rules`:** add `match /receipts/{eid} { allow read: if isMember(gid); allow write: if false; }` inside `groups/{gid}`.
- **`storage.rules`:** remove the `receipts/{gid}/{eid}/{file}` block. Covers and avatars stay.
- **Rules tests, in `tests/rules/world.ts` and the two rules files.** The new checks:
  - an outsider (B) can't read A's receipt, neither one document nor the whole collection;
  - nobody can create, update or delete one directly, including A as creator, another member and the owner;
  - signed-out visitors get nothing;
  - A and other members can read it.
  - The old Storage receipt tests go; the pass/fail table prints as before.
- **Docs:** `docs/data-model.md` and `docs/data-model.mmd` get the new collection and fields, and `pnpm diagram` re-renders the diagram.

## 5. Client

**Shrinking, in `src/lib/images.ts`:** a new `shrinkReceipt(file)` built from two parts:

- a pure ladder function that tries 1000 px at quality 0.72, then 800 px at 0.6, then 640 px at 0.5, and stops at the first result under 250,000 bytes;
- the canvas encoder, which is passed in, so the unit test can use a fake encoder.

It returns `{ blob, before, after }`. The 15 MB and `image/*` checks use the prototype's messages word for word:

- "That file is not a photo. Choose a JPG or PNG."
- "That photo is very large. Try one under 15 MB."
- "Could not read that photo. Try another."

**The receipt box in `ExpenseForm`** follows the prototype's "Attach photo" states:

- **Empty:**
  - the heading "Receipt photo (optional)";
  - the line "Keep proof of what was paid. Only people in this group can see it.";
  - the button "Take or choose a photo".
- **After choosing a photo:**
  - a thumbnail;
  - "Photo added";
  - "Shrunk from X to Y. Saved inside the expense.";
  - a "Remove photo" link.
- **Editing an expense that already has a receipt (not in the prototype):** "Receipt attached · N KB", with "Replace" and "Remove" links. The photo itself isn't loaded here, because it's only loaded when someone opens it. Only the creator ever sees the edit form, as now.
- **Dropped:** the prototype's "Use a sample receipt" button. It existed only for the prototype.
- **Dropped:** the "Live site" mode and its "Photos aren't available" box. Receipts now work on the live site.

**Saving, in `ExpenseModal`:**

1. `saveExpense` runs first.
2. If there's a new photo, `saveReceipt` runs next. If the photo was removed from an expense that had one, `deleteReceipt` runs.
3. If `saveReceipt` fails:
   - **the expense stays saved**;
   - the toast says "Expense saved, but the photo didn't upload.";
   - the shrunk photo is kept in memory, in a small store keyed by expense id;
   - that row in the ledger shows "Photo didn't upload · Try again".

- **Limit:** a page reload drops the kept photo, and the row then simply has no receipt. I think that's acceptable: storing the photo in the browser would add complexity for a rare case. Tell me if you want it to survive a reload.

**The ledger** shows the camera icon when `hasReceipt` is true. Opening it reads `receipts/{eid}` once with `getDoc`, never with a listener. The viewer then shows the photo and "Stored with this expense · N KB". The photo isn't cached between opens, so a replaced photo can never show as the old one, at the cost of one read per open.

**Upload gating:**

- `VITE_STORAGE_UPLOADS` no longer controls receipts.
- It still controls covers and avatars, which stay emulator-only and hidden on the live site.
- The footer and Settings notes change from "Receipt and photo uploads only run in the local emulator version" to "Cover and profile photo uploads only run in the local emulator version".

## 6. Tests and checks (Step A)

**API tests, in a new `tests/api/receipts.test.ts`:**

- a member saves a receipt, and the flags, `receiptCount` and activity entry are right;
- refusals:
  - a non-member gets `permission-denied`;
  - a member who isn't the creator gets `permission-denied`;
  - a frozen expense gets `failed-precondition`;
  - a non-JPEG (PNG bytes, random bytes, bad base64) gets `invalid-argument`;
  - 260,001 bytes gets `invalid-argument`;
  - the 101st receipt gets `resource-exhausted`;
- replacing doesn't change the count;
- deleting works;
- deleting the expense removes the receipt and lowers the count;
- the last member leaving deletes the group with no receipt documents left;
- a member who leaves or is removed doesn't break or orphan anything;
- balances are untouched by all of the above;
- Storage off makes no difference to receipts.

The existing Storage-receipt tests in `expenses.test.ts`, `storageOff.test.ts` and `scenario.ts` are rewritten for the new model.

**Race test, plus the mutation check:**

- **The race:** a group at `receiptCount` 99, and two creators saving a receipt to two different expenses at the same moment. Exactly one succeeds, and the count ends at 100.
- **The check:** run it with the transaction replaced by plain reads and writes, and confirm it fails. Restore the transaction, confirm it passes, and record both runs in the decision log.

**Component tests** for each state of the receipt box: empty, added, attached when editing, each error, and a failed upload that offers "Try again". The shrink function is mocked. **A unit test** for the size ladder, with a fake encoder.

**Seed and demo:**

- `pnpm seed` attaches a receipt to "Fuel and tolls". The JPEG is a new file, `scripts/fixtures/sample-receipt.jpg`, of about 30 to 60 KB. I'll render it once from the prototype's sample drawing; it's the only binary file this adds.
- DEMO.md gets a step: open the receipt as Ada, then try to read it as Chi from a group Chi isn't in.

**Browser check:**

- two users;
- add, replace, remove and view a receipt;
- a failed upload and "Try again" (I'll stop the dev server mid-save to force it);
- the outsider is refused;
- dark theme.

**Docs:**

- **README:** where receipts live and why not Storage, the limits, and the quota trade-off (§7).
- **Decision log:** entries for Firestore over Storage, the per-handler body limit, `receiptCount` and the race test.

Then commit, push, and stop for review.

## 7. The Spark quota trade-off

These are Firestore's free daily and monthly quotas on Spark. **Stored data is the one that matters.**

| Quota                          | Free on Spark  | What receipts use                                                                      |
| ------------------------------ | -------------- | -------------------------------------------------------------------------------------- |
| Stored data                    | 1 GiB          | Up to 260 KB each, so about **4,000 receipts fill it**. One full group is about 26 MB. |
| Outgoing data (from Firestore) | 10 GiB a month | About 250 KB per view, so about 40,000 views a month                                   |
| Reads                          | 50,000 a day   | 1 per view                                                                             |
| Writes                         | 20,000 a day   | 4 per `saveReceipt`: receipt, expense, group, activity                                 |

**The risk is bigger than "no more receipts".** When stored data passes the free 1 GiB, Firestore refuses **every** write in the project. Expenses and payments would stop too, not just receipts.

**My proposal (not in the brief, so your call):** a project-wide cap of 2,000 receipts, about 500 MB, leaving room for the money data.

- **How:** a counter document `meta/usage`, checked and updated in each receipt transaction. The rules deny all client access to it.
- **The cost:** every receipt save in the project then goes through one counter document. Firestore handles about one write a second on a single document, plenty for this app.
- **Without it,** the per-group cap of 100 doesn't limit how many groups can each fill up.

## 8. Step B: scan to fill (proposal only, for approval)

**Library: `tesseract.js` 7.0.0** (Apache-2.0), with `tesseract.js-core` 7.0.0 and English trained data from `@tesseract.js-data/eng` (MIT). Each package's full size includes several builds the app wouldn't use, so these are the file sizes a browser would actually download, from jsDelivr's file listing:

| File                                     | Size    | Notes                                                                                                    |
| ---------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------- |
| `tesseract.esm.min.js` + `worker.min.js` | 0.17 MB | Loaded only when someone scans                                                                           |
| `tesseract-core-simd-lstm.wasm` + glue   | 2.95 MB | Every current browser; a non-SIMD copy of the same size is the fallback, and only one is ever downloaded |
| `eng.traineddata.gz` (`best_int`)        | 2.95 MB | The full `4.0.0` model is 10.9 MB; not needed                                                            |

- **First scan:** about 6 MB, uncompressed sizes as listed. Vercel compresses the WebAssembly in transit, by an amount I haven't measured. After that, the browser cache serves it.
- **Nothing in the main bundle:** it loads through a dynamic `import()` only when someone scans, like Storage.
- **Self-hosted:**
  - **where:** the worker, core and language data are copied from `node_modules` into the build at build time, served from `/ocr/…` on the app's own origin, and the library is pointed at those paths;
  - **no CDN:** nothing comes from one, which also suits a strict content security policy later;
  - **offline:** once loaded, it works offline as far as the browser cache keeps those files.
- **Deployment size:** about 9 MB of static files are added. Both WebAssembly builds are hosted, though a browser downloads one.
- **English only.** Japanese receipts would need `jpn` data, about 2 to 3 MB more. Digits and Latin text (prices, "TOTAL") read fine with English, so yen amounts work, but Japanese shop names won't be suggested as titles. I'd add `jpn` only if you want it.
- **Alternatives:** I know of none that runs fully in the browser at a comparable size. Chrome's experimental `TextDetector` isn't available broadly enough.

**New dependencies requested (Step B only):** `tesseract.js` and `@tesseract.js-data/eng`. `tesseract.js-core` comes in with `tesseract.js`. **Please approve these before Step B.** Nothing is added in Step A.

**Step B, as I understand it:**

- **Parsing** lives in `src/lib/receiptText.ts` and uses `money.ts`. It handles:
  - thousands separators;
  - `N`, `₦` and `NGN` prefixes, and OCR mix-ups: `O`/`o` read as 0, `l`/`I` as 1, `S` as 5, and a comma read as a decimal point when it's followed by two digits;
  - a trailing `.00`;
  - a "TOTAL" whose amount is on the next line;
  - yen with no decimals.
- **Choosing the total:**
  - "total" lines win, but never "sub-total";
  - "cash", "tendered" and "change" lines are never chosen;
  - several plausible amounts bring up the picker, with the most likely one marked;
  - no plausible amount gives "Couldn't read this photo".
- **The title** is suggested from the first line that looks like a shop name.
- **It only suggests.** Suggested fields carry the "Suggested, check it" tag until edited, and nothing saves automatically.
- **"Read the amount from the photo"** is ticked by default; unticked offers "Scan for the amount" later.
- **The UI says** "This happens on your device. The photo is not uploaded for scanning."
- **Accessibility:** a live region announces the scanning state, reduced motion removes the sweep animation, and dark theme is checked.
- **Tests:**
  - parser unit tests on noisy OCR text, including a messy one and a yen one;
  - real OCR run on fixture images rendered from the prototype's samples, reporting what it read right and wrong;
  - no accuracy claims for real receipts. **I'll ask you for 3 to 5 real receipt photos** before calling it done.

## 9. Files

**Step A, new:**

- `server/handlers/receipts.ts`, `server/lib/jpeg.ts` (decoding, magic-byte check, optional metadata strip)
- `src/expenses/ReceiptBox.tsx`, `src/expenses/ReceiptViewer.tsx`, `src/expenses/pendingReceipts.ts`
- `src/lib/receipts.ts` (load one receipt with `getDoc`)
- `tests/api/receipts.test.ts`, `src/expenses/ReceiptBox.test.tsx`, `src/lib/images.test.ts` (ladder cases added)
- `scripts/fixtures/sample-receipt.jpg`

**Step A, changed:**

- **Server:**
  - `server/handlers/expenses.ts`, `members.ts`, `index.ts`
  - `server/lib/groups.ts` (activity kinds, `receiptCount`), `server/lib/request.ts` (`maxBodyBytes`)
  - `server/http/handle.ts`, `server/shared/schemas.ts`
- **Rules and config:**
  - `firestore.rules`, `storage.rules`
  - `firestore.indexes.json` (the `data` exemption)
- **Client:**
  - `src/lib/callables.ts`, `src/lib/images.ts`, `src/lib/uploads.ts`
  - `src/expenses/ExpenseForm.tsx` and its test, `ExpenseModal.tsx`, `Ledger.tsx`, `types.ts`
  - `src/activity/describe.ts`, `types.ts` and `describe.test.ts`
  - `src/pages/LandingPage.tsx`, `src/settings/SettingsPage.tsx` (the notes)
- **Tests:**
  - `tests/rules/world.ts`, `firestore.rules.test.ts`, `storage.rules.test.ts`
  - `tests/api/expenses.test.ts`, `storageOff.test.ts`, `scenario.ts`, `transport.test.ts`
- **Seed and docs:**
  - `scripts/seed.mjs`
  - `README.md`, `DEMO.md`, `docs/data-model.md`, `docs/data-model.mmd`, `docs/data-model.png`, `docs/decision-log.md`

**Step B:** files listed when Step B starts.

## 10. Questions for you

1. **Activity:** add `receipt.removed` next to `receipt.added`? (I recommend yes.)
2. **Photo metadata:** strip it on the server? (I recommend yes.)
3. **Project-wide cap:** 2,000 receipts, to keep the money data writable on Spark? (I recommend yes.)
4. **Failed uploads:** is "Try again" lost after a page reload acceptable?
5. **Step B dependencies:** approve `tesseract.js` 7 and `@tesseract.js-data/eng`, English only?
