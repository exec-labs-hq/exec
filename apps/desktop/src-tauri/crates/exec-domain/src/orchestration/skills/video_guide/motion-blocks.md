# Motion blocks

Use `video_motion_blocks` to browse or search the 21 built-in 2D motion blocks (metadata only, up to `50` rows), then place or update one with `video_motion_write` (`from_block` + `params`) so the person can edit every parameter directly in the timeline inspector.

## Decision table by intent

| Intent | Pick this block | Scope | Good duration | Combines well with |
| --- | --- | --- | --- | --- |
| Hook or opening headline | `title-kinetic`, `title-stack`, or `glass-shard-title` | `full` / `overlay` | `2.5` to `6` s | `logo-sting`, `progress-bar` |
| Identify a speaker or chapter | `lower-third-bar` | `overlay` | `3.5` to `4.5` s | B-roll video, voiceover |
| Emphasize one hero metric | `stat-countup` | `full` | `2.5` to `3.5` s | `bar-chart`, `quote-card` |
| Show ranked growth or comparison | `bar-chart` | `full` | `3.5` to `5` s | `stat-countup`, `end-card` |
| Social proof or pull quote | `quote-card` | `full` | `4` to `6` s | `lower-third-bar`, `end-card` |
| Brand opener | `logo-sting` | `full` | `2` to `3` s | `title-kinetic` |
| Closing call to action | `end-card` | `full` | `3.5` to `5` s | `logo-sting`, fade-out music |
| Interactive product walkthrough | `ui-demo` or `interface-showcase` | `full` | `5` to `10` s | `callout-ring`, `transition-wipe-bar` |
| Highlight a region on video/UI | `callout-ring` | `overlay` | `2` to `3.5` s | `ui-demo`, screen recordings |
| Crisp cut between distinct scenes | `transition-wipe-bar` | `overlay` | `0.5` to `0.8` s | Two `ui-demo` or B-roll scenes |
| A backdrop under overlay scenes | `bg-mesh` (light), `bg-night`, or `aurora-curtain` | `full` | The whole film | Overlay blocks, `transition-wipe-bar` |
| Show a request becoming a result | `card-prompt` | `overlay` | `6` to `9` s | `bg-mesh`, `title-kinetic` |
| Show connected apps feeding a product | `graph-flow` | `overlay` | `7` to `9` s | `bg-mesh`, `chat-thread` |
| Show a question and a sourced answer | `chat-thread` | `overlay` | `8` to `11` s | `bg-mesh`, `graph-flow` |
| Pacing bar for social clips | `progress-bar` | `overlay` | Full video length | `9:16` teasers and explainers |
| Route or map journey | `flight-path` | `full` | `5` to `7` s | `stat-countup`, `end-card` |

## The 21 blocks and key parameters

