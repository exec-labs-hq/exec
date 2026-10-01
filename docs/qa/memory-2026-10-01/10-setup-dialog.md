# P3 visual: Configure tools is styled as a destructive action

**Observed:** Sources > Antigravity > Memory tools > `Set up` opened a confirmation whose `Configure tools` button used the danger/red treatment. The action is positive configuration, not removal.

**Expected:** Use the primary confirmation style for setup; keep `Remove data` destructive.

**Inspect:** `apps/desktop/ui/features/memory/components/MemoryConfirmDialog.tsx` defaults `isDanger = true`. `screens/SourceDetailScreen.tsx` omits `isDanger` on the setup dialog while specifying `true` for removal.

**Acceptance:** Setup and removal dialogs have distinct semantic button treatments in a UI test and visual check. Do not change the shared default without reviewing every caller.
