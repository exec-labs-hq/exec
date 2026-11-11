# Voice pill and Pi delegation RCA - 2026-11-10

## Scope and evidence standard

Investigated the supplied 4.55-second pill recording, repeated picker interactions, native window lifecycle, and real signed-in voice calls using Pi with Claude Sonnet 5.5. The supplied recording contains video only. Audio conclusions below come from separate captured test calls, provider PCM, engine-ingress PCM, and a process-scoped native output tap.

Existing uncommitted work was treated as the baseline. No commit or push was made. Full repository verification was explicitly excluded by the user; only affected tests and focused checks were run.

## Findings and corrections

### 1. Floating tooltips obscure the pill

The recording repeatedly shows the model tooltip covering the call controls. The floating window is only 360 by 64 logical points; its tooltip cannot fit above the 48-point pill. Dispatching the same hover event in the actual WebKit companion window reproduced the overlay.

Floating controls now disable these custom hover overlays. Inline controls retain their tooltips. Accessible names and the picker contents still identify the agent, model, effort, and actions.

The new `VoicePillHints.test.tsx` failed before this correction and passes afterward. It exercises hover behavior, rather than checking implementation strings.

### 2. Closing a menu could crash the native app

The macOS crash report captured at 19:31:28.8904 IST reports `EXC_BREAKPOINT/SIGTRAP` and “Must only be used from the main thread.” Its faulting thread is thread 11. The stack runs through `NSWindow._setFrameCommon`, `companion::frame::mac::set`, `menu::resize`, `window::hide`, and the asynchronous `companion_sync` command.

The complete menu resize transaction now runs on the main thread: reading geometry, recording its offset, setting the frame atomically, and renewing the dismissal watcher. Raw Cocoa access also requires a `MainThreadMarker` before obtaining the native window.

The caller waits at most two seconds. An expired transaction that is still queued changes neither the window nor its stored offset. A transaction already executing finishes coherently before the next main-thread transaction reads geometry. Native errors restore the previous offset.

Thread-affinity and offset-rollback regressions were demonstrated before their fixes. Focused tests cover direct main-thread execution, worker dispatch, expiry, late callbacks, failure, consecutive transactions, and above/below geometry. The real app also survived ending a call with Tasks open, the original crashing path.

### 3. Worker results could compete with unfinished speech

The UI Speaking badge rests after 600 ms without loud audio. That is shorter than pauses inside real replies. Worker commentary previously treated that UI rest as permission to speak, even though the reply had not reached the existing 1.5-second quiet boundary.

Playback now exposes reply ownership separately from the UI badge and queued PCM. Spoken worker updates and narration reserve that ownership before requesting speech. The reservation transfers to buffered/audible audio and its final quiet period, or expires after eight seconds if no speech starts. Interruption and hangup cancel it.

Delegate continuations also reserve ownership before `response.create`. A real trace showed why this matters: a worker result could arrive after a delegated reply had been requested and its transcript had started, but before its first loud PCM packet. Reserving only commentary did not cover that interval.

Ten deterministic scheduling cases cover pauses, transcript-before-audio, rapid completions, both task/narration orderings, bounded startup, buffered byte identity, interruption, and hangup. They were proven failing against their corresponding pre-fix behavior.

A separate narration regression showed that its ten-second quiet-wait timeout could force a lesson over an active worker reply. It now skips that lesson line if the voice is still occupied, while retaining bounded progress and recovery when a stop notification was missed.

### 4. Confirmed cause of the live break: rebuilding the startup reserve

During the real Pi terminal-command run, the user reported breaking around “I've handed that off…”. Comparing provider PCM with the native output proved an artificial pause:

| Measurement | Observed value |
| --- | --- |
| Consecutive voiced source packets | 532 and 533, each 100 ms |
| Native output starts | 13.699208 s and 14.407208 s |
| Spacing in native output | 708 ms for 100 ms of source |
| Artificial inserted pause | 608 ms |
| Provider arrival gap before packet 533 | 456.326 ms |
| Packet 533 delay before engine consumption | 600.528 ms |
| Reserve miss before that arrival | approximately 9.58 ms |

All 76 voiced packets matched the native recording in source order, with median normalized waveform correlation 0.99871. The consecutive source packets around this pause contain continuous speech. No floor-taking or flush occurred near it. Thus this specific break was introduced by local playout scheduling, rather than missing speech bytes or an embedded provider pause.

`PcmPlayout` had narrowly run dry, then collected a fresh seven-packet reserve. Although configured for 700 ms of audio, collecting those packets took about 600 ms of wall time, amplifying the brief starvation.

