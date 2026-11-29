# Dictation and individuals-only release decisions

Status: awaiting owner decisions. This document does not approve data deletion,
compatibility removal, unlimited paid usage, or changes to text retention.

## Organization-owned configuration

Migration `000034_remove_organizations.sql` truncates organization-owned orchestration
configuration. Its header assumes no deployed data needs to survive. That assumption
has not been confirmed by the owner. Do not run the migration on a deployed database
until an owner checks the affected row counts and approves either:

- A destructive reset, recorded explicitly in the migration header after approval.
- A backed-up ownership migration with an explicit user assignment for shared rows,
  collision handling, and restore verification.

Do not guess ownership from the last editor or a nullable creator field.

## Old-client usage uploads

Choose one rollout policy before removing organization-scoped ingestion in production:

1. Minimum client version: publish the supported version and update instructions,
   require clients with the per-user usage route before the API cutover, and verify
   existing usage outboxes drain before enforcement. Do not silently abandon 404s.
2. Narrow transition endpoint: temporarily accept the old organization-scoped usage
   path, derive identity exclusively from the verified token, ignore the obsolete
   organization path value for authority, and use the same user-scoped validation
   and idempotency rules as the new endpoint. Set a removal criterion and date.

Neither option is implemented or selected here.

## Credit admission

Recommendation: apply the inference gateway's user-scoped admission policy before
provider work for dictation and live voice, with the closed `out_of_credits` refusal.
Socket admission is not credit admission. The owner must approve the policy,
reservation/settlement behavior, and user recovery before implementation.

## Uninserted text

Current behavior can discard kept text on Escape, replacement by a new take, or the
kept-text timer. Recommendation, awaiting approval: retain the last uninserted text
until successful Copy or explicit Dismiss; neither Escape nor a timer should destroy
it. Keyboard access to Copy must not require a new global shortcut. A native menu
item can expose text already kept without approving a longer retention policy.

## End-to-end latency

The earlier 330-440 ms observation is not an end-to-end guarantee. No replacement
latency claim is approved without measurement on this Mac using a real microphone.
Measure physical key release to confirmed target insertion for at least 20 takes;
report p50/p95, sample count, failures, warm/cold connection mix, target app, and
measurement boundaries. Provider-final latency alone is not insertion latency.
Do not log dictated text or audio while measuring.

The live transcription ordering probe is also pending: this checkout's `.env` has
no `GEMINI_API_KEY`, and no owner-approved spoken PCM fixture of at least 15 seconds
was available. The opt-in `TestLiveTranscriptionTiming` records timing, frame counts,
and completion flags without printing speech. Do not treat fake-provider tests as
proof of this provider's transcript ordering.

## First-boot database integrity check

The owner's reported baseline is approximately 82 seconds for `PRAGMA quick_check`
on a 5.5 GB database. It has not been remeasured in this fix run. The current check
must not be weakened without approval. Choose:

- Preferred: keep integrity protection and show an indeterminate startup progress
  surface describing a database check, with bounded cancellation/recovery handling.
  SQLite does not provide a reliable percent-complete estimate for this operation.
- Alternative: run the full check only after explicitly classified risky migrations,
  while retaining targeted checks and a separate integrity-recovery path. Define and
  test the risk classification before changing the check schedule.

Do not apply either startup change as part of the dictation fixes without approval.
