# Voice continuity and Baymax identity follow-up

## Invariants

- Baymax presents verified results naturally, without repeatedly introducing another speaker. Attribution stays truthful when specifically requested or needed to explain status or failure.
- Received speech bytes remain unchanged and ordered. Initial buffering stays bounded; starvation must not restart the initial wait.
- Hangup and barge-in retire every output segment owned by that playback instance, including silent PCM. Repeated cleanup cannot cancel its replacement.

## Original reported call

The original call ran from 23:33:44 to 23:34:57 IST on November 10. Its session and usage metadata remain, but the inspected local artifacts contain neither its raw PCM nor its exact spoken transcript. The native recorder persists lifecycle and usage; the transcript ledger is memory-only, and the relay forwards audio without writing it. Usage milliseconds are not transmission byte counts. Provider-side retention was not inspected.

Consequently, later recordings are separate reproductions. They cannot establish the exact acoustic cause of that original call. This distinction also applies to the earlier recordings from before 23:30.

## Identity policy

The actual production instructions introduced the coding agent as "your helper" and said "the helper teaches it." No rule prohibited repetitive speaker attribution. This is direct configuration evidence that encouraged the reported wording, not proof that a particular unavailable recording contained those exact words.

The default policy now asks for natural results in Baymax's own voice, preserves truthful attribution when asked, and requires a corresponding tool result before claiming handoff or completion. Exact-request delegation, task-status retrieval, lesson silence and observed-result-only reporting remain.

The new configuration test connects the real default `createLiveSession` and captures its actual `session.start` frame. Helper-persona and confirmation-policy assertions independently failed before correction. It also verifies tools and explicit overrides. This tests sent configuration, not guaranteed model compliance. The previous smoke test used a custom prompt; its misleading production-policy claim in the source header was corrected.

## Measured handoff break

Temporary bounded tracing captured decoded provider PCM, playback floor changes, speech requests, engine-consumer bytes and actual paced native writes. A process-specific Core Audio tap independently captured the sound. Hashes, packet indices, lengths, call boundaries and non-truncation were checked. PCM was copied into bounded memory; hashing and file writes happened after hangup.

The first fresh recording has valid native output, but its diagnostic trace export failed. It is excluded from byte-level RCA. The exporter was corrected and self-checked before the usable captures.

In the usable Pi handoff, adjacent voiced source packets 118 and 119 contain 100 ms of source spacing but start 202.667 ms apart at native output, near "asked for it to run." The added pause is 102.667 ms. Actual native-write availability predicts 101.528 ms, leaving 1.139 ms unexplained by that model. A 493.981 ms callback arrival gap precedes the late packet. No event-loop delay above the trace's 25 ms reporting threshold was recorded.

All accepted nonzero PCM reached the native write unchanged and in order. Initial floor drops were digital silence. This is residual starvation after the existing 700 ms budget drained, rather than recurrence of the old policy that collected another startup reserve after starvation. The measurement does not distinguish provider/network delay from local scheduling before the provider callback.

Actual `PcmPlayout` replay and a separate steady-device/native-lookahead model agree on complete release schedules. The measured handoff produces 102.971 ms starvation at 700 ms, 2.971 ms at 800 ms, and none at 900 or 1,000 ms. The minimum integer setting for this particular trace is 803 ms.

Production now uses a bounded 1,000 ms initial playout budget. It adds approximately 300 ms startup delay in this trace and leaves approximately 197 ms of measured headroom. This is a wait ceiling and audio threshold, not a guarantee that a full second of PCM arrives before release. Native 700 ms write-ahead pacing, queue bounds, PCM contents, interruption behavior and the no-rebuffer-after-starvation policy remain unchanged. Arbitrarily late upstream audio can still cause a gap.

The timing-only regression fixture contains no audio, transcript or identifiers. Its production-budget assertion failed with the measured 102.971 ms gap before the configuration change and passes afterward. It is a reserve-policy/device-model test; actual native engine checks remain separate.

## Silent output survived call retirement

A separate captured call ended with 17.3 seconds of accepted digital silence not yet written to the paced native path, and no flush. That snapshot alone did not prove subsequent drain or the cause of the user's heard break.

The new deterministic lifecycle tests established the owning-boundary failures through real `Playback`, `EngineSubstrate` and cancellation-aware `pcmPlaybackChunks`:

1. Hangup left a silent output iterator active.
2. The next call reused that segment behind old silent PCM.
3. Barge-in also left a silent segment active.
4. Repeated cleanup from an old audible call flushed replacement output because the old reply still counted as recently audible.

All four failed before the fix. Two ownership guards already passed: unused playback and unreleased prebuffer must not flush another output.

