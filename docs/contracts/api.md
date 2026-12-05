# Interface Contract: Cloud API Gateway

Interface contracts governing HTTP & WebSocket endpoints exposed by `services/api` (Go API Gateway).

## Endpoints Summary

- `POST /api/v1/auth/session`: Exchange Clerk token for session credentials.
- `GET /api/v1/usage/summary`: Aggregate token and compute usage metrics.
- `POST /api/v1/harness/relay`: Cloud fallback harness event relay.
- `POST /v1/telemetry/metrics`: Desktop metric deltas (see below).

## Browser sign-in completion presentation

Public exact GET/HEAD `/auth/continue`, `/auth/exec.css`, `/auth/exec-icon.png`, and `/auth/exec-wordmark.png` serve fixed embedded assets before API authentication and configuration-dependent route groups. They exchange no credentials and have no authentication authority. The page uses the Exec app icon in the header and browser tab and offers the fixed `exec://auth/continue` Open Exec link. Native Clerk callbacks remain unchanged.

Queries (including an explicit empty query), bodies and other methods are refused. Each asset is at most 64 KiB; responses declare exact type and length, no-store, no-referrer, nosniff and a CSP allowing only same-origin styles/images. Writes and the final flush share a five-second deadline; unsupported deadline control fails closed. This local write bound does not change streaming endpoint deadlines. Deployment of these routes is required before a packaged client presents this hosted page.

## Desktop metrics

Served by `internal/metrics` through `internal/http/handlers/metrics_ingest.go`.
The contract for what may be recorded is [`docs/architecture/metrics.md`](../architecture/metrics.md).

| Route | Body | Budget |
|---|---|---|
| `POST /v1/telemetry/metrics` | `{v, install_id, app_version, os, samples}` | 64 KiB, 256 samples, 1 batch per person per 10s |

- Requires a valid Clerk bearer token.
  The person comes from the verified session, never from the body.
- `v` is `1`.
  `install_id` is a lower-case UUID, `app_version` is 1 to 32 characters, and `os` is `macos`, `windows`, `linux`, or `other`.
  Unknown fields and trailing content are refused with `400 invalid_request`.
- A sample is `{n, l?, v?, b?, s?}`: name, labels, a counter delta, or a histogram's per-bucket counts (with a final overflow count, not cumulative) and sum.
  Every sample is checked against the catalog.
  An invalid sample is dropped and counted in `exec_metrics_rejected_total`, and the rest of the batch is kept.
- A merged batch answers `204`, whatever happens to the activity record, so a client that gets `204` discards its deltas and any other answer means it keeps them.
- `429 rate_limited` carries `Retry-After`.
- Metrics are served for Prometheus on `EXEC_METRICS_ADDR` (a private `host:port`, unset by default; outside development a wildcard host such as `:9464` is refused), never on the public router.

## Voice Live relay

Served by `internal/voicelive` through `internal/http/handlers/voice_live.go`.

| Route | Body | Budget |
|---|---|---|
| `GET /v1/voice/live` | WebSocket upgrade, `Authorization: Bearer` | 30 min per session, 10 min without client frames, 2 sessions per person |

Baymax uses Gemini 4 Live through the authenticated API. The API holds the Google key and normalizes provider messages into Exec's existing `session.*` voice contract. The desktop sends its Clerk credential only to the configured Exec API.

The relay enforces these boundaries:

- **Start.** The first client frame must be `session.start`. Instructions, output voice, and function declarations are rebuilt from an allowlist. The model and voice must match server configuration. Up to 12 functions are accepted: names match `^[a-z][a-z0-9_]{0,63}$`, descriptions are at most 4 KiB, and JSON Schema objects are at most 16 KiB. Instructions are at most 16 KiB. Hosted tools and arbitrary session fields are not forwarded. Gemini receives these as native non-blocking function declarations; there is no separate delegate model.
- **Events.** After the start, only `session.input_audio.append`, `session.input_audio.mute`, `session.input_audio.unmute`, `session.input_audio.speech_started`, `session.input_audio.speech_stopped`, `session.input_image.append`, `session.thinking.append`, `session.commentary.append`, `session.status.append`, `session.instructions.append`, `response.create`, `response.item.create` and `session.close` pass upstream.
  `response.item.create` is only accepted for a `function_call_output` with a call id and an output of at most 16 KiB, so a caller can answer a function call but cannot put words in the delegate model's conversation.
  Anything else is answered with an `unsupported_event` error frame and never forwarded.
- **Errors.** Provider errors carry generic messages. Credentials, provider text, audio, and transcripts are never logged by the Gemini adapter.
- **Limits.** Per-person session cap (HTTP 429 `voice_busy` before the upgrade), maximum session length, and an idle timeout.

PCM16 mono remains 24 kHz in both directions. Google resamples input internally. Audio is validated and counted in memory, never persisted. Normalized `usage.seconds` is accepted input PCM duration, which the desktop records as `audio_input_ms`; it is not a provider invoice or a conversion from token usage.

`session.interrupted` discards queued speech except worker results (see `result` under commentary below). `session.tool_call.cancelled` carries `call_ids` and aborts the corresponding local invocations while suppressing late answers. A Gemini tool-call batch is normalized into function-call events followed by a batch-complete event. Function outputs are correlated by ID and name; `response.create` adds no extra Gemini generation.