Playback now primes once per interruption/end epoch. Once primed, an available packet resumes immediately, even after starvation. A real interruption or call end resets the initial reserve. Packet contents, ordering, initial buffering, and queue bounds are preserved.

The measured 74-packet arrival fixture fails against the old policy: its late packet arrives at 7009.719250 ms but is released at 7610.043792 ms. With the fix it is released immediately, all packets remain byte-identical and ordered, and the independent simulated device gap stays below 20 ms instead of approximately 610 ms. The older measured jitter fixture still plays without an internal gap.

Tradeoff: once the initial reserve drains, later upstream starvation can still be audible. Rebuilding a cushion requires adding latency or changing audio timing. This fix removes Exec's extra startup wait; it does not promise that a provider or device can never stall.

The post-fix real Pi capture matched all 91 voiced source packets in order, with median waveform correlation 0.99769. Provider callback to engine-consumer delay was at most 0.567 ms, compared with the old 600.528 ms hold. It still contained 410.708 ms of cumulative native starvation; packet availability predicted 409.544 ms, a difference of 1.164 ms. Those remaining delays precede Playback handoff. This evidence does not distinguish service/network timing from local scheduling before the provider callback, so it is not a zero-gap certification.

### 5. A catch-up burst could overflow native playback

A later live trace showed a 7.046-second callback gap followed by 71 packets, each containing 100 ms of audio, delivered in about 134 ms. The native playback input has 32 chunk slots. Its bounded `try_send` correctly refused the overflow, but that aborted the utterance. A real-engine regression reproduced the exact `input pipe saturated` failure before the correction.

`EngineClient` now normalizes PCM into blocks of at most 100 ms and limits writes to 700 ms ahead of realtime consumption. Tiny blocks are coalesced with a maximum ten-millisecond partial wait, and a long run of synchronous reads yields an event-loop turn. Cancellation wakes a paced wait immediately. Concatenated PCM stays byte-identical and ordered, including odd source boundaries.

The 71-packet real-engine replay now completes. This preserves a finite backlog by draining it over time; a seven-second backlog can still mean seconds of conversational delay. The upstream `EngineSubstrate` queue is pre-existing and unbounded, so this correction does not certify arbitrary sustained floods.

### 6. Ending a call submitted an unnecessary input tail

The End command previously closed capture before retiring the live call. Closing capture synchronously appended 1.5 seconds of silence intended to finish an ordinary input turn. An explicit hangup therefore submitted more audio immediately before closing the session.

End and the handsfree-off command now retire the live session before applying the closed capture gate. Two tests using the real `LiveVoiceInput`, `VoiceCaptureGate`, and command dispatcher failed before this ordering change and pass afterward. A third case confirms that releasing capture while retaining the call still sends its normal turn-ending tail. This tail alone is below the service's burst limit and is not claimed as the sole cause of the separate rate-limit error.

### 7. Startup input could exceed the service's audio-time limit

The observed service error states a maximum 1.2 times realtime input rate with bursts of at most five seconds. Socket-byte backpressure alone cannot enforce that limit. A deferred-authentication regression proved that four seconds of startup capture plus the 1.5-second turn-ending tail could submit 5.5 seconds immediately.

One central input pacer now covers startup capture, live frames, and the tail. It allows four seconds of burst credit, refills at 1.1 times realtime, and admits at most two seconds of queued audio or 256 pending frames. Wire packets contain at most 100 ms. Ordinary realtime input remains immediate. Oversized input is refused before partial submission; the existing input-failure path ends the incomplete request visibly instead of silently losing speech.

Accepted bytes remain ordered and are copied while queued so a reused capture buffer cannot alter them. Mute and unmute are zero-audio-cost FIFO barriers: review reproduced an immediate mute overtaking the queued 1.5-second tail, then proved the correction. Hangup cancels queued audio and the single pacing timer immediately. A later socket write failure follows the same visible input-failure path. The diagnostic now says “audio accepted,” because queued input has not necessarily reached the service; provider usage remains the billing authority.

Nine focused cases cover the startup limit, bytes and rate budget, normal realtime input, overdue timers, oversized bursts, packet-count bounds, cancellation, asynchronous failure, and control ordering. The startup-burst and control-ordering cases were each demonstrated failing before their correction.

## Live acceptance

