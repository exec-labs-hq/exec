# P2: Memory History does not update immediately after an edit

**Observed:** Edited the QA Antigravity memory's Labels to `qa-ui-review` and saved. The label appeared in the list/detail, but History still showed only `Created by Antigravity` in that view. Persistence after reopening was not checked.

**Expected:** A successful edit is reflected in History immediately and after reopening, with the editor/actor and time. If edits are intentionally unaudited, the History label needs narrower wording.

**Inspect:** `apps/desktop/ui/features/memory/screens/MemoryDetailScreen.tsx` `handleSave` replaces `memory` but does not refresh `events`; `components/MemoryHistory.tsx` supports an `edited` action. Check whether the backend actually writes the event before changing storage.

**Acceptance:** Fail-before-fix test: save an edit, then History shows `Edited`; reload and confirm the event remains. Do not duplicate events on repeated renders.