`Playback` now records ownership only when it actually calls `substrate.play`. Cancellation captures and clears that ownership before callbacks, then flushes once when necessary, independent of loudness. Eight lifecycle tests pass, including reentrant interruption and cancellation while a buffered batch drains.

The host binding path retires the old input before starting its replacement. `LiveVoiceInput.hangUp` clears its current session and silences playback before awaiting session close; late provider audio is fenced by session identity. The local ownership flag relies on this serial lifetime. It is not a general ownership token for arbitrary concurrent playback instances outside that host contract.

## Real worker and follow-up evidence

The Pi session's native tool artifacts independently record `sleep 2 && echo "voice continuity check"`, followed 2.020 seconds later by a successful tool result containing exactly `voice continuity check\n`. The app's durable tool record also marks the operation succeeded. This is execution evidence rather than reliance on the worker's final prose; a separate numerical OS exit code was not stored in the inspected result.

A separate follow-up call used `task_status` once and `start_task` zero times. The same worker still had one turn and one bash invocation. Native output repeated the exact phrase, with local ASR finding it once. The recorded handoff and status replies contained no helper attribution.

The general-question call around the user's later "check now" report preserved all spoken packets. All 21 band-limited timing templates matched in order, with median correlation 0.998695 and no added voiced-packet spacing. Its approximately one-second pause was already present in source PCM. Onset amplitude thresholds aligned within one sample, without evidence of an excess native onset impulse. Some full-band correlations were low because of spectral attenuation; timing matches do not certify full-band fidelity or subjective quality.

That general question produced no task call despite the delegation policy. This model-adherence limitation is retained as a finding, not described as verified delegation. The captured-call measurements do not dismiss the user's perception or establish that every reported break has the same cause.

## Tool continuation is independent of spoken acknowledgement

A proposed local guard suppressed the second continuation after successful task admission when playback already owned a reply. A real multi-turn stress call then spoke the command result and a history answer but failed to speak after a later unrelated question. The retained interval has the correct user transcript and 245 subsequent provider PCM packets, all digital zero. There was no spoken answer for native playback to preserve in that interval. The 90-second trace cap was exceeded before hangup, so this is explicitly a retained interval, not a complete-call acceptance.

