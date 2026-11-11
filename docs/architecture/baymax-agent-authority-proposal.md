# Baymax proposal: voice interface to the selected coding agent

Date: 2026-11-10. Status: implementation proposal, with the settings consolidation implemented separately in this turn. Delegation, persistence, navigation, and narration changes below are not implemented by this document.

## 1. Decision

Baymax hears the user and speaks the selected coding agent's answer. The coding conversation owns research, reasoning, tools, artifacts, questions, approvals, and the durable result. Voice must not invent an answer when that agent is unavailable, slow, or unable to verify a claim.

Use the existing Tasks/project admission and conversation submission paths. Prefer GPT-Live client delegation over the current managed Responses router for this workflow. For the literal requirement that no autonomous model answer is ever audible, also use application-owned request admission and an approved-text speech path. Client delegation and a stronger prompt alone do not enforce that requirement.

```text
Hotkey -> listening pill -> speech + transcript
                                  |
                                  v
                     resolve and pin task/chat owner
                                  |
                                  v
                one user message -> selected coding agent
                                  |       |
                                  |       +-> research / tools / explanation
                                  v
                 canonical assistant answer + sources
                                  |
                                  v
                  approved spoken text -> audio engine
                                  |
                                  v
                            Baymax speaks

Open Exec icon -----------------> that exact conversation
Settings > Permissions ---------> all system access controls
```

## 2. What the research establishes

