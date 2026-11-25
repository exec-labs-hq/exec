# UI demos from canvas frames

Use the `ui-demo` block when the person asks for an app walkthrough, feature tour, or interactive UI showcase built from screens on the canvas.

## 1. Prepare the canvas frame

1. Put each screen in its own top-level `FRAME` at real UI dimensions (for example `1280x800` desktop or `393x852` mobile).
2. Give every interactive layer a unique, descriptive layer name (`EmailInput`, `CreateButton`, `RevenueCard`, `FeedList`). Avoid generic `Frame` or `Rectangle` names, because `ui-demo` exports named layers as `data-name="<layer name>"` targets.
3. `video_motion_write` validates every step target against the frame's named layers; if a step names a missing layer, it refuses the write with `exec_uidemo_target_not_found` and lists every available `data-name` on that frame. When no authored frame exists, use `interface-showcase` instead.

## 2. Step vocabulary (`<= 64` steps, timestamps `t` in seconds)

Each entry in `steps` (passed as a JSON array string) uses `Target = { "name": "<layer>" } | { "selector": ".cls" } | { "x": 240, "y": 160 }`:
- `move`: `{ "t": 0.2, "do": "move", "to": { "name": "EmailInput" }, "dur": 0.65 }`
- `click`: `{ "t": 0.9, "do": "click", "on": { "name": "EmailInput" } }`
- `type`: `{ "t": 1.15, "do": "type", "into": { "name": "EmailInput" }, "text": "alex@exec.app", "cps": 14 }`
- `scroll`: `{ "t": 2.8, "do": "scroll", "by": 260, "dur": 0.8 }`
- `zoom`: `{ "t": 3.8, "do": "zoom", "to": { "name": "RevenueCard" }, "scale": 1.35, "dur": 0.7 }` (`"to": null, "scale": 1` resets)
- `highlight`: `{ "t": 4.6, "do": "highlight", "on": { "name": "RevenueCard" }, "label": "+42% MRR", "dur": 1.0 }`

## 3. Timing numbers that feel natural

- Cursor `move`: `0.6` to `0.9` s.
- `click`: allow `0.2` s before typing or zooming.
- `type`: `14` characters per second (`cps: 14`).
- Hold `0.8` s after the final action before the clip ends so the viewer reads the result.

## 4. Recipes

- **Login / signup (`6` s):** `move` to input (`0.6` s) -> `click` -> `type` email at `14` cps -> `move` to CTA (`0.6` s) -> `click` -> `highlight` confirmation badge (`0.9` s).
- **Scroll a feed (`5` s):** `move` to feed list -> `scroll` `by: 280` (`dur: 0.9`) -> `highlight` hero card -> hold `0.8` s.
- **Open a modal or inspect a metric (`6` s):** `move` to trigger -> `click` -> `zoom` `scale: 1.35` onto metric -> `highlight` with `label` -> `zoom` `to: null, scale: 1`.
- **Multi-screen flow (`10` to `14` s):** place one `ui-demo` clip per screen frame back-to-back on the `motion` track and span the cut on an upper `motion` track with `transition-wipe-bar` (`0.6` s).

## 5. Fallback when a frame exports poorly

If a frame relies on complex raster artwork or imported screenshots without named child layers, pass the screenshot/image node id as `frame` (the host falls back to the image asset automatically) and drive `{ "x", "y" }` cursor, `zoom`, and `highlight` steps, or layer `callout-ring` on top.

## Exact calls

```call
video_motion_write {"canvas":"<canvas>","from_block":"ui-demo","params":{"frame":"<screen frame>","cursor":"arrow","zoom":1,"steps":"[{\"t\":0.2,\"do\":\"move\",\"to\":{\"name\":\"EmailInput\"},\"dur\":0.65},{\"t\":0.9,\"do\":\"click\",\"on\":{\"name\":\"EmailInput\"}},{\"t\":1.1,\"do\":\"type\",\"into\":{\"name\":\"EmailInput\"},\"text\":\"team@exec.app\",\"cps\":14},{\"t\":2.5,\"do\":\"move\",\"to\":{\"name\":\"SubmitBtn\"},\"dur\":0.6},{\"t\":3.2,\"do\":\"click\",\"on\":{\"name\":\"SubmitBtn\"}},{\"t\":3.5,\"do\":\"highlight\",\"on\":{\"name\":\"MetricCard\"},\"label\":\"Live\",\"dur\":0.9}]"},"place":{"track":"<motion track>","start":0,"dur":150},"name":"Signup Demo"}
```
```call
video_motion_check {"canvas":"<canvas>","clip":"<demo clip>"}
```
