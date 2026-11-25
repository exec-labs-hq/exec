# Launch film

Use this for a product reveal, a release film, a sizzle or any 15 to 30 second piece that has to feel designed.
Measured from two real release films: Claude Opus 5.5 (20 s, 25 fps) and Kimi (24 s, 30 fps).

## What the best ones do

- **Cut fast, on the music.** 14 to 18 shots in 20 to 24 s. A shot is 1.0 to 1.8 s. Every cut is a hard cut or the one signature transition.
- **One image, one idea, per shot.** No shot explains two things. The film is a rhythm of single ideas, not a tour.
- **Type is the hero.** One sentence is split across shots, a few words each, set large in one typeface. Claude spreads "There's / more to / discover" over three shots, then ends on a quiet wordmark. Kimi uses a giant numeral.
- **Alternate contrast.** Dark, light, dark. Change background every 2 to 3 shots so the eye resets.
- **One accent.** A single saturated color on a neutral field. Kimi uses a red sphere on white and a coral wall.
- **One signature transition.** Glitch, wipe or scale-through. Use it on most cuts so it reads as a style.
- **End on a hold.** The wordmark sits still for 2 to 3 s on a near-black field with one soft glow. No new information.
- **Music leads, no voice.** Instrumental, builds, one lift at about 65 percent of the length. Master near -16 LUFS.

## Build it in a canvas

1. Write the one sentence the film proves. Split it into 3 to 5 beats of at most 4 words.
2. Pick a tempo and cut on it. Frames per beat is `fps * 60 / bpm`: at 30 fps and 120 BPM a beat is 15 frames, and a 1 s shot is 2 beats.
3. Shape first: `settings`, a `music` track, a `motion` track, and pending music. Then write one motion clip per shot or per two shots.
4. Plan the shot list before writing code: second, beat word, background, accent, motion.

| Time | Job |
| --- | --- |
| 0 to 2 s | Hook: the boldest single image or word, already moving at frame 0 |
| 2 to 14 s | Three to five proof beats, one idea each, alternating contrast |
| 14 to 17 s | The product, shown doing the thing, at full frame |
| 17 to 20 s | Wordmark hold, then a 1 s fade of the music |

## Motion rules

- Every shot moves from its first frame. A still image drifts with a slow `scale` from 1 to 1.05.
- Entrances use `power3.out` or `expo.out`, 0.35 to 0.6 s. Never `linear`. Use `back.out(1.4)` once per film at most.
- Stagger words 0.05 to 0.08 s. Land the end state 6 frames before the cut so it reads.
- Exits are cuts, not fades, unless the exit is the signature transition.
- Text is at least 6 percent of the frame height, with 4.5:1 contrast on its background. Keep it 8 percent inside every edge.
- Use the project brand colors and font from chat context; see `SKILL.md`. Do not invent a palette when a brand exists.

## Check

Run `video_motion_check` on every clip, `video_timeline_verify`, then `video_timeline_look` at 8 times including the first frame and the last. One call renders at most 6 timestamps, so batch them: call it twice with 4 times each, for example `[0,2,5,9]` then `[14,20,26,29.5]`.
Fix any empty frame, any text under the contrast floor and any shot that does not move.
