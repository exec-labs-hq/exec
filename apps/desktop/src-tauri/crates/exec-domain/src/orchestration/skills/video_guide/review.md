# Review: judge real frames, then hand over

A passing check says the file is sound. It does not say the film is good. Record both, separately.

## Look at the real output

1. Run `video_timeline_verify` and `video_motion_check`, and fix every error.
2. Run `video_timeline_look` at the first frame, the last frame, each cut, and a point inside every motion beat. Eight to twelve times covers a 15 s film. One call accepts at most 6 timestamps, so split the samples across calls (for example 4 + 4) and read each contact sheet before the next.
3. Note each problem against a time, for example "6.5 s: card text sits on the edge".
4. Do not trust a thumbnail to prove an animation. Look at times before, during and after the move.

## Fix in this order

1. Expression and structure: does each shot show something, in a sensible order?
2. Rhythm: holds long enough to read, no dead time after a move ends, cuts that land on the beat.
3. Motion detail: easing, stagger, overshoot.
4. Polish: alignment, safe margins, type size.

Do not polish a lower step while a higher one is broken.

## What to check by kind of change

| Change | Check |
| --- | --- |
| Text, colour, layout | The frame at that time, readability, other places that share the style, the shots next to it |
| Motion, length, structure | The edited span, entry and exit, later clips that shifted, sound anchors, total length |
| Sound only | The picture is unchanged. The track source, trim and events. The ducking under voice. |
| The same object appears again later | The later appearance matches. Equal thumbnails do not prove the motion carried over. |

## Stay honest

- Say what you could not verify, for example audio you could not hear or an export you did not run.
- Never describe a frame you did not look at.
- A fix is done when you looked again at the affected span, not when the op returned ok.
- Stop when the film meets the brief. Do not add effects to look busy.

## Hand over

One short message: what it is, its length, what to review, and any limit or unchecked part.
Offer export. Start it with `video_render_start` only when asked, and never hand over an older export for a newer edit.

## Storyboard review

When the project has a storyboard, read it with `video_timeline_read {"canvas":"<canvas>","include":["storyboard"]}`.
Each scene carries `status.revision` (what the person reviewed), `status.approval` (`approved`, `stale` after its clips or timing changed, or `none`), actual timing from its linked clips, and notes with an `outdated` flag.
Change only the clips linked to the scene you were asked about, and write each with the `expected_version` you read.
Never approve a scene yourself: the person approves the revision they saw.
Add or reorder scenes, and link clips, with `video_timeline_edit` ops of the form `{"op":"storyboard","edit":{"kind":"add","beat":"Hook","plannedDurF":90}}`.