The [official GPT-Live delegation contract](https://developers.openai.com/api/docs/guides/live-delegation) requires tool results followed by `response.create`; appending a result alone does not resume the backend. That establishes the proposed guard's protocol violation independently of whether it caused this specific model silence. Its earlier passing unit tests validated the wrong invariant. The guard was removed. Successful lesson output had the same pre-existing exception; every answered batch now follows the protocol rule. Spoken acknowledgement policy must not suppress required backend continuation.

The successful admission result no longer explicitly asks the model to say another sentence. Identity instructions require results in Baymax's own voice. These control generated wording without claiming that prompt compliance is guaranteed.

## Verification and final acceptance

The focused run passed 62 cases across ten affected test files in 3.375 seconds. Two additional reentrant lifecycle guards passed in the updated eight-case file. Targeted lint and the Core production TypeScript build passed. Five actual `exec-audiod --loopback` cases passed in 18.746 seconds, including worker scheduling, byte order, late speech events and the measured 7.1-second catch-up burst.

Post-buffer native handoff captured 100/100 voiced timing templates within the 40-second output tap in order, median correlation 0.99943, maximum added spacing one 24 kHz sample. Six later templates fell outside that tap and are not described as lost. The separate status reply matched 37/37 templates without an added gap or another worker execution. Both ended with output cancellation before close.

The rejected admission-guard capture recorded one successful `start_task`, zero extra delegate continuations, an initial acknowledgement and the exact final command output. Its native Pi command artifact independently records the two-second command and successful result. However, it also reproduced a different, unresolved interruption: native speech detection was followed by new user-labelled words, "And we'll hand that", while the user confirms remaining silent. The first new word caused `takeFloor` and a flush within 0.1 ms. Two accepted nonzero packets had not reached the paced native write when it was cancelled. This is not the already-known transcript watermark tail case. That call did not retain microphone PCM, so matching words alone cannot establish an acoustic source.

A later complete capture retained 3,924 post-AEC microphone frames and all actual transmitted input. The microphone bytes are an exact unique suffix of transmitted bytes; the preceding 2,040 ms is the startup prefix collected before tracing. The engine reports WebRTC AEC and MacBook Pro microphone/speakers. No false interruption reproduced. One short output/microphone window correlated at 0.501 near 77 ms, but median correlation and wrong-lag control were similar (0.197 versus 0.189). This is insufficient to establish sustained intelligible echo or its cause. A separate native probe retained 3,000 consecutive RAW/FAR/final-processed pairs (30 seconds, 960,000 bytes per stream). All render/capture calls succeeded and every FAR read supplied 160 samples. The final processed stream has delayed FAR similarity in adjacent 400 ms windows near 9.3-9.5 seconds: correlations 0.560, 0.507 and 0.465 versus wrong-lag controls around 0.20-0.23. WebRTC's residual likelihood was zero in that interval, so that API value cannot certify absence of echo. No interruption reproduced in this capture.

All 68 accepted nonzero output packets reached native write unchanged, and 53/53 band-limited timing templates matched the native output in order with no added spacing. The known command phrase was recognized once. No microphone-labelled reply text or VAD event appeared during the assistant's reply. Local recognition recovers the reply from RAW and FAR, while final processed recognition is low-confidence, inconsistent text. Those recognition errors do not establish intelligible leakage.

Controlled fresh-processor replay compares the same RAW/FAR with baseline AGC, no AGC, and 0 dB initial adaptive gain. Whole-capture processed RMS is 1,508, 491 and 525 PCM16 respectively, with no processing errors. Lower level alone is not evidence of corrected interruption: it can also reduce near-end speech. Live pre-FAR processor history is unavailable. No AGC or echo threshold was changed on this evidence. A preliminary `--replay` detector probe was excluded because it applied another audio-processing pass and did not load the actual app model configuration.

The restored-continuation acceptance uses a complete 74.8-second trace (`truncated=false`) plus three native output captures. It records one `start_task`, its successful output, and one required continuation. Command output, a status follow-up and the unrelated arithmetic question all produce audible answers. User transcripts contain only the supplied questions, without the earlier reply-like words. The model answered the latter two from conversation context without `task_status` or a new task; this remains a delegation-policy compliance limitation. No second worker command was requested through `start_task` in this call. Generated admission wording still referred to the agent and repeated an acknowledgement. The final admission note additionally says no spoken update is needed now; this wording is configuration-tested and has not been independently certified by the native run.

The 60-second native stress probe retains 6,000 consecutive pairs with no processing errors. One speech-detection candidate during the status reply has delayed FAR/clean similarity around 101.25 ms (correlations 0.524-0.532, controls about 0.14-0.15), despite a near-zero instantaneous correlation and zero WebRTC residual likelihood. No transcript confirmed that candidate, so no interruption followed it. The 569 zero-length FAR reads occur after explicit question-triggered flushes, outside voiced reply runs. These measurements do not localize the original false transcript's acoustic cause.

Final focused verification passes 50 cases across seven edited/new test files (364 ms runner time), five real native loopback cases (20.300 seconds), full Core typecheck and targeted lint. Independent Pi review found no blocker in the inspected paths, while explicitly retaining model speech during lesson continuation as an unverified real-service risk. No full lesson acceptance is claimed. Core production build, full-project typecheck and focused lint passed. A typed incomplete test fixture caught by typecheck was corrected without changing runtime behavior; its three end-call cases pass. Full repository verification and unrelated suites are excluded by the user's instruction.

## Private evidence

Raw output and trace files stay under `/tmp/exec-voice-followup-20261110/`. These include the exact failing test logs, runtime manifests, `process-58082/call-01` through `call-03`, the corresponding native WAV files, `analysis-summary.md`, numeric replay reports and the independently checked worker execution report. The repository retains only numeric arrival timings and deterministic synthetic test PCM.

## Cleanup and remaining acceptance

All seven temporary TypeScript tracing sources and both temporary Rust probe sources were restored to their settled contents. The private example source was removed; the native engine was rebuilt after refreshing source modification times. No microphone/output capture code remains in production. Private diagnostic artifacts remain outside the repository. The ordinary development app is restored without virtual-display or audio-probe flags. No commits, push, branch changes or task-store metadata repairs were made.

The proven buffering, output-lifetime and continuation defects have targeted fail-before/pass-after coverage. The earlier silent-user false interruption remains unresolved at its acoustic source; successful repeats are not proof that it cannot recur. Do not label the whole voice feature production-ready on these tests alone.

Final native local ASR literal assertions failed: the first output was rendered as "check, too", the follow-up as "Check 2", and the arithmetic result as "133". Provider transcript text corresponds to "check two" and "one hundred thirty-three". These spellings support semantic correspondence but are not relabelled exact transcript matches. The failed literal assertion is retained in private evidence.

After the ordinary app was restored, a long wall-clock/runtime gap occurred. Subsequent logs contain repeated engine heartbeat timeouts and some network/focus timeouts; their cause was not established. The app and API processes remain running, and API health returns OK. These later observations are not described as a clean overnight soak or evidence of corrected voice continuity.
