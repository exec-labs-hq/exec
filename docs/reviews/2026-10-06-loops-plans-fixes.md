# Plans and Loops review fixes - 2026-10-06

Follow-up to review `20261006-085621-loops-plans`, against branch
`loops-plans-work` at `235555d1b63a3724ec39c699d51ed308e2733b22`.
All seven review findings are addressed. Automated validation listed below
passes on the frozen patch. Native manual/physical acceptance remains deferred
by the user.

## Invariants and changes

- REV-001: An unavailable native account read denies privileged effects while
  preserving the last verified observation, live conversation capabilities,
  and pending start state. Verified sign-out and invalid authority still revoke.
  The fix returns `Unavailable` before observation mutation and revocation.
- REV-002: Pending permission cannot consume a native banner. The helper and
  daemon check authenticated authorization readiness before the durable claim.
  Pending/denied remain unclaimed; Ready is rechecked on subsequent passes.
  Submission uncertainty continues to consume exactly one banner claim.
- REV-003: A healthy idle lane has successfully read its queue and authority.
  `run_one_start_checked` propagates Store query/claim errors to the actual
  monitored start lane. Archive authority errors propagate before admission.
- REV-004: Unknown saved notification kinds always render a safe fallback.
  The catalog lookup uses an own-property check, including prototype-key kinds.
- REV-005: macOS CI runs helper staging/package contract tests, Swift tests,
  and standalone Rust helper tests/Clippy. The existing signed release gate
  verifies both executable packages before artifact staging and publication.
- REV-006: A mixed-version deployment and application rollback preserve legacy
  Loop schema and rows. Migration 000027 is a no-op compatibility checkpoint;
  physical removal belongs to a later numbered migration after old readers and
  writers are drained, the rollback window closes, and retention/restore is
  approved. `services/api/README.md` records the rollout and rollback contract.
- REV-007: The extra EOF blank line in `effort.ts` is removed.

## Regression evidence

- REV-001: The real Store-backed transient-read test failed before the fix
  because its live capability was revoked. All 12 account tests pass afterward,
  including same-account recovery and verified sign-out.
- REV-002: The real daemon delivery/Store test failed before the fix because
  Pending authorization consumed `delivered_at_ms`. The 24 focused Rust
  delivery/protocol/readiness tests, 13 Swift tests, standalone 11-test Rust
  verifier with strict Clippy, and full helper warning-as-error compile pass.
- REV-003: Four tests failed before the fix: claim-write failure, failed queue
  query, initial archive authority failure, and authority loss before archive
  claim. All eight checked-lane tests pass afterward; the existing archive and
  start-service families each pass ten tests.
- REV-004: Five prototype-key kinds threw before the fix. All ten focused
  notification tests pass afterward, including known kinds and saved display.
- REV-005: All six CI wiring assertions failed before the fix. The complete
  package/workflow suite passes 32 tests, including both release architectures
  and fail-closed artifact staging when either package verifier fails.
- REV-006: A real disposable PostgreSQL regression failed when 000027 dropped
  both tables. It now preserves rows and legacy updates through 26 -> 27 -> 26,
  permits old-schema writes at version 27, and verifies 26 -> 25 -> 27. All six
  migration tests pass. The private cluster used SCRAM and a Unix socket with
  TCP disabled, and was gracefully stopped; generated data/credentials removed.
- REV-007: The original base-to-head diff check failed on the extra EOF blank.
  The corrected working diff is clean; the final commit is checked against main.

Independent architect, Go, integration and native trust/concurrency reviews
found no blockers on the frozen source. Socket startup and permission query
deadlines are documented separately.

## Automated verification

- Core typecheck and all 519 tests: passed.
- Desktop typecheck, all 568 legacy tests and 991 UI tests: passed.
- Go vet and complete uncached Go suite: passed using cached Go 1.25.10, with
  downloads disabled; all six migration tests ran in the disposable database.
- Package/release/CI tests: 32 passed, zero failures/skips.
- Helper: 24 focused Rust tests, 13 Swift tests, 11 standalone Rust tests plus
  strict Clippy, and a complete warning-as-error Swift build passed. No helper
  was launched and no permission prompt was opened.
- Workspace formatting and strict all-target Clippy: passed.
- Full Rust workspace: 2,196 passed, zero failed, eight existing ignored tests
  across 99 result blocks. No new ignores or weakened assertions.
- Cross-layer fault harness: passed, including Core process faults, finite IPC,
  native shell, audio backpressure/cancellation, and API checks. Migration
  round trips were independently verified with the disposable database above.
- Optional remote harness: strict all-target Clippy and all four parity tests
  passed, including owner reconnect and foreign event isolation.
- The debug MCP cache contained an older executable. Clearing only exec-mcp
  artifacts and rebuilding restored the current capability-aware executable.
  Real Codex Loop recheck: passed in 12.91 seconds using the source rebuild,
  including native binding, status/history/report, achieved settlement, native
  session close, capability revocation, typed Run page and owned inbox target.
  This uses disposable roots and establishes no OS notification claim.

An initial standalone run failed the existing explicit-submission ACK test.
Its cause remains unexplained; ten bounded serial rechecks of the exact test
and the final complete concurrent standalone verifier passed. The original
failure is retained in local evidence, and ACK production behavior and test
assertions were preserved.

Full packaged native acceptance is still pending: release-signed scheduling
with Console quit, launchd registration, OS display, authenticated warm/cold
click activation, and packaged WKWebView/manual accessibility. Compile, unit,
and protocol checks do not establish those outcomes. This review fix does not
change the user's deferral or claim full P0-P7 native release acceptance.

Tests and this handoff are tracked with the branch. Detailed execution logs are
local evidence; they are not required to understand or rerun the regressions.
