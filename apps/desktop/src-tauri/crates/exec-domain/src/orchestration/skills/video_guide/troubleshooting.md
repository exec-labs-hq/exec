# Troubleshooting

## Tool errors

| Code | Cause | Action |
| --- | --- | --- |
| `invalid_request` | A field is missing, too long or not supported. The message lists supported values. | Fix the call once with a listed value. Never resend it unchanged. |
| `not_found` | An id does not exist (a clip, node, job or generation). | Read ids again with `canvas_timeline_read` or `canvas_read`. Never guess. |
| `conflict` | The timeline changed under you, or two writers raced. | Read again and resend the batch once. |
| `busy` | Another render or check is running. | Wait with `canvas_render_status`, or cancel it if asked. |
| `agent_busy` | Another run holds the timeline. | Wait for that run. Do not start a render. |
| `unavailable` | The project is closed or still opening. | Wait one second, then continue. |
| `not_enough_memory` | Under 1.5 GB free. | Offer `quality: "draft"` or ask the person to close heavy apps. |
| `engine_unavailable` | Media processing is not available in this build. | Say so plainly and stop. No retry loop. |
| `corrupt_media` | A source cannot be read. | Name the clip, replace its source, retry once. |
| `disk_full` | No room to write the MP4. | Ask the person to free space, then retry. |
| `join_mismatch` | The export segments did not line up. | Report it, do not retry silently. Offer a draft export. |

`canvas_timeline_edit` failures come back as `{error: {code, op_index, message}}`. Nothing was written.
Codes: `invalid_op`, `overlap`, `track_kind`, `locked`, `limit`, `violation`. Fix op `op_index` and resend the batch once.
A failed generation keeps what already arrived. Retry only the failed item, once, with a changed prompt, and say so.

## Motion findings

| Code | Fix |
| --- | --- |
| `exec_no_network` | Remove fetch, XHR, remote URLs and imports. Use canvas nodes and params. |
| `exec_nondeterministic` | Replace `Math.random`, `Date.now` and timers with `ExecKit.rng(seed)` and timeline time. |
| `exec_webkit_unsupported` | Drop `backdrop-filter`, `mix-blend-mode`, video, audio and WebGL. |
| `exec_param_undeclared` | Declare every `ExecKit.param` key in `params_def`. |
| `exec_param_unused` | Delete the unused param definition. |
| `exec_duration_overrun` | Finish the last tween before `dur` ends. |
| `exec_size` | Fragment is over 128 KiB. Split it into two clips. |
| `text_overflow` | Set `max-width`, allow wrapping, use `ExecKit.fit`. |
| `unsafe_zone` | Move text 8 percent inside the edges and above the bottom 18 percent on 9:16. |

## Checklists

Preview differs from export: it should not. Report it with the clip id and the times, then run `canvas_timeline_look` at that time and compare.
Audio too quiet or ducked wrongly: check the music `gainDb` (about -14 under voice), that `duck` is on only the music track, that the voice track is not muted, then run `timeline_verify` for `speech_over_music` and `silent`.