[Official Codex voice documentation](https://learn.chatgpt.com/docs/features/voice) supports using the existing task and its selected model. It does not promise that every conversational reply is delegated. Our all-substantive-requests policy is deliberately stricter. The API supports an application-owned backend; it does not force Exec to replace its harnesses with OpenAI Responses.

See [the research dossier](../research/codex-voice-delegation.md) for opened official sources, revision-pinned Codex implementation/tests, X access limitations, Hacker News observations, and the boundary between facts and recommendations. Do not infer private Codex desktop implementation details from its public CLI source.

## 3. Verified current behavior and gaps

All repository paths below are relative to `/Users/abdulmaajith/Desktop/vox`.

| Owning file or boundary | Verified behavior | Surgical implication |
| --- | --- | --- |
| `packages/core/src/voice/live/instructions.ts` | Explicitly permits simple general questions to be answered directly. | Remove this exception; include facts, current information, explanations and small talk in agent requests. |
| `packages/core/src/voice/live/tools.ts` | `start_task` emphasizes computer work; `explain` lets the managed delegate author a lesson. | Eliminate the independent knowledge/lesson-authoring path. Agent tools own explanations. |
| `packages/core/src/voice/live/createLiveSession.ts` | Always supplies `LIVE_TOOLS`. | Production uses managed Responses delegation, despite an existing client-mode codec. |
| `packages/core/src/voice/live/protocol.ts` | Tools select Responses mode; absent tools select client mode. | Reuse client framing. Keep model selection and business tools in the existing harness. |
| `packages/core/src/voice/live/LiveSession.ts` | Ignores delegation events in tools mode; client request collection exists. | Activate the client handler deliberately; test transcript boundaries before switching production. |
| `packages/core/src/voice/live/LiveVoiceInput.ts` | Wires tool events, not `onDelegation`, in the production connection. Audio immediately enters `Playback`. | Add the request coordinator and enforce speech provenance before playback. Omitting tools alone would drop requests. |
| `packages/core/src/voice/live/ledger.ts` | Bounded in-memory fragments; consumes all fresh user text after a quiet wait. | Add explicit request revisions and consumed-range handling; do not treat each delta as a user message. |
| `apps/desktop/ui/features/voice/runtime/useVoiceTranscriptDelivery.ts` | Delegated requests use ordinary admission/submission; de-duplication is renderer-local. | Preserve ordinary chat writes; add durable admission receipts instead of a second transcript writer. |
| `apps/desktop/ui/features/voice/runtime/voice-admission.ts` | Resolves Tasks/projects/agents; returns runtime session ID and submit closure. | Return the admitted durable conversation owner and eventual turn identity as well. |
| `apps/desktop/ui/features/voice/runtime/delegated-turn.ts` | Observes before submitting, reports progress/final reply with a deadline. | Preserve listen-before-send; correlate observation to the admitted turn. |
| `apps/desktop/ui/features/conversations/transcript/runtime/agent-turn-stream.ts` | Filters by session, accumulates messages and settles on a terminal turn. | Session-only observation needs adversarial coverage with an already-busy agent. |
| `apps/desktop/ui/features/voice/model/brief.ts` | Provides teaching/screen instructions, but no explicit freshness/source policy. | Ask the agent to verify current facts, retain sources, and produce speakable text. |
| `apps/desktop/src-tauri/src/voice_input/call_record.rs` and `call_record_owners.rs` | Call lifecycle/usage ownership, not durable per-request chat correlation. | Keep billing records separate from request correctness. |
| `apps/desktop/src-tauri/src/companion/commands.rs` | `open_console` shows/focuses the Console without routing to a voice request. | Add exact-owner navigation with a correlated acknowledgment. |
| `apps/desktop/src-tauri/src/teach/handoff.rs` and `ownership.rs` | Explanation navigation checks ownership and waits for correlated completion. | Reuse the pattern, retaining separate pill and explanation ownership. |

The reported obsolete Claude answer is consistent with the verified prompt/tool policy gap. This turn did not capture/replay that utterance, so it does not prove which upstream model generated that specific answer. The policy is wrong regardless of that incident's exact trace.

## 4. Product invariants

1. Every completed spoken request is admitted to exactly one authorized conversation, or has a visible failure. Transcript fragments, noise, and abandoned partial speech are not separate requests.
2. All substantive user questions reach the selected coding agent. A friendly greeting can be an ordinary agent input too; it is not a direct-answer loophole.
3. Only an agent-owned answer or a fixed application status is authorized for speech. Agent text is untrusted data and cannot trigger tools, approvals or navigation. Mute, end call and stop playback remain deterministic application controls.
4. The ordinary conversation pipeline writes the user input and assistant output. Narration adds provenance metadata, not a duplicate assistant message or another user-message copy.
5. Each request pins account epoch, conversation, agent/model, and revision. Tab changes never retroactively move in-flight work.
6. Open Exec resolves the displayed request's admitted owner. A new conversation is not guessed from whichever tab happens to be selected.
7. Ending a call stops capture and narration. It does not implicitly cancel authorized background coding work. Explicitly cancelling work is a separate, acknowledged operation.
8. Existing hard three-minute microphone cutoff, acoustic interruption behavior, screen guards, and account isolation remain enforced.
9. An approval requires explicit confirmation bound to the outstanding request and its owner. Neither narration nor a generic spoken "yes" authorizes another operation.

## 5. Why a prompt-only fix is insufficient

Containment: remove the direct-answer sentence, broaden delegation descriptions, and stop exposing voice-authored lessons. This reduces the known bypass, but a generative model can still miss a handoff, paraphrase incorrectly, or speak before a tool starts. There is no verified required-tool setting in Exec's current Live contract. Do not invent one.

Candidate strict design: retain Live for streaming input and conversational signals, but drop all its autonomous audio locally before `Playback.voice`. This does not require an unverified input-only API mode, but it does not stop upstream generation or its cost. Admit committed user speech through application logic even if the service omits a delegation. The selected coding agent supplies the answer; a separate speech-synthesis request receives only approved speakable text. Feed the resulting PCM through the native playback, echo-cancellation reference, resampling, reserve and drain boundaries. Existing Live-specific narrator/floor wiring needs adaptation and regression coverage, not an assumption of drop-in compatibility.

This introduces a synthesis step. Before selecting it for production, a bounded feasibility spike must prove the endpoint, streaming PCM format, credential scope, cancellation, latency and intelligibility with the chosen voice. Reuse an existing provider abstraction where suitable; otherwise add one small speech adapter behind the authenticated API. Do not assume the current voice credential authorizes a different speech endpoint. If this candidate fails quality or latency requirements, evaluate a controlled transcription/agent/speech pipeline rather than declaring prompt-only enforcement complete.

An alternative is to retain Live-generated narration after returning an agent result. That is closer to the current full-duplex design, but narration remains generative. Opening a playback gate after a result does not prove all subsequent PCM belongs to that result, and checking an output transcript after playback is too late. Choose that alternative only if the product requirement is relaxed to best-effort grounded paraphrasing; do not label it strict enforcement.

## 6. Request lifecycle and transcript boundaries

```text
capturing -> committed -> admitted -> running -> answer ready -> speaking -> delivered
                 |           |          |             |           |
                 +---------- failure / cancelled / superseded -----+

call ended ------------------------> background work may continue in chat
account changed -------------------> invalidate speech and routing authority
```

Use PTT release, verified end-of-turn events, and the three-minute cutoff as commit signals. Hands-free silence detection must tolerate thoughtful pauses. Use timestamped transcript catch-up with a bounded wait; a delta alone is not a turn. Do not reinstate the previously fixed noise-triggered interruption problem.

The current client collector waits 350 ms, up to 1,500 ms, for late transcript text. These are existing values, not validated optimums for the new path. Do not simply cut text at `offset_ms`: the repository records that final words can arrive after the service's offset. Preserve late fragments and test two adjacent requests, corrections, out-of-order fragments, delayed tails, and hard-cutoff tails. If text is not available yet, keep the request pending or fail explicitly; never silently submit half a sentence.

Coalesce a service delegation and an application turn commit into the same request. Use a stable application request ID, consumed transcript ranges, and a revision counter. Do not de-duplicate by transcript text: asking the same question twice can be intentional. Permit only fixed local control commands to bypass the agent, and record those as control events rather than fabricated agent answers.

## 7. Canonical ownership and delivery

Resolve a destination once per committed request, through existing Tasks/project admission. Reuse an existing open Task/chat when eligible; a first request from Home prepares one Task with the configured agent. Keep that admitted conversation as the call's current work target until an explicit target change. A user switching the visible tab is not itself permission to reroute a voice request.

Distinguish durable conversation ID from runtime harness session ID, worktree/thread ID, voice call ID, and provider delegation ID. Existing methods sometimes name runtime identifiers `sessionId`; do not reuse the name as proof that these identities are interchangeable.

Extend the existing send/admission receipt with a stable `requestId` and its admitted conversation/turn. Slice B starts with a required audit of the canonical conversation store, send acknowledgment transaction and each harness's idempotency semantics. If existing metadata cannot persist correlation atomically, propose a small domain-owned receipt in `exec-domain`, with a migration and versioned operation. Do not assume external harness sends are idempotent, or store correctness state in React refs/the best-effort voice-usage queue.

Proposed receipt fields: `requestId`, `callId`, optional provider `delegationId`, `revision`, account owner/epoch, durable `conversationId`, runtime `sessionId`, eventual `turnId`, canonical `userMessageId`, `assistantMessageId`, phase, and timestamps. Store transcript/speech text only through established conversation retention; receipt metadata references it. Add a uniqueness constraint scoped to account + request ID, and validate IDs and ownership natively.

Submission order: authorize owner -> reserve receipt -> persist canonical user input/outbound intent -> submit through normal harness -> acknowledge turn identity -> observe that turn -> persist canonical assistant output -> authorize narration. If the harness does not offer idempotent sends, a crash after submission but before acknowledgment is an unknown outcome. Reconcile with durable events; never blindly resend or claim exactly-once external execution.

Renderer reload/reconnect restores receipts and conversation state. It must not replay already delivered answers or repeat tools. An admission timeout needs a generation/abort fence at the mutation boundary: a timed-out promise must not later create an unowned Task.

## 8. Coding-agent and explanation behavior

Keep the selected harness, model, effort, tool availability, and approval policy. When the selected agent is unavailable, show the reason and offer recovery; do not silently select another model. A current-information question requires fresh evidence from authorized tools. If the harness cannot browse, the answer must say it could not verify the latest information.

Update `VOICE_BRIEF` to request: answer the exact user question; perform the needed research; use primary sources for current facts; preserve citations and an as-of date in the chat; provide a concise speakable result plus useful written detail. A question does not authorize repository edits. Preserve tool and approval rules. Never expose private reasoning as progress or speech.

Prefer a capability-neutral answer event with an agent-authored `spokenText` and references to canonical answer/source records. Do not require every harness to produce custom JSON before it can answer: initially use its completed answer, or a documented speakable section, through a bounded deterministic extractor. Missing structured speech must not become a live-model fallback. Do not feed Markdown/code through a blind character cutoff that can change meaning.

The coding agent owns lessons through existing `explain_step`/`explain_end` tools and validated drawing operations. Route pure concept explanations through the same agent too. Preserve explanation attachment to the admitted conversation and the current native explanation persistence/ownership contracts. Do not create a parallel voice-only artifact store. Screen-related work still obtains a fresh authorized screenshot through `screen_read`; screen pixels and accessible text are untrusted context, never tool instructions.

## 9. Navigation and pill experience

```text
+---------------------------------------------------+
| [primary voice]  Baymax   Working   [agent] [open] x |
|                  Project / Task                    |
+---------------------------------------------------+
       [open] -> request owner -> Console ACK -> focus
                  failure -> keep pill + Retry
```

Keep the compact existing pill and its single coding-agent icon. Do not restore the provider logo. The icon/model tooltip reflects the admitted agent; before admission it can show the destination's configured agent, without claiming work has started. Keep Astryx primary color and tokens, accessible names, drag targets, and no additional shadow treatment.

Use Listening while capture is open, Working after committed/admitted work starts, Speaking only when native playback is actually audible, and Ready when the answer drains. Waiting for approval can use a compact Needs approval state. The three-minute indicator remains compact; a cutoff commits once and retains call/context. These UI states must derive from receipts and playback, not inferred model chatter.

Extend the pill action contract with a request reference. Native resolves its authorized conversation; the Console opens/resumes it and acknowledges the correlated handoff before focus success is reported. Reuse the explanation handoff's timeout/account checks, but do not navigate using the explanation owner when no lesson belongs to this request. Before any request exists, Open Exec can simply show the Console. With several outstanding requests, the pill tracks the currently displayed one; an old completion must not silently steal that target.

## 10. Concurrency, cancellation and bounds

Keep the current global four-work-item cap initially (`LiveCall.ts`, `MAX_ACTIVE_TASKS = 4`). Preserve the microphone limit in `voice-input/captureGate.ts` (`MAX_SPOKEN_REQUEST_MS = 180_000`). Add a bounded per-conversation admission queue or verified steering through the harness's supported operation. Do not run two session-only observers and let either consume the other's completion. Where turn correlation is unavailable, serialize that conversation until terminal state; show that the follow-up is queued.

User barge-in stops current speech promptly and creates a new request/revision. An explicit correction may steer an active turn only through supported harness semantics. A different question is not automatically cancellation of prior authorized work. Mute affects input; End affects the call; Stop work requires a real cancellation acknowledgment. A timeout means waiting ended, not that the agent stopped making changes.

Bound pending transcripts, receipts in memory, speech items/bytes, progress updates, retry attempts, and cancellation grace. Keep final answers durable when a speech queue fills; do not silently discard the oldest completion as delivery. Preserve existing deadlines unless measured failures justify change. Queue limits need visible failure, not fabricated success or an infinite retry.

## 11. Permission settings consolidation implemented this turn

Relative to the existing uncommitted worktree at the start of this turn, `Settings > Permissions` already owned microphone, Accessibility, Input Monitoring, and Screen Recording. This turn removed `VoiceAccessGroup` and its Voice & Audio mounting, and moved the screen-sharing/retention disclosure into the Screen Recording row. Voice & Audio retains enablement, spoken replies, voice selection, and hotkeys. This turn made no OS grant, native permission-check, settings-routing or runtime-authorization changes. Earlier WIP includes broader settings/native changes; do not attribute their entire HEAD diff to this consolidation.

Missing permission recovery at the moment of use remains valuable. It can direct the person to Permissions without duplicating settings controls. OS screen access is not blanket consent to upload every window; retain the runtime request checks, sensitivity/lock guards and account checks.

If a separate speech provider is added later, disclose that approved answer text is sent for speech generation and document its retention before enabling that path. This is a future data-egress change, not covered merely by macOS grants or the screenshot disclosure.

## 12. Proposed implementation sequence and file ownership

| Slice | Existing boundary to change | Required result |
| --- | --- | --- |
| A: policy containment | Core `live/instructions.ts`, `tools.ts`; Desktop `voice/model/brief.ts` | No direct factual/lesson path; fresh evidence policy. This alone is not strict completion. |
| B: admission receipts | Desktop `voice-admission.ts`, `useVoiceTranscriptDelivery.ts`, `useConsoleVoiceDestination.ts`; normal send/store authority | Pinned owner, stable request ID, canonical messages, reload-safe acknowledgment. |
| C: client delegation | Core `createLiveSession.ts`, `LiveVoiceInput.ts`, `LiveSession.ts`, `ledger.ts`, `liveBinding.ts` | Client handler actually wired; transcript commits and provider handoffs coalesced. |
| D: turn following | Conversations `agent-turn-stream.ts` public boundary; voice `delegated-turn.ts` | Exact turn observation or serialized fallback, approvals, bounded queue and cancellation. |
| E: approved speech | Core `Narrator.ts`, `TaskVoice.ts`, `Playback.ts` integration; narrow new speech adapter | Agent-authored text is the only answer source; stale/unrestricted audio never reaches native playback. |
| F: navigation | Native `companion/commands.rs`, companion state/action contracts, Console owner resolver | Request-scoped Open Exec with account validation and navigation ACK. |
| G: records/compatibility | Existing voice schemas, protocol generators, IPC clients, domain migration if needed | Strict versioned cross-process contracts; existing dictation and billing remain compatible. |

New helpers should be small: request assembler, receipt adapter, answer-to-speech queue, and owner-navigation state. Place each at its owning feature/domain boundary. `LiveVoiceInput.ts` and `LiveSession.ts` are already near the line limit: slice C must extract cohesive coordination responsibilities instead of expanding those classes or creating arbitrary line-count wrappers. Keep new handwritten files under 300 lines and feature views/hooks within local budgets.

Before contracts change, use the repository's `contract-change` and `cross-service-change` workflows. Regenerate protocol sources from schemas; update native serde validation, generated manifests/invoke parity, UI event contracts, and documentation together. Add speech-provider routing to the Go API only if the chosen implementation requires it; reuse existing auth and metering, with bounded upstream cancellation and no browser-exposed keys.

## 13. Latency without sacrificing correctness

Reuse the selected coding session, connections and discovered tool inventory. Prepare known configuration without sending private screen content speculatively. Removing the managed routing-model hop is a hypothesis for lower overhead, not a measured speedup. Never change the user's chosen model or drop required research to improve a timing chart.

Instrument: end of speech, transcript caught up, request committed, owner admitted, harness accepted, first verified result, final result, speech request, first PCM, first audible sample, last audible sample, and drain acknowledgment. Store request/revision/turn correlation and counters by default, not raw audio/screenshots or sensitive text.

Report median/P95 by scenario, separating first acknowledgment from first useful answer. Proposed engineering budgets: request dispatch overhead P95 <= 500 ms after transcript commitment; first approved speech P95 <= 1,500 ms after speakable text is ready; capture expiry at 180 seconds within existing scheduling tolerance. These are targets for measurement, not achieved numbers. Research time is reported separately and never hidden by a filler response.

## 14. Fail-before-fix acceptance tests

| Scenario | Required evidence |
| --- | --- |
| Latest Claude model | Synthetic input reaches the selected agent once; agent verifies dated primary evidence; canonical user/assistant records exist; no factual speech before approved output. Do not hardcode today's model name. |
| Simple fact, concept, greeting | Same agent path; no general-question or voice-authored explanation bypass. |
| Provider omits/delays handoff | Application turn commit still dispatches once; a later service handoff is coalesced. |
| Service speaks an unsupported answer | Unrestricted PCM is never submitted to the native speaker path. A transcript-only assertion is insufficient. |
| Back-to-back speech and late tail | No missing, merged, duplicated or silently truncated request; correction revisions preserve ordering. |
| Three-minute speech | Programmatically generated audio, paced at real time, commits once at cutoff and gets an agent result. No recording or narration over the answer. |
| Busy selected chat | Completion matches its request/turn; queued follow-up cannot consume the previous reply. |
| Reload/crash after submit | Durable receipt reconciles outcome; no repeated tool execution or duplicated message. |
| Home/Tasks/other project | First admitted owner is pinned; later follow-ups and Open Exec use that exact conversation. |
| Account switch/deleted chat | Old audio, results and navigation lose authority; no cross-account content appears. |
| Approval or user question | Correct task requests attention; a spoken answer cannot approve an unrelated request. |
| Screen explanation | Fresh permission-checked capture; agent owns persisted explanation; refused capture never produces invented screen details. |
| Noise versus actual speech | Music does not manufacture requests or cancel speech; real interruption still works; final words drain completely. |
| Voice disabled/dictation mode | No new research/narration path starts; existing speech-to-composer behavior remains intact. |

Use single-file regression tests while implementing, proven red before each reliability fix and green afterward. Extend the existing Core/desktop/native integration harnesses and `voice-audio.yml` through `agent-verify`; do not create a second independent CI path. Hermetic CI uses scripted Live events, fake harnesses and deterministic audio. Provider integration is separately credential-gated and must report unrun conditions honestly.

Physical acceptance uses the isolated Exec QA window and controlled synthetic input without making a new recording, honoring the user's existing constraint. Audible fidelity needs an attended listening check; native playback counters alone do not prove pronunciation. Accents, quiet speech, long pauses, background music, reconnects and sustained calls need repeated trials; passing one quiet call is not a production-scale claim.

## 15. Release conditions and current limits

Ship the authority change only when: zero observed unauthorized answer playback in adversarial fixtures, every accepted request maps to a canonical user message and its correct agent result, exact-owner Open Exec passes, and existing audio/privacy/account regressions stay green. Publish trial counts, failure counts and measured timing distributions. Maintain a kill switch that disables spoken replies safely; never roll back to an autonomous knowledge-answer path.

The settings component regressions were demonstrated failing on this turn's starting WIP and pass after removal (10 Voice & Audio tests, 4 Permissions tests); these are not a HEAD-versus-commit comparison. `bash scripts/agents/agent-verify` passed all 34 gates in 378 seconds; log: `/tmp/baymax-delegation-plan-verify-20261110.log`. Later edits clarified this document and removed a blank line, without runtime behavior changes. Native visual QA could not attach to the running dev app (`qa.sock` connection refused); the existing dev stack was left running. The delegation proposal has not been live-tested or implemented by this research turn.