1. `title-kinetic` (`title`, default `3000` ms): word stagger reveal. Params: `text` (<= 8 words), `color`, `accent`, `size` (`48..120`), `align` (`left|center|right`), `stagger` (`0.04..0.14`).
2. `title-stack` (`title`, default `3500` ms): stacked multi-line headline (`lines` separated by `\n`, 2 to 4 lines), `color`, `accent`.
3. `lower-third-bar` (`lower-third`, default `4000` ms): speaker or feature tag over footage. Params: `name`, `role`, `accent`, `side` (`left|right`).
4. `stat-countup` (`data`, default `3000` ms): animated counter. Params: `value` (number), `prefix` (`"$"`), `suffix` (`"%"` or `"x"`), `label`, `decimals` (`0..2`), `color`.
5. `bar-chart` (`data`, default `4000` ms): clean horizontal/vertical bars from newline `label:value` rows (`3` to `5` bars), `title`, `color`, `max`.
6. `quote-card` (`brand`, default `5000` ms): customer quote (`<= 20` words), `author`, `accent`. Hold at least `0.8` s + `0.35` s per word.
7. `logo-sting` (`brand`, default `2500` ms): SVG ring draw-on + mark or canvas image node id in `logo`, `bg`, `accent`.
8. `end-card` (`brand`, default `4000` ms): closing CTA card. Params: `headline`, `cta`, `url` (display text like `"exec.app"`), `logo` (canvas image node id).
9. `ui-demo` (`ui`, default `8000` ms): turns a canvas `FRAME` into an animated cursor/typing/zoom demo. Params: `frame` (canvas frame or image node id), `steps` (JSON array), `cursor` (`arrow|dot|hand`), `zoom` (`0.5..2.5`). Read `ui-demo.md`.
10. `callout-ring` (`ui`, default `3000` ms): pulsing focus box over video or UI. Params: `x`, `y`, `w`, `h` (percent `0..100` or stage coords), `label`.
11. `transition-wipe-bar` (`transition`, default `600` ms): graphic wipe centered over a cut (`start = cutFrame - 9`, `dur = 18` at `30` fps). Params: `color`, `direction` (`left|right|up|down`).
12. `progress-bar` (`overlay`, default `5000` ms): reading/playback progress bar. Params: `color`, `position` (`top|bottom`).
13. `bg-mesh` (`background`, default `6000` ms): pastel mesh gradient with a fine grid. Params: `bg`, `accent`, `warm`, `grid`, `drift`. Place it `full` on its own track under overlay scenes.
14. `bg-night` (`background`, default `6000` ms): dark glow backdrop. Params: `bg`, `accent`, `glow2`, `grid`.
15. `card-prompt` (`ui`, default `7000` ms): a prompt bar types `prompt`, then opens into a result card. Params: `title`, `lines` (one per line, up to 5), `accent`.
16. `graph-flow` (`ui`, default `8000` ms): a `hub` node links to app cards. Params: `nodes` (one per line, 2 to 8), `accent`. Keep names short.
17. `chat-thread` (`ui`, default `10000` ms): a chat window. Params: `title`, `messages` (lines `you: ...` or `ai: answer | Source, Source`, up to 6), `accent`. Needs about `4` s per exchange.
18. `interface-showcase` (`ui`, default `5500` ms): editorial dashboard reveal with goal meter and staggered activity bars. Params: `headline`, `kicker`, `detail`, `product`, `metric` (`1..100`), `activities` (`label | %`), `accent`.
19. `flight-path` (`overlay`, default `6000` ms): illustrated map route with tracking aircraft and arrival pulse. Params: `origin`, `destination`, `caption`, `distance`, `arrival`, `arc` (`20..160`), `accent`.
20. `glass-shard-title` (`title`, default `9000` ms): iridescent shards fly in, lock into an editable `headline`, then scatter. Params: `headline`, `accent`, `color`, `bg`, `shard_count` (`4..16`), `seed`, `fly_in`, `fly_out`, `stagger`, `tumble`.
21. `aurora-curtain` (`background`, default `2000` ms): luminous night-sky curtains with editable rays and drift. Params: `bg`, `base`, `accent`, `tips`, `intensity`, `curtains` (`1..4`), `speed`, `waviness`, `ray_detail`, `height`, `seed`.

## Brand tokens and updates

Use the project brand palette and font from chat context (`SKILL.md`) so `color`, `accent`, and `bg` match; `from_block` also inherits brand CSS variables automatically. Prefer updating an existing block clip via `video_timeline_edit` (`op: "set"`, `patch: {"params": {...}}}`) when only copy or colors change.

## Exact calls

```call
video_motion_blocks {"canvas":"<canvas>","family":"data","limit":12}
```
```call
video_motion_write {"canvas":"<canvas>","from_block":"title-kinetic","params":{"text":"Ship video on Canvas","accent":"#ff5a1f","align":"center"},"place":{"track":"<motion track>","start":0,"dur":90},"name":"Opening Title"}
```
```call
video_motion_write {"canvas":"<canvas>","from_block":"stat-countup","params":{"value":3.4,"suffix":"x","label":"Faster turnaround","decimals":1},"place":{"track":"<motion track>","start":90,"dur":90},"name":"Speed Metric"}
```
```call
video_motion_write {"canvas":"<canvas>","from_block":"end-card","params":{"headline":"Try Exec today","cta":"Open Canvas","url":"exec.app","logo":"<logo node>"},"place":{"track":"<motion track>","start":330,"dur":120},"name":"Outro Card"}
```
