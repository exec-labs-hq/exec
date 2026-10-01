# P2 UX: Feedback hides the saved choice and offers no correction

**Observed:** On a QA memory detail page, clicking `Helpful` showed only `Feedback recorded`; both feedback buttons disappeared. The chosen rating was no longer visible, and there was no way to change it in that view.

**Expected:** Show the recorded rating. Let a mistaken click be corrected when the data contract supports updates; if feedback is immutable, explain that before submission.

**Inspect:** `apps/desktop/ui/features/memory/screens/MemoryDetailScreen.tsx` (`feedbackRecorded` is a local boolean and replaces the controls). Check `submitMemoryFeedback` and backend semantics before choosing correction behavior.

**Acceptance:** Test submit, reopen, and correction/immutability UX. The UI must not display an unspecific success state that loses the user's choice.