- Real Pi execution: a terminal command waited ten seconds and printed `133`; the visible worker conversation and host events confirmed execution.
- Follow-up: the recorded answer contained `133` once.
- Unrelated question: the recorded answer correctly identified Tokyo.
- Explicit terminal request: Pi ran `echo marigold`; the visible result confirmed the output and no file changes.
- User-requested repeat: the user reported that the repeat sounded good. The measured regression still protects the intermittent failure.
- Process-output recordings showed no clipping or repeated-waveform candidates. Those metrics alone are not a perceptual quality certificate.
- Post-fix source-to-native comparison: 91 voiced packets matched in order; the artificial 600 ms hold was absent. Remaining packet-availability gaps are quantified above.
- Final run with output pacing, input pacing, and End ordering loaded: the signed-in Pi session executed the `bash` tool with `echo "voice check complete"`; its successful tool result contained `voice check complete\n`. Native-output ASR found the expected phrase once. No clipping or repeated-waveform candidates were detected. The recording includes acknowledgement, delegated acknowledgement, and the final result, so ordinary gaps between those replies are not classified as stutter.
- The final call ended with Tasks open. The app remained alive, the session ended as `stopped`/`client_closed`, and the run logged neither native input-pipe saturation nor input audio rate-limit errors. The owned dev stack was then stopped.

ASR limitations were retained as findings. “Use Pi to…” was initially recognized as “Use Pyto…”, causing an unavailable-app answer. Local output ASR also rendered “marigold” as “mirror gold”; the provider transcript and visible worker result identify the intended word. These exact-text checks were not relabeled as passes.

One math-only call returned the correct number and claimed delegation without any worker request. This is a separate observed model-behavior defect, not proof of real worker execution. The successful delegation checks above use explicit terminal requests plus actual worker events.

## Blue line status

The blue line is not yet reproduced. The user describes it inside the pill/across a picker after repeatedly pressing Tasks. All 220 supplied video frames contain no strong-blue pixels under the diagnostic color threshold. Native repeated clicks and 72 single/double/triple WebKit picker sequences, with 96 screenshots and above/below placement, did not reproduce a horizontal blue stroke.

No speculative focus-style change was made. Headless WebKit testing does not establish every native-window compositing behavior. This symptom remains open; it must not be described as fixed.

## Verification and production limits

- Affected Core tests: 146 unique cases passed across 16 selected files. This comprises the 91-case output/scheduling/command run, the 32-case input/conversation run, and 23 session cases. Four conversation fixtures were updated to render and finish the fake delegated acknowledgement before expecting worker commentary; their previous immediate-commentary expectation conflicts with the corrected reply reservation.
- Affected UI tests: 10 passed across three selected files.
- Native menu tests: 9 passed; native frame tests: 4 passed.
- Real-engine file: all five cases passed in 18.1 seconds. The delegation case preserved all 12 distinct provider packets unchanged and ordered at engine ingress, with no flush, one playback segment, and commentary held until final quiet.
- PCM pacing tests: 7 passed; focused engine tests: 33 passed, including those seven. The five-case real-engine file passed, including the previously failing 71-packet burst.
- End-call and handsfree command tests: 11 passed across two selected files.
- Targeted ESLint and Core production build passed. Independent read-only reviews covered native transaction ordering and the final bounded input pacer.
- No full `agent-verify` or unrelated suite was run.

Reply completion still uses a 1.5-second quiet heuristic because the current parsed provider protocol supplies no authoritative audio completion marker. The eight-second startup reservation is bounded, not a guarantee against arbitrarily late provider audio. Long combined task updates can also exceed one commentary frame and need separate reproduction before making broader serialization claims.

The strongest supported claim is that the documented failures have deterministic regressions and surgical fixes. The unreproduced blue line and the separately observed unsupported delegation claim prevent a blanket “production-ready” certification.

## Private evidence

Raw captures and bounded diagnostic artifacts are outside the repository under `/tmp/exec-voice-rca-20261110/`:

- `tooltip-overlap-before.png`: actual WebKit reproduction.
- `webkit-picker/results.json`: rendering stress results.
- `worker-correlation.json`: source-to-native packet matches.
- `worker-arrivals-fixture.json`: measured arrival timings.
- `final-worker-command/reply.wav`: the run containing the confirmed pause.
- `repeat-old-policy/reply.wav`: the user-requested repeat.
- `audio-fail-before-fix.log`: independently replayed scheduling failures.
- `post-fix-byte-trace/`: final live PCM comparison.
- `post-fix-correlation.json`: 91 voiced source-to-native matches.
- `post-fix-packet-analysis.json`: remaining packet-availability timing deficit.
- `input-pacing-baseline/failing-test.txt`: the proven 5.5-second startup input burst.
- `final-paced-worker/`: final native output, signal analysis, and minimal Pi command/result proof.

The repository fixture retains arrival numbers only, with no audio, transcripts, credentials, or identifiers. All temporary source instrumentation is removed before delivery.
