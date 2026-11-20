# Export and review

Use this chapter when checking real rendered frames on the timeline or exporting a finished video.

## Review frames before saying done

Always inspect the compiled timeline before reporting back:

1. Run `canvas_motion_check` on every motion clip and fix all `error` findings.
2. Run `timeline_verify` through `canvas_call` and resolve warnings or errors.
3. Call `canvas_timeline_look` across representative timestamps: the start (`0`), 25%, 50%, 75%, and the last second. It renders up to 6 timestamps (in seconds) at up to `960` px width and returns one labeled contact sheet JPEG plus `{times, duration_f}`.

```call
canvas_timeline_look {"canvas":"<canvas>","times":[0,3.5,7.5,11.0,14.5],"width":640}
```

Inspect the contact sheet for black gaps, cropped titles, unreadable captions, or abrupt cuts before handing over.

## Export rules

- Call `canvas_render_start` **only when the person asks to export**. When you finish editing, offer export in one short sentence instead of starting it yourself.
- Quality choices:
  - `standard` (default): full chosen resolution (`project`, `1080p`, or `4k`) with balanced H.264 bitrate and AAC 192 kbps audio.
  - `draft`: `720p` at `3000` kbps for a fast check or when free memory is tight.
- Read the returned estimate (`est_s` and `motion_spans`) to the person in plain words (for example, "Export started, about 45 seconds including 2 motion sections").
- Wait with `canvas_render_status` (`wait_s` up to `25`), never by busy-polling other tools. A `wait_s` timeout never cancels the export; call `canvas_render_status` again until `state` is `done`, `failed`, or `cancelled`.
- Cancel immediately with `canvas_render_cancel` if the person asks to stop.
- After `done`: report the duration (`duration_s`) and file size (`size_bytes`), never a filesystem path. Tell the person they can watch the video or show it in Finder from the Console.

```call
canvas_render_start {"canvas":"<canvas>","size":"project","quality":"standard"}
```
```call
canvas_render_status {"canvas":"<canvas>","job":"<job>","wait_s":20}
```
```call
canvas_render_cancel {"canvas":"<canvas>","job":"<job>"}
```

## Failure recovery

| Code | Meaning and next action |
| --- | --- |
| `busy` | Another render or frame check is already running. Wait with `canvas_render_status` or cancel it first if asked. |
| `agent_busy` | Another active run holds the timeline lease. Wait for that run to finish before starting export. |
| `not_enough_memory` | Fewer than 1.5 GB of free memory is available. Suggest `quality: "draft"` or ask the person to close heavy apps and retry. |
| `engine_unavailable` | Media processing is unavailable in this build. Report plainly and stop; do not retry in a loop. |
| `corrupt_media` | A source clip or motion file could not be read. Inspect the named clip, replace its source, and retry once. |
| `disk_full` | Not enough free disk space to write and verify the MP4. Ask the person to free space and retry. |
