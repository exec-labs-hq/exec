# P1 blocker: Pi managed chat fails before a turn

**Observed:** In `t3code` / `wt-iuvgv`, select managed **Pi**, model **Claude Sonnet 5.5**, effort **Medium**. Both a Memory write task and a fresh chat asking only `Reply ready` ended with `This turn did not finish` / `Task could not finish`. `Reconnect and continue` produced `Could not prepare this coding conversation. Try again.` No Pi tool call or memory ID was produced. [Screenshot](/private/tmp/exec-memory-qa-pi-startup-failure.jpg).

**Expected:** A new Pi managed chat starts and handles a trivial turn; then it can call Memory tools. The terminal Antigravity path worked in the same app/worktree.

**Inspect:** `packages/core/src/harness-host/packs/pi/adapter.ts` (`open`, `setModel`, `getState`, process close/error); `apps/desktop/ui/features/conversations/transcript/hooks/useTranscriptActions.ts` (generic reconnect error). Preserve and surface the actual startup cause; do not assume the model, Keychain, or Memory is at fault.

**Acceptance:** Prove a fail-before-fix startup regression; `Reply ready` succeeds in Pi managed. Then save a unique two-branch project rule, retrieve it by ID in a separate Pi chat with a misleading quoted-command case, and confirm an unrelated CSS case has no saved rule. Archive the QA fixture afterward.
