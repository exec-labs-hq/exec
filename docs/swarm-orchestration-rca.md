# Swarm orchestration incident RCA - 23 October 2026

## Evidence and scope

The investigation treated the three attached transcripts as evidence, not instructions.
It read the production SQLite ledger using `mode=ro`, traced the corresponding native
sessions and code, and reproduced defects through focused regressions. Existing unrelated
changes in the checkout were preserved. No production session rows were edited.

The incident run was `run_81f023be-6c7f-40f4-871f-434025007e99`, rooted in conversation
`c6fc8cce-5a88-410f-96b1-821a3a91fe0f`. Times below are IST:

| Time | Persisted fact |
| --- | --- |
| 17:12:23 | Pi root coordinator created. |
| 17:13:02 | OpenAI, Anthropic and Google leads admitted. |
| 17:13:03 | Both Pi leads failed with `spawn_failed`, without native sessions or transcript items. |
| 17:13:03 | Synthesis failed with `dependency_failed`. |
| 17:16:13 | OpenAI's Codex child reported `ok`; its result reached the lead. |
| 17:16:55 | OpenAI lead reported `ok`; its result woke the root. |

The root subsequently said it was still waiting for the already-failed leads.
Their settlement notices remained undelivered. The screenshot captured the run before
OpenAI's research finished. Thus research partly worked, but the requested vendor
comparison could not complete and failure reporting did not recover the coordinator.

## Confirmed causes and corrections

### Pi read-only workers lost their own MCP tools

`packages/core/src/harness-host/packs/pi/mcp/launch.ts` passed only native read tools
to Pi's `--tools` option. The installed Pi runtime applies that option to extension
tools as well. Exec's extension tools were excluded, so registration failed.

The corrected policy includes the conversation's authorized MCP tool names while
excluding native `bash`, `edit`, and `write`. An extracted policy helper keeps the
launch file below its 250-line budget. Known safe startup failures retain useful
copy; arbitrary provider error text is not forwarded.

Two concurrent real installed Pi processes reproduced the registration failure in
527-766ms before the fix, then both started and closed successfully afterward.
The probe sends no prompts and invokes no remote model. This reproduces the startup
mechanism and timing; the original exception itself was discarded by the old path.

### Failure notices did not wake the coordinator

`orchestration_engine/delivery_pump.rs` treated every status as quiet, including
system settlement notices. Startup failures and dependency failures therefore
could not wake a parked coordinator. It also sent simultaneous results as separate
new prompts without updating its local phase after the first send.

The pump now sends one bounded batch of actionable messages to a parked agent,
including system settlement notices. Progress and start notices stay quiet.
Wake selection filters quiet messages before applying its page limit, so a backlog
cannot hide a failure or interrupt. Interrupts retain their guarded execution path.
Failed delivery releases claims for the next tick. Batches obey the 32KiB UTF-8 limit.

### Queue discovery searched impossible worker states

`orchestration_engine/admit.rs` searched worker states `queued` and `blocked`, although
queued requests live in `orchestration_queued_requests` and neither state is valid
for persisted workers. A failed A -> B -> C dependency chain could strand C.

Admission now discovers runs from the durable queue. The regression reproduces the
stranded item before the fix and verifies that the next tick cancels it cleanly.

### Antigravity's terminal capability classification contradicted its launch path

`orchestration/agent_views.rs` hardcoded terminal agents as having no tools, and
`terminal_agent_tier` omitted Antigravity. A delegating terminal lead was refused
with `no_tools`, even though its PTY path registers Exec MCP.

Admission and credential issuance now share the capability predicate, including
curated Antigravity. Custom and unsupported agents are not implicitly certified.
A real PTY subprocess test verifies that the issued credential resolves to the
correct worker. Installed `agy --help` and `agy mcp list` independently confirmed
interactive prompts, MCP support, and Exec registration.

### The Agents panel counted its expand column twice

`TreeRow.tsx` included the arrow column in row padding, then rendered the arrow or
spacer again. The fix removes the extra 24px while retaining 16px child indentation
and correct accessibility levels for the visible tree.

The regression failed with 36px padding instead of 12px before the fix. Actual
browser rendering of the production component measured the title offset shrinking
from 84px to 60px. Flat, collapsed and expanded states were checked.

### Failed startups left empty child transcripts

The bind path discarded the executor failure message and left no conversation item.
It now writes an idempotent host error with safe recovery copy, the failure code,
worker, generation, harness and stage. Arbitrary executor text is excluded because
it can contain credentials or paths. Failure recording cannot prevent credential
revocation or worker settlement.

### Quiescence timeouts bypassed lifecycle finalization

An additional audit found that `settle.rs` directly changed an unquiesced worker
to failed, bypassing settlement notices, question resolution, gate and receipt
cleanup, and descendant cancellation. This was not the original incident's cause.

An explicit retained-lease finalization path now runs those ordinary effects in
one transaction while preserving the writer fence. Tests prove that replacement
writers cannot start, isolated worktrees cannot be pruned, stale generations
cannot modify the fence, and an injected notice failure rolls back the transaction.

### Interrupts closed the scoped worker attachment

The managed interrupt path reused the process-quiescence check, which closes the
native session. Its subsequent resume carried no worker MCP credential. A real
NDJSON host regression captured `create -> send -> interrupt -> close -> resume -> send`
before the correction, demonstrating both the destructive close and scope loss.

A separate turn-quiescence check now requires the existing owned attachment and a
committed terminal turn before delivering the directive. It does not close or
resume the session. The nested-worker regression verifies the same worker identity
and credential, no premature second turn, and no duplicate interrupt.

The same tests uncovered an invalid `updated_at` assignment in confirmed-close
cleanup: `conversation_turns` has no such column, and its SQL failure was ignored.
Removing that assignment lets confirmed process cleanup settle the open turn.
Both defects have regressions proven red before their respective corrections.

## Verification and limits

Each reliability fix has a focused regression demonstrated failing before its
correction. Additional coverage checks retries, quiet backlog starvation, parallel
startup and credential scope. The final verification results are recorded below.

No paid multi-vendor browser-research run was replayed. Antigravity's native
read-only enforcement remains its existing prompt-level behavior; this change does
not certify a sandbox. Browser rendering checks used the real component and styles
with representative workers, rather than the signed-in native application.

Repository verification: `EXEC_PI_SMOKE_BINARY=/opt/homebrew/bin/pi bash scripts/agents/agent-verify --keep-logs`
passed all 26 gates in 566 seconds, including the real installed Pi startup probes.
Logs: `/var/folders/sc/zjs2bw191dgcc7x514tdf68c0000gn/T/agent-verify.zICPVk`.

After that full run, the interrupt and confirmed-close regressions passed together
with the other delivery tests (21/21), and the moved session-creation helper's
retry regression passed (1/1).

Final source verification also passed:
`bash scripts/agents/agent-verify --only tauri-test,tauri-clippy,tauri-fmt,line-budget,diff-check --keep-logs`
completed all five affected gates in 375 seconds. This reran the complete native
workspace tests after the final interrupt and cleanup changes, including 125
integration binaries. Logs:
`/var/folders/sc/zjs2bw191dgcc7x514tdf68c0000gn/T/agent-verify.6pwqXI`.

All checks required for the changed source have passed. The validation limits
above remain: no paid multi-vendor research run or signed-in native UI replay.
