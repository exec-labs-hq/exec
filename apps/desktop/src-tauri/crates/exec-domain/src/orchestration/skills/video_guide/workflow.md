# Workflow: scope, action script, edit protocol

These rules come from how a good motion editor is run: decide the change first, keep what was approved, edit narrowly, then prove both the change and the kept parts.

## Action script

Write it before you place a clip. Keep it short, one entry per shot:

```
Shot 2, 4.0 to 9.0 s: three cards enter one after another, each holds long enough to read.
Change: the second card pushes the first aside.
The viewer understands: the product has three parts, and they stack.
```

- Lead with one sentence: what the viewer goes through, start to end.
- Every key shot states a change and what that change shows. If the only change is a move, a scale or a fade, ask what relationship it reveals. If none, cut the motion or find a better one.
- Motion is designed change and rhythm, not the amount of movement. A still hold, a hard cut or a long take can be right.
- Do not fix quotas: no set number of shots, transitions or effects. Content decides.
- A strong-motion brief needs real events worth watching in the middle and the end, not only an opening animation.
- Facts you cannot support from what the person gave you are concept, and you say so.

## Risk first

1. Build a rough dynamic draft of the whole film before you polish: titles and cards at their real times, even with plain blocks.
2. Check the biggest risk early. For sound-led work, hear the real audio against the picture. For a hand-off between scenes, look at the end of one, the cut, and the start of the next.
3. If the draft shows a structure problem, change the structure. Do not tune easing on a layout that does not work.

## Edit protocol

Use it for any change to a video that already exists.

1. Name the change, the time range, the result wanted, the keep list, and what the change touches next to it.
2. Read the live timeline with `video_timeline_read`. Find the real clip, not the one you remember.
3. Edit narrowly with `video_timeline_edit`: change only the ops that serve the request. Do not rebuild a track to move one clip.
4. Check the target changed. Check every kept item did not: clip ids, trims, track order, gain, captions, brand values.
5. If a clip's start, length or visible beat moved, or a music or voice track's source, trim or offset changed, the old sound-to-picture sync no longer holds. Look and listen again for that span and its neighbours, even when the total length is the same.
6. A text or time change can spill into the next shot. Fix the real effect, then say what else you touched.
7. Text that grew may need a new line break or size. Do not leave it overflowing to keep the edit small.

## Sound

- Music, voice and effects need anchors to the picture: the beat a title lands on, the word a card appears with.
- After a retime, confirm anchors from the picture phase and from the sound event, both ways.
- Voice over big on-screen text: the text may already carry the line. Add captions only when it does not.

## Stop condition

Stop at the stage the person asked for: plan, draft, project, or export. Do not keep adding effects once the film meets the brief.
Report what is done, what you checked, what you could not check, and any limit.