Tool answers are spoken (`WHEN_IDLE`).
A fresh `start_task` admission returns `ok:true`, `status:"started"`, `acknowledge:true`, and a note asking for one brief acknowledgement while work runs.
Its response reserves the voice before worker results or lesson narration.
Duplicate admissions omit `acknowledge` and stay silent (`SILENT`), without reserving another reply.
Accepted admissions from older clients also stay silent for compatibility.
Failed, refused, truncated or unrecognized answers remain `WHEN_IDLE` so the person hears why work could not start.
Capacity refusals are spoken through that tool answer alone; they do not also enqueue commentary.

Commentary is spoken one item at a time, word for word, at a safe boundary. It waits while the model is generating, while a tool answer awaits its first speech, and while the person has the floor. The person has the floor from the earliest of three kinds of evidence until the model begins to answer: `session.input_audio.speech_started` (the desktop's own voice detector, sent in order with the audio), an input transcript (the provider recognised words), or `mute` after audio (push-to-talk released). Only the client can tell voice from room noise, because a hands-free microphone streams continuously, so audio alone proves nothing and the relay does not guess. `speech_stopped` (or `mute`) ends the stretch of speech, after which an answer is due. The hold is released by the model's first output, a tool call, turn completion, interruption, or a bound: 6 seconds for an answer that does not come, 60 seconds for a `speech_started` that is never ended. A model reply that begins while speech is still reported does not release the hold. A `speech_started` while the input is muted is ignored, so a client sends `unmute` before `speech_started` when a new push-to-talk press opens the input. A client that never sends the speech events still works, protected only by transcripts and `mute`; an API that predates them answers `unsupported_event`, which the desktop takes as "not available" and stops sending them. The desktop holds its own queued results and lesson lines while the person speaks, and offers them again when they stop, so the two layers agree.

A commentary append may carry `result: true` (omitted otherwise): the desktop sets it on a worker's report about a request the person made, and on every chunk of one. When the person speaks over the voice, the relay drops the queued items that are not results, because a lesson line is stale by then, and keeps the results, which are still said, in order and once, when the voice is next free. Without this a result queued while the voice was still acknowledging the request was lost, and the desktop had already counted it as sent.

The relay also retains one dispatched result until its first valid PCM output or normal turn completion. An explicit interruption before that PCM makes the result eligible again, ahead of the waiting queue; a transcript alone does not consume it. Once PCM starts, interruption cuts that answer short without replaying its opening. This is a relay delivery rule, not proof of audible playback on the desktop. Dispatched prompts are not replayed blindly on provider resumption because the resumed conversation may already contain them.

Gemini reports `interrupted` before the cancelled turn's `turnComplete` ([provider contract](https://ai.google.dev/api/live#BidiGenerateContentServerContent)); narration waits through that boundary. An old response's tail, interruption, or completion cannot release a newer floor claim from client speech events or push-to-talk release. The replacement question keeps its bounded hold until its own response begins. Clients that report only provider transcripts cannot identify a new question this early.

The queue holds 8 items. A full queue refuses the new item with `commentary_queue_full` (carrying `client_event_id`) and never drops an accepted one; the desktop sends a long result as chunks of at most 1200 characters, one at a time, and waits for each answer, so a refusal names exactly the text that was not accepted and nothing after it is sent. The desktop then acts on the refusal. A worker result goes back to the front of its held results (order kept), the reply reserve it made is released, and it is offered again after a 2 second cool-off and once the voice is quiet, never sooner, because the API's queue needs time to drain. A result is allowed 3 refusals in all, counted per result: results are told together only when they have been refused the same number of times, so a fresh result never inherits another's spent allowance; a refusal that retrying cannot cure (`append_too_long`) is not retried. A result given up on, and a result dropped because more than 8 are held, is written to the host log by reason, never by content. A lesson line is skipped at once instead of waiting for audio that cannot come. An update whose answer never arrives counts as sent, because sending it again could say it twice. `session.thinking.append` and `session.instructions.append` are silent background context. They are intentionally lossy (the 8 newest are kept) and reach the model only attached to the next narration, because Gemini has no verified silent, non-interrupting text input. `thinking` is the only producer today (task progress). `task_status` is the authoritative way to learn a task's state; nothing depends on background delivery.

`session.status.append` is a progress note about running work, said in the model's own voice (one short sentence, not word for word) and answered with `session.status.appended`.
It is never queued: the newest note replaces an earlier one that has not been said, it is ignored while a commentary item waits or while the person has the floor, it waits for the same safe boundary as commentary, and it is dropped by the first of the person speaking, an interruption, or a commentary item arriving.
Commentary always goes first.
The desktop sends a note only when the voice is quiet and at most once per 10 seconds across all tasks, so a note never delays a result and a stale note is never said.

`session.input_image.append {image}` shows the voice one screenshot the person drew on while asking: `image` is a base64 JPEG of at most 384 KiB base64 (288 KiB decoded JPEG; the WebSocket frame limit is 512 KiB), forwarded as a live video frame.
It belongs only to the question being asked now, so it is never held: a picture that arrives before the upstream is ready, within one second of the last, after 30 in one session, or that is not a JPEG is dropped silently and the call goes on.
It has no acknowledgement and is not sent to an upstream that has no picture event.

Transcripts use provider `startOffset`/`endOffset` while the first connection is live, and are labelled `offset_source:"provider"`. Output transcripts carried no offsets in verification. After a resumption the documentation does not say whether offsets restart, so the relay stops trusting them: spans come from the separate input/output PCM clocks, labelled `pcm_clock`, which are approximate and not word alignment. The live endpoint rejected `wordTimestamp` during verification on 2026-11-14.

A `goAway` warning starts a planned rotation. The old connection keeps serving until nothing is generating, no tool call is open or held, the person is neither speaking nor waiting for the first answer to a recognised turn, and the provider reports a resumable state. Rotation happens by `timeLeft` minus 1 second at the latest, and never later than 15 seconds after the warning (3 seconds without `timeLeft`). At the deadline the last handle is used even if the provider has since reported a non-resumable state, which the documentation says can lose some data. With no handle the session ends with `session_expired` at the deadline. Up to 3 resumptions are allowed per session; this is a policy bound. Resumption never replays tool side effects. A call still open is answered with an unknown-outcome error (it may or may not have completed; nothing is claimed undone). An answer the desktop already produced is delivered as it was. The provider's behavior for those call IDs after resuming is not documented. A rejection ends the session visibly as `provider_error`.

Configuration: `GOOGLE_GEMINI_API_KEY` (preferred), `GEMINI_API_KEY`, or `GOOGLE_API_KEY`, plus optional `EXEC_LIVE_MODEL` and `EXEC_LIVE_ALLOWED_VOICES`. The desktop pins `gemini-4-live`, so `EXEC_LIVE_MODEL` may only be unset or that value. Any other value (for example a legacy `gpt-live-1`) stops the API at startup with an actionable message, rather than breaking every call or falling back to another provider. A restricted `EXEC_LIVE_ALLOWED_VOICES` must name only catalog voices and include `Puck`. Voice previews apply the same effective list and return `invalid_request` for a voice a call would refuse. Settings lists the full catalog and does not query the server, so a restricted voice shows its sample as unavailable. `EXEC_LIVE_VOICE=Puck` is the desktop default override. Every voice is Baymax; Settings presents descriptive variants. Known legacy voice preferences follow the new default. Dictation into a bound chat (spoken replies off) is not a Gemini call: it uses the legacy OpenAI realtime endpoint, requests no voice, and runs on the voice the server resolves from `EXEC_REALTIME_*`. That endpoint retains its separate `OPENAI_API_KEY` and `EXEC_REALTIME_*` configuration.

`POST /v1/voice/preview` accepts only a catalog voice and fixed server-owned text. Gemini Live produces a bounded 24 kHz WAV sample, cached per voice; the response remains `{mime, audio}` with base64 audio. Preview and live calls use the same model and voice catalog.

## Dictation relay

Served by `internal/dictation` through `internal/http/handlers/dictation.go`.
Push-to-talk dictation turns one held key press into text, with no spoken reply.

| Route | Body | Budget |
|---|---|---|
| `GET /v1/dictation/live?language=<tag>` | WebSocket upgrade, `Authorization: Bearer` | 30 min per session, 2 min without client frames, 2 sessions per person, 130 s per take |

The API holds the provider keys. Managed mode and self-hosted mode with a
Gemini key relay to `gemini-3.5-transcribe-live` with manual activity signals.
Self-hosted mode with only an OpenRouter key buffers one bounded take in
memory and sends it to `google/gemini-3.5-transcribe` as a WAV recording on
`take.end`, with a finalization deadline that grows with the audio length (see below). A take uses one
provider. The API sends no automatic retry and cancels the active request
when its client or effective provider is retired.
`language` is an optional BCP-47 tag (2 or 3 letters, up to two subtags); anything else is HTTP 400.
OpenRouter uses the two-letter base language when available. Without a usable
hint, the model detects the language from speech.
A person over the session cap gets HTTP 429 `dictation_busy` before the upgrade.

Client frames are JSON text: `take.start{take}`, `take.audio{data}` (base64 PCM16 mono, 24 kHz), `take.end` and `take.cancel`.
Server frames are `take.final{take,text}` or `error{take?,code}` where `code` is `upstream`, `timeout`, `too_long`, `protocol` or `accounting_busy`.
Each wire attempt has its own identifier, including a retry of the same desktop take.
The Gemini Live relay reserves one of 16 accounting slots before admitting a
take and keeps it until its ledger write completes. Capacity is shared across its sockets;
`accounting_busy` refuses a take before audio or provider work for it is accepted.
Interim transcripts are never forwarded. A successful take returns one text
field, including an empty string when there is no speech. The desktop
inserts the final text at most once, after release.

The Gemini Live relay dials Google when the client connects and keeps the connection warm between takes.
Google's connection is replaced after an error or cancel, and retired after 20 takes or 10 minutes.
Audio is validated and counted in memory, never persisted, and neither audio nor transcripts are logged.
Gemini Live usage tracks `audio_input_ms` under provider `google`.
OpenRouter takes use the inference ledger, including provider-reported usage
when available.
Takes are counted by `exec_api_dictation_takes_total` and time to final text by
`exec_api_dictation_finalize_seconds`. For OpenRouter dictation,
`exec_api_oss_openrouter_dictation_finalize_seconds` measures time from
release to the terminal outcome, including timeouts.
An OpenRouter take has 8 seconds plus half its audio length, counted from release, to finish.
The desktop gives up 4 seconds after that, so the relay always answers first.
A provider refusal of the key (HTTP 401 or 402) is reported to the desktop as the error code `key_rejected`, and every other provider failure as `upstream`.

In self-hosted mode, the authenticated loopback `GET /v1/oss/providers`
returns redacted configuration status and an opaque `ETag`. The desktop
sends that tag with `If-Match` when updating keys. Each accepted update
advances the tag. An out-of-date update receives HTTP 412 without changing
the keys, and the desktop reloads the tag before a bounded retry.

## Inference Gateway

Served by `internal/inference` through `internal/http/handlers/inference*.go`.
Every route requires a valid Clerk bearer token and nothing else.
The provider key stays on the server.

| Route | Body | Budget |
|---|---|---|
| `POST /v1/inference/decisions` | `{model, state, questions}` | 15s finite request |
| `POST /v1/inference/chat` | `{model, fallbacks?, messages, max_tokens?, temperature?, top_p?, stop?, response_format?, stream?}` | 2 min, or SSE with 2 min idle and 10 min max |
| `GET /v1/inference/models` | none | 15s finite request |

- `model` is an alias (`fast`, `smart`, `decide`) or a reference `<provider>:<model>` such as `openrouter:anthropic/claude-sonnet-4.5`.
- A reference without a prefix uses the default provider.
- Only aliases and allowlisted references reach a provider; anything else is `400 model_not_allowed`.
- `fallbacks` must use the same provider as `model`.
- Decision questions are `choice` (criteria object of 2-32 labels), `noul` (optional `{true, false}` criteria), or `score` (criteria array of 2-10 levels), at most 16 per request.
- `GET /v1/inference/models` returns `{models: [...], aliases: {...}}`.
- A streamed chat sends `event: chunk` events and ends with exactly one `event: done` or `event: error`.
- A stream whose client stops reading for 30s is ended.
- `max_tokens` is capped at `EXEC_INFERENCE_MAX_OUTPUT_TOKENS` (default 8192) and sent at that cap when omitted.
- A model ID is 1-200 characters of `A-Z a-z 0-9 . _ ~ : / @ + -`.
- Paid calls are sent to the provider exactly once and never retried by the server: a resend could be a second charge. Retry on `retryable: true`; each attempt is its own metered call.
- `POST /v1/inference/decisions` accepts an optional `Idempotency-Key` header (16-128 characters of `A-Z a-z 0-9 _ - . :`). With it, the decision is bought at most once per user and key:
  - The first attempt buys the decision and records its answer durably (`inference_idempotency`, 24 hours). A retry with the same key and the same request returns that answer with `Idempotent-Replayed: true`, writes no ledger row, and does not call the provider.
  - Keys are scoped to the signed-in user. The same key from another user is a different key.
  - A keyed call keeps running after the caller's deadline or connection is gone (bounded at 60s), so the answer exists when the caller retries.
  - A retry that arrives while the first attempt is still running gets `409 idempotency_in_progress` (`retryable: true`). The same key with a different request gets `422 idempotency_key_reuse` (`retryable: false`).
  - An attempt refused before the provider did any work (invalid request, quota, ledger unavailable, or an explicit provider refusal such as 401, 402, 403, 404, 413, 429) released the key, so a retry buys: nothing was bought.
  - An attempt that may have been bought keeps the key: a provider timeout, a lost connection, an unusable answer, any provider 5xx (including 503 and 529) or 504, an unrecognized failure, or a server that died before recording the answer (its claim reads as unknown after 2 minutes). A retry gets `409 idempotency_outcome_unknown` (`retryable: false`) and the gateway sends no second paid request. The original attempt's late answer, if it arrives, still completes the record and is replayed. The hold lasts until the record expires (24 hours); a caller that accepts the risk of paying again sends a new key.
  - If the idempotency record cannot be read, the call is refused with `503 inference_unavailable` before any purchase.
  - The desktop derives the key from the exact request content, so a retry after a local timeout, a lost response, or an app restart reuses it with no local state.
- `usage` in responses is `{meters: [{meter, unit, quantity, cost_usd?}], cost_usd?}`, for example `{"meters": [{"meter": "input_tokens", "unit": "token", "quantity": 276}], "cost_usd": "0.000011592"}`.
- Money is an exact decimal string in USD, never a float.
- Meters are independent measurements, not addends: `reasoning_tokens` is part of `output_tokens`, and total tokens are `input_tokens + output_tokens`.

Metering is stored in two tables.
`inference_requests` has one row per provider call: owner, capability, provider and its request ID, models, status, the billed total `cost_usd`, `cost_state`, and the provider's usage report.
`inference_usage` has zero or more meter lines per call: `(meter, unit, quantity, cost_usd?)`, so a new kind of usage needs no schema change.
The request row is written as `pending` before the provider is called and settled with its meter lines in one transaction as `ok`, `error`, or `canceled`.
If the row cannot be written, the call is refused with `503 inference_unavailable` and the provider is never called.
`cost_state` is `reported` (the provider's figure), `none` (refused by the provider before running: zero, and no meter lines), or `unknown` (`cost_usd` is NULL: a charge may exist but its amount is unknown, including every realtime voice row, whose cost the desktop cannot see).
Money columns are `numeric(24,12)`; provider amounts are rounded to those twelve decimals once, at the adapter, which removes float noise and nothing the provider reported.
Settling is total: a malformed optional detail (an unparseable cost, a bad meter line, an oversized ID or report) is dropped and logged, and the call still settles.
Only a database that cannot be reached, after one retry, leaves a row `pending`.
A row still `pending` 16 minutes after it started (calls are capped at 15) was orphaned by a crash; the user's next call settles it as `error` with `error_code` `abandoned` and an unknown cost.
On shutdown, calls in flight are stopped after a 3s grace and settle as `canceled`.

Each user is limited on the server key, enforced atomically with writing the pending row, so the limits hold across every API instance.
Zero disables a limit.

| Limit | Default | Refusal |
|---|---|---|
| calls in flight (`EXEC_INFERENCE_MAX_CONCURRENT_PER_USER`) | 4 | `429 rate_limited`, retryable, `Retry-After: 5` |
| calls started per rolling minute (`EXEC_INFERENCE_MAX_REQUESTS_PER_MINUTE`) | 30 | `429 rate_limited`, retryable, `Retry-After` until a slot frees |
| reported spend per rolling 24 hours (`EXEC_INFERENCE_DAILY_BUDGET_USD`) | 5 | `429 usage_limit_reached`, not retryable |

The budget counts reported costs.
A call whose cost is unknown is not priced (that would be inventing a number); its exposure is bounded instead by the other three limits.

Errors use the standard `{error: {code, message, request_id, retryable, action?}}` body with fixed copy.
Provider text never reaches the client.
A provider backoff hint is forwarded as `Retry-After` on retryable failures.

| Provider condition | Status | `code` | Retryable |
|---|---|---|---|
| invalid request (our validation, provider 400/422) | 400 | `invalid_request` | no |
| model not allowed or provider not configured | 400 | `model_not_allowed` | no |
| provider lacks the operation | 400 | `not_supported` | no |
| too large (413) | 413 | `request_too_large` | no |
| rate limited (provider 429, or a per-user limit) | 429 | `rate_limited` | yes |
| user's spend budget reached | 429 | `usage_limit_reached` | no |
| timeout (408, 504, 524, deadline) | 504 | `inference_timeout` | yes |
| content declined (403) | 502 | `inference_declined` | no |
| server credentials (401), model gone (404), other 4xx | 502 | `inference_unavailable` | no |
| out of credits (402) | 503 | `inference_unavailable` | no |
| overloaded (503, 529), or stopped by a server shutdown | 503 | `inference_unavailable` | yes |
| provider failure (5xx), network, unusable response | 502 | `inference_unavailable` | yes |

A provider 401 or 403 concerns Exec's server credentials, so it is never returned as 401 or 403, which would sign the user out.

## Skills

Skills belong to the signed-in person and live under `/v1/orchestration/skills`.

| Route | Answer |
|---|---|
| `GET /skills` | `{skills: [{id, name, slug, body, createdAt, updatedAt}]}`, the default every installed client reads |
| `GET /skills?projection=summary` | The same list with `preview` in place of `body` |
| `GET /skills/{skill_id}` | One skill with its `body` |

- `preview` is the start of the body with leading blank space removed, at most 512 characters.
- Any other `projection` value is `400 invalid_request`.
- A skill that does not exist, or belongs to another person, is `404 not_found`.
- The desktop reads summaries and fetches one body when a skill is opened, edited, published or given to a worker.
- `EXEC_OPT_SKILLS_SUMMARY` ships on. `=0` restores full lists on the desktop, and a gateway without these routes keeps working through the same fallback.

## Contract Integrity
API contracts are versioned. Any breaking change must increment version (`v1` $\to$ `v2`) or maintain backward compatibility.
Run verification:
```bash
cd services/api && go vet ./... && go test ./...
```


## Exec Canvas media API

## 5. Go API

### 5.1 `POST /v1/media/images`

Request headers: `Authorization: Bearer <clerk>`, `Idempotency-Key: <generationId>`.

```json
{
  "model": "openrouter:google/gemini-3-pro-image",
  "prompt": "warm sunrise over hills, soft film grain",
  "n": 2,
  "params": { "resolution": "2K", "aspect_ratio": "16:9", "quality": null, "seed": null },
  "input_references": [{ "media_type": "image/png", "b64": "<...>" }]
}
```

Response 200:

```json
{
  "id": "<ledger entry id>",
  "images": [
    { "media_type": "image/png", "b64": "<first image>" },
    { "media_type": "image/png", "b64": "<second image>" }
  ],
  "cost_usd": "0.27",
  "model": "openrouter:google/gemini-3-pro-image"
}
```

Errors (existing inference error envelope): `invalid_request`, `model_not_allowed`, `budget_exceeded`, `concurrency_limited` (retry-after), `provider_unavailable`, `provider_rejected` (safety), `timeout`.
Copy for the UI is chosen by Rust and the UI, never forwarded raw.

If some calls fail but at least one valid image succeeds, HTTP 200 returns the successful images with `status: "partial"`, `requested: <original n>` and `failure_code: <normalized inference error kind>`. This is an incomplete batch, not an exact-count success. The partial response is recorded and replayed under the original key; failed calls are never purchased again automatically. A response without `status` (including older cached responses) or with `status: "complete"` must contain exactly the requested image count. A failure without usable images retains the existing error envelope and unknown-outcome protection when a purchase is possible.

Keyed requests also return `idempotency_in_progress` (409, retryable), `idempotency_key_reuse` (422), or `idempotency_outcome_unknown` (409). A possibly purchased attempt keeps its key; a retry never buys again automatically. Keys are 16 to 128 letters, digits, `_`, `-`, `.`, or `:` and are scoped to the verified user and operation. Replay retention is 24 hours; the pending lease is 3 minutes, exceeding the 150-second image call budget. Successful responses set `Idempotency-Replayed: true` on replay.

Binary answer (opt-in, RFC-B5):
- A request whose `Accept` header names `application/vnd.exec.images+bin` gets the images as bytes instead of base64 JSON. A missing header, `*/*`, `application/json` or any wildcard keeps the JSON answer above, unchanged. Both forms carry `Vary: Accept`.
- Layout: the 8 bytes `EXIMG1\r\n`, a big-endian `uint32` length N (at most 64 KiB), N bytes of JSON manifest, then every image's bytes back to back in manifest order. The manifest is the ordinary answer (`id`, `cost_usd`, `model`, `status`, `requested`, `failure_code`) with each image described as `{media_type, bytes}` and no data. The magic can never start a JSON document, so a reader tells the forms apart from the first bytes.
- A client reads either form whatever it asked for. It refuses a manifest over its bound, more than 4 images, an empty image, an image over 50 MiB, and any total that does not match the body exactly, and it validates each image the same way as base64 output. An answer that cannot be read after a purchase is an unknown outcome, never a retry.
- If an image cannot be encoded the server answers JSON instead, so the new form can never turn a paid answer into an error.
- The desktop asks for the binary form only when `EXEC_OPT_MEDIA_STREAM=1`. It is off by default.

Durable image bytes (RFC-B5, `EXEC_MEDIA_BLOB_STORE=1` on the API, off by default):
- Migration `000031_media_blobs` adds `media_blobs`, one immutable row per image, bound to the claim that wrote it and removed with its idempotency record by a foreign key. That cascade is the 24 hour retention, and a released claim leaves nothing behind. Reads join the record, so an expired answer never serves bytes before pruning.
- With the store on, the gateway writes every image first and then commits a small manifest (`claim`, and per image `ordinal`, `media_type`, `sha256`, `bytes`) as the replayable answer. Only the live holder of a claim can write, and each read is checked against its digest.
- If any write fails, the full answer is recorded inline exactly as before, so a store that is down can never lose a paid result. A replay never buys again: bytes that cannot be read answer `500 internal`.
- Deploy in two steps. Every instance reads both forms from the first deploy. Turn the store on only after that, so a rollback never meets a record it cannot read. Rolling back the migration drops only bytes inside their 24 hour window.

Internal Go capability contracts:
- `ImageGenerator.GenerateImage(ctx, ImageRequest) -> ImageResult`: request fields mirror 5.1; provider receives its unprefixed model id. Result contains images, provider request id when supplied, model, and `Usage` (provider-reported cost only).
- `ImageCatalog.ImageModels(ctx) -> []ImageModel`: model id, name, maker, blurb, modes, max references, parameter descriptors, and per-resolution price. Normalization uses authoritative endpoint descriptors and pricing. Unsupported or unpriceable combinations are refused before purchase.
- `Provider` adds `Images ImageGenerator` and `ImageCatalog ImageCatalog`; `Gateway.GenerateImageOnce(ctx, Owner, key, ImageRequest)` reuses durable idempotency, policy, ledger, and shutdown cancellation. `Gateway.ImageModels(ctx)` applies the same policy allowlist.
- `OperationImage = "image"`; `LedgerEntry.EstimatedCostUSD` is an optional exact decimal reservation. Admission atomically checks settled provider spend plus pending reservations plus this estimate under the existing per-user lock. Reservations live in a separate `reserved_cost_usd` column, never in actual cost; settlement replaces pending admission exposure with the provider's reported cost. Unknown costs remain unknown.
- `params` descriptors retain `enum` values and optional defaults, numeric `range` minimum/maximum, and `boolean` type. Price `estimate` is `exact` for image-unit pricing or `estimated` for a source-backed token projection (text and thinking excluded); unavailable projections are refused before purchase. Gemini 3 Pro Image output projections use 1,120 image tokens for 1K/2K, 2,000 for 4K, and 560 tokens per input reference, multiplied by endpoint token rates. Source: [Google pricing](https://ai.google.dev/gemini-api/docs/pricing.md). Admission reservations remain estimates; settlement is actual `usage.cost` only.
- The logical `n` 1 to 4 request fans out to `n` provider requests with `n=1`, each sent once and recorded under its own image ledger entry. All entries are admitted before any provider purchase. Partial batches retain and replay successful outputs; a parent failure with no usable outputs after a possible purchase retains an unknown-outcome idempotency claim. The response `id` identifies the first ledger entry; `cost_usd` sums reported costs for successes and charged failures, and is empty if any possibly purchased call omitted a valid cost. A provably unpurchased refusal contributes no cost. Definitive capabilities and pricing come from [OpenRouter endpoint descriptors](https://openrouter.ai/docs/api/api-reference/images/list-image-model-endpoints); each provider call is pinned to the priced endpoint with fallback disabled.
- Resolution pricing variants match case-insensitively (`1k` and `1K`). If an image-unit endpoint has a named tier without a definitive resolution mapping, reservation uses the highest published image-unit price and marks it `estimated`; no dollar amounts are invented. A `boolean` seed capability means the endpoint supports the integer seed parameter, matching the unified Images API.
- Token pricing that depends on aspect and quality stays adapter-owned: an optional internal `ImageModel.EstimatePrice(params)` returns a decimal output estimate and the explicit provider size; `ImageRequest.Size` is internal and never accepted from clients. Sunburst uses the [official OpenAI GPT Image 2.5 calculator](https://developers.openai.com/api/docs/guides/image-generation/) with explicit supported aspect ratios, dimensions, and quality (`high` default). Its normalized capabilities omit `auto` aspect/quality because these cannot be estimated. Sizes are `1:1=1024x1024`, `3:2=1536x1024`, `2:3=1024x1536`, `4:3=1024x768`, `3:4=768x1024`, `16:9=1536x864`, `9:16=864x1536`, `21:9=1792x768`; image-unit and documented input reference projections are added separately. The output estimate excludes variable text/reference token costs, and actual cost remains provider-reported. No dollars are hardcoded.
- Requests default `n` to 1, enforce prompt length 1 to 4,000 characters, 1 to 4 images, and at most 4 raster references of 8 MiB decoded each. Outputs are at most 4 raster images of 50 MiB decoded each. Request body limit is 48 MiB, sufficient for four 8 MiB references after base64 expansion; response writes have a 30-second deadline. Provider SDK responses are bounded before decode.

### 5.2 `GET /v1/media/models?kind=<kind>`

`kind` accepts `image` (default when omitted), `music`, `voice`, `sfx`, and `transcribe`. Video generation is deferred; `kind=video` or any unknown kind returns `400 invalid_request`.

For `kind=image`:

```json
{
  "updated_at": "2026-10-10T00:00:00Z",
  "default": "openrouter:google/gemini-3-pro-image",
  "models": [
    {
      "ref": "openrouter:google/gemini-3-pro-image",
      "name": "Nano Banana Pro",
      "maker": "Google",
      "featured": true,
      "rank": 1,
      "blurb": "Consistent characters and text",
      "modes": ["create", "edit"],
      "max_refs": 4,
      "params": {
        "resolution": { "type": "enum", "values": ["1K", "2K", "4K"], "default": "2K" },
        "aspect_ratio": { "type": "enum", "values": ["1:1", "16:9", "9:16", "4:3", "3:4"], "default": "1:1" }
      },
      "price": { "unit": "image", "by_resolution": { "1K": "0.134", "2K": "0.134", "4K": "0.24" }, "estimate": "exact" }
    }
  ]
}
```

Featured image order (v1, `featured.go`): Nano Banana Pro (`google/gemini-3-pro-image`), Nano Banana 2 (`google/gemini-3.1-flash-image`), Seedream 5.0 Pro (`bytedance-seed/seedream-5-0-pro`), FLUX.3 Image (`black-forest-labs/flux-3-image`), GPT Image 2.5 Sunburst (`openai/gpt-image-2.5-sunburst`), Qwen Image 3 Pro (`qwen/qwen-image-3-pro`).
A featured model missing from OpenRouter is skipped; the default falls back to the first available featured model.
Every model must pass `inference.Policy.Allows`; the deployment config adds `openrouter:google/*image*` style patterns.

For `kind=music`, `voice`, `sfx`, and `transcribe`:

```json
{
  "updated_at": "2026-11-20T00:00:00Z",
  "default": "openrouter:google/lyria-3-pro-preview",
  "kind": "music",
  "models": [
    {
      "ref": "openrouter:google/lyria-3-pro-preview",
      "name": "Lyria 3 Pro",
      "maker": "Google",
      "featured": true,
      "rank": 1,
      "blurb": "Full-length studio music generation",
      "kind": "music",
      "params": {
        "length_s": { "type": "range", "min": 5, "max": 180, "default": "60" },
        "instrumental": { "type": "boolean", "default": "true" }
      },
      "price": { "unit": "song", "rate_usd": "0.08", "rate_unit": "song", "estimate": "exact" }
    }
  ]
}
```

- Catalog sources (OpenRouter adapter, cached 10 minutes with single-flight refresh and 30-second failure backoff):
  - `music`: `GET /api/v1/models?output_modalities=audio` filtered to `google/lyria-*`; params `length_s` (range 5 to 180s, default 60s; `google/lyria-3-clip-preview` fixed 30 to 30s) and `instrumental` (boolean, default `true`). Featured default: `openrouter:google/lyria-3-pro-preview`.
  - `sfx`: music models marked `experimental: true` using the SFX prompt template.
  - `voice`: `GET /api/v1/models?output_modalities=speech`; params `voice` (enum from upstream `supported_voices` with curated fallback for Gemini TTS, Fish Audio, HeyGen, and ElevenLabs), `speed` (range 0.5 to 2.0, default 1), and `instructions` (text). Featured default: `openrouter:google/gemini-3.8-flash-tts`.
  - `transcribe`: `GET /api/v1/models?output_modalities=transcription` filtered to the curated set `openai/whisper-large-v3` and `elevenlabs/scribe-v2`. Featured default: `openrouter:openai/whisper-large-v3`.
- Unknown price policy: prices are never hardcoded. If the upstream catalog omits a valid rate (neither structured pricing nor an explicit provider-stated flat song/clip rate), `price.estimate` is `unavailable` and admission refuses with `model_unavailable`.

### 5.3 `POST /v1/media/audio`

Request headers: `Authorization: Bearer <clerk>`, required `Idempotency-Key` (16 to 128 characters of `A-Z a-z 0-9 _ - . :`). Content-Type: `application/json`, request body limit 8 MiB.

```json
{
  "kind": "music",
  "model": "openrouter:google/lyria-3-pro-preview",
  "prompt": "warm acoustic guitar loop",
  "params": { "length_s": 60, "instrumental": true }
}
```

For `kind: "voice"`:

```json
{
  "kind": "voice",
  "model": "openrouter:google/gemini-3.8-flash-tts",
  "text": "Welcome to Exec Studio.",
  "params": { "voice": "Kore", "speed": 1.0, "instructions": "warm" },
  "input_references": [{ "media_type": "audio/wav", "b64": "<...>" }]
}
```

- Validation and limits: `kind` must be `music`, `voice`, or `sfx` (one output per call). Music and SFX require `prompt` (1 to 2,000 characters), reject `text` and `input_references`, and validate `length_s` against the model's catalog range (5 to 180s; Clip fixed at 30s). Voice requires `text` (1 to 5,000 characters), rejects `prompt`, validates `voice` enum, `speed` (0.5 to 2.0), `instructions` (at most 1,000 characters), and at most 3 audio references (each <= 5 MiB decoded).
- Deadlines and streaming bounds: upstream call deadline is 210 seconds (desktop deadline is 240 seconds). Response write-deadline support is acquired before spending (fail-closed if unsupported); each write uses a 30-second deadline and flushes via `http.ResponseController`. Audio bytes stream with `io.CopyBuffer` and a 32 KiB buffer; audio bodies are never read into memory with `io.ReadAll`.
- Response 200: streamed raw audio bytes (`Transfer-Encoding: chunked`) with headers `Content-Type: audio/mpeg|audio/wav|audio/ogg|audio/flac`, `X-Exec-Generation-Id`, `X-Exec-Model`, `Cache-Control: no-store`, `X-Accel-Buffering: no`. No cost header is emitted.
- Provider calls (never retried inside the adapter):
  - `music` and `sfx`: `POST /api/v1/chat/completions` with `stream: true`, `modalities: ["text", "audio"]`, and prompts formatted by `BuildAudioPrompt`. Base64 chunks in `choices[0].delta.audio.data` (or `message.audio.data`) are decoded incrementally with O(1) memory (`LyriaSSEReader`). Spike S3 note: `google/lyria-3-pro-preview` currently returns ~60s MP3 regardless of shorter requested lengths; the app trims and fades locally without a second paid call.
  - `voice`: `POST /api/v1/audio/speech` with `response_format: "mp3"` and raw audio byte passthrough.
- Failure, disconnect, and settlement semantics:
  - Failure before the first audio byte returns the standard JSON error envelope (`invalid_request`, `model_not_allowed`, `budget_exceeded`, `concurrency_limited`, `provider_unavailable`, `provider_rejected`, `timeout`).
  - Failure after bytes started aborts the HTTP connection (via `http.ErrAbortHandler`, re-panicked by `recoverPanics`) and settles the ledger row in a `defer` with status `partial` and `cost_state: unknown` (unless a valid cost was reported).
  - Client disconnect cancels the upstream request context immediately and settles the ledger in a `defer`.
- Idempotency: audio streams are not stored for replay. Replaying a finished key returns `409 already_settled` with `generation_id` and message `"This audio was already created. Try again to make a new one."`. In-flight keys return `409 idempotency_in_progress`; mismatched payloads return `422 idempotency_key_reuse`; mid-stream aborts retain `409 idempotency_outcome_unknown`; pre-purchase refusals release the key.

### 5.4 `POST /v1/media/transcribe`

Request headers: `Authorization: Bearer <clerk>`, required `Idempotency-Key`. Content-Type: `multipart/form-data` with fields `audio` (file, at most 25 MiB, at most 10 minutes for WAV), `model`, and optional `language` (ISO-639-1 code). Total multipart body is capped at 26 MiB; exceeding 25 MiB on `audio` returns `413`.

Response 200:

```json
{
  "language": "en",
  "duration_s": 12.4,
  "words": [
    { "start_ms": 120, "end_ms": 480, "text": "hello" }
  ]
}
```

- Upstream call: `POST /api/v1/audio/transcriptions` with `input_audio` base64 JSON, `response_format: "verbose_json"`, and `timestamp_granularities: ["word"]`, sent once with a 210-second deadline (never retried inside the adapter; response JSON bounded to 16 MiB).
- Idempotency: completed JSON responses are recorded for 24 hours and replayed with `Idempotency-Replayed: true` without re-calling the provider.
- Metering and internal contracts:
  - Ledger capabilities include `music`, `voice`, `sfx`, and `transcribe`, and status includes `partial` (`migrations/000001_baseline.sql`). Shared admission (`internal/usage/admission.go`) includes all gateway media capabilities.
  - Usage meter units include `seconds` (`audio_seconds`) and `characters` (`input_characters`), accepted directly by `inference_usage.unit`.
  - Internal Go contracts in `internal/inference`: `MediaKind` (`image`, `music`, `voice`, `sfx`, `transcribe`), `MediaModel`, `AudioGenerator`, `AudioStream`, `Transcriber`, `MediaCatalog`, `Provider.{Audio, Transcribe, MediaCatalog}`, `Gateway.{MediaModels, StartAudioOnce, TranscribeOnce}`.
