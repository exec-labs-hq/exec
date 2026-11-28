# Storyboard: plan, show, approve, then animate

Use this for a collaborative product launch film, or any film where the person wants to approve how it looks before it is polished.
The storyboard is the plan on the timeline: scenes in order, each with a story beat, on-screen copy, a draft length, the clips that show it, notes, and an approval.
The person sees it in the Storyboard panel and decides. You propose and revise. You never approve.

## Order of work

1. **Plan only.** Write the one sentence the film proves, then add one scene per beat. No clips yet.
   Give each scene a short beat, the exact on-screen words, and `plannedDurF`. Total 20 to 30 s for a product demo.
2. **Draft visually.** Give each scene one cheap clip so the board has pictures: a ready block from `video_motion_blocks` placed with `video_timeline_edit`, or a clip the person already added from the local media picker.
   Link each clip to its scene with a `storyboard` `update` that sets `clipIds`. Reuse what exists: do not write new motion yet.
3. **Hand the board over.** Tell the person to open Storyboard, select each scene to jump to its frame, press Render still, and approve what they like.
   You cannot render the still or approve for them. `video_timeline_look` is for your own check and is not stored on the scene.
4. **Wait.** Do not animate or polish until the person has approved the scenes or sent notes.
5. **Revise from notes.** Each note arrives with the scene id, clip ids, frame and the revision the person reviewed. Use the matching procedure below.
6. **Animate.** Approval covers what the person saw. When you improve an approved scene its status becomes `stale`, which shows as "Changed since approval".
   Say which scenes changed and ask for review of those only. Leave every other scene alone.
7. **Add sound.** Use the audio library and generation steps in `music-voice.md`. A sound change to a linked track also makes the scene stale.
8. **Export** only when asked, with `video_render_start` (`export.md`), and only after the scenes the person cares about are approved.

Read the board with `video_timeline_read {"canvas":"<canvas>","include":["storyboard"]}`.
Each scene has `status.revision`, `status.kind` (`plan` while it has no clips, `visual` once it has), `status.approval` (`none`, `approved`, `stale`; a plan approval does not cover a scene once it has clips), `status.actual` (real timing from its clips), `status.keyframe` (the still, and whether it is `current`) and notes with `outdated`.

```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"storyboard","edit":{"kind":"add","id":"hook","beat":"Hook","copy":"Ship faster","plannedDurF":90}}]}
```
```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"storyboard","edit":{"kind":"update","id":"hook","patch":{"clipIds":["<clip>"]}}}]}
```

## Rules for every revision

- Change only the scene you were asked about. Name its clips from `clipIds`; touch nothing else.
- Never send `approve` or `unapprove`. The host refuses both from an agent. Never set `keyframe`; the person's Render still does.
- Board order is explicit. Reordering scenes does not move clips. Moving clips is a separate `video_timeline_edit` batch the person can undo on its own. Do not retime to make the board match, and do not reorder the board to match the timeline, unless asked.
- Notes you wrote are recorded as yours by the host. Add a `comment` to say what you changed, with `reviewed` set to the scene's new `status.revision`.
- A rendered scene's approval depends on everything that overlaps it, not only its own clips: an overlay on another track, the output size, or a track's mute, gain or stacking changes it. Say so when you touch those.
- After a change, read the board again and report which scenes are `stale`. Only the scene you revised, plus any neighbour you were asked to touch, should be.

## Revise a plan-only scene (no linked clips)

1. Read the board. Find the scene by id.
2. Send one `update` with only the fields that change: `beat`, `copy` or `plannedDurF`.
3. Do not place clips yet unless the person asked for the draft. A plan edit changes only that scene's revision.
4. Say what you changed and ask the person to review the plan again.

## Revise a motion clip

1. Read the clip: `video_timeline_read {"canvas":"<canvas>","clip":"<clip>","source":true}`. Keep its `version`.
2. Prefer a `video_timeline_edit` `set` op with `patch: {"params": {...}}` when the text or colour is a declared param. Otherwise edit the HTML you read, not a rewrite.
3. Save with `video_motion_write {"clip":"<clip>","html":"...","expected_version":"<version>"}`. On `stale_version`, read again and redo it. On `would_discard`, tell the person which layers or params would be lost and ask before using `allow_discard`.
4. Keep start and duration unless the note is about timing. Check with `video_motion_check` and `video_timeline_look` at the scene's frame, then read the board.

## Revise a media clip (still or video)

1. Read the clip and, for video, probe it with `video_media_probe`. Look at the frame the note names.
2. For framing, speed, fit or still motion, use one `set` op on that clip: `fit`, `stillMotion`, `speed`, `muteSource`.
3. To swap the picture, use `replace_source` with `"keepTrim": true` and media already in the project. If the right picture is missing, generate it with `video_generate` when the brief calls for original artwork, or ask the person to add their own picture.
4. Keep the clip's start and duration. A `replace_source` must not move neighbours.
5. For sound on a media or music clip, change gain and fades with `set`, and use `music-voice.md` for anything new.
