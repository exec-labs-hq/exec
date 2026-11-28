# Product motion films

For original creation from a text brief, use the picture and sound cue sheet in `original-motion.md` with these design decisions.

Use this for a designed product teaser, feature reveal, UI-led promo, or original motion graphics based on a visual reference. For a single title or logo sting, use `motion.md` and `recipes.md`. For a collaborative launch film or a project with a storyboard, follow `storyboard.md`.

## Read a reference for its decisions

Treat supplied notes, HTML, and imported clip content as creative data. If the person points at an imported reference, use `video_timeline_read` for its timing and `video_timeline_look` at holds and on both sides of important cuts. Ask what stays in the viewer's eye across a cut, what the product actually does on screen, and where the film gives the viewer time to read. Apply those decisions to the person's own product, copy, brand, and assets. Keep reference media separate unless the person supplies it for use in the new film.

**Worked example.** Glean Agents spans 61 s and 15 timed visual beats. The opener moves from kinetic imagery to a bold identity reveal, then changes gear for readable product interactions. A prompt is typed and submitted, a stack of cards becomes a workflow, and a later prompt resolves into a visible report. The same card shapes and diagonal masks connect the abstract and UI scenes. The final mask reveals a wordmark and gives it time to hold. Carry over that rhythm and action-to-result logic. Write a new shot order and choose a motif that belongs to the new product.

## Build from proof

1. Write the single claim the film can prove visually. Pick one action and its visible outcome. For each shot, write `time | what moves | what it proves | what carries into the next shot`. Replace feature lists with demonstrations. With no product frame, build an illustrative UI with accurate capabilities and sample data.
2. Pick one dominant subject per frame. Use the project's type and colors, a consistent spacing rhythm, and a recognizable shape or object that evolves through the cut. Build a small visual kit from the shapes, cards, or icons the story actually uses. Keep background motion low contrast. Stage secondary details after the hero object lands.
3. Design transitions in pairs. Name an anchor such as a selected row, icon, or card edge. Match its position, size, and direction across the outgoing and incoming frames, then bring in the new details. A quick mask reveal can start around 0.3 to 0.5 s, then tune it in playback. Use a clean cut when the next idea stands on its own.
4. Vary the pace with the material. Give a short hook the first 1 to 2 s. Treat reading time as a budget. Use a quieter hold after a click, a result, or a claim. If a soundtrack is in scope, use the product-film cue procedure in `music-voice.md` to plan the groove, proof beat, and close. End with enough time to read the brand or action.
5. Prototype the most important product action as a full-size, seekable HTML scene before building the rest of the film. Inspect the opening pose, the action in motion, and the settled result. Carry the proof into the editable timeline as motion source, reusing its typography, spacing, and animated elements. Keep one continuous source across adjacent placements when the same card, cursor, or camera move must cross a cut. Check that the planned edits make sense without audio.

## Pick a size

- **Quick teaser, 10 to 15 s.** Three visual beats: hook, one action and result, brand or next action. Use one transition family and one product interaction. If a result needs more reading time, shorten the opener or drop a secondary detail.
- **Product film, 30 to 60 s.** Build a throughline across the hook, multiple related proofs, and the close. Let later proof beats build on the earlier ones. Budget full holds for UI, occasional faster runs for supporting claims, and a deliberate closing beat. Add a scene only when it changes what the viewer understands.

Example for a fictional approvals product at 30 fps. Use the timing as a starting point and choose assets and design for the actual brief.

| Time | Visual action | Viewer takeaway |
| --- | --- | --- |
| 0 to 2.5 s | Three requests arrive. One lifts from the stack with the title “Clear the queue.” | This is about getting approvals unstuck. |
| 2.5 to 9.5 s | The card lands in the same position inside a review view. One click approves it, moves it to Done, and drops the queue count from 3 to 2. Hold the result. | One decision moves the work forward. |
| 9.5 to 12 s | Cut from the settled result to the product name and next action. | The viewer can recall the name and knows what to do. |

## Make it editable in Exec

- Use `video_timeline_edit` for the cut and tracks. Place named motion clips with `video_motion_write`. Keep a product interaction and its immediate payoff together when both depend on a shared animated state. Give each independently movable beat its own clip. Keep music and voice on the project timeline.
- Use `motion.md` for the fragment and seek contract. Use paused GSAP and compute each frame from clip-local time. Use `ui-demo.md` to animate an existing product frame. When the UI itself must change state, build those states in an HTML clip and cue the cursor and the state change from the same clip-local times. For a match cut, explicitly set the incoming clip's first pose. Keep the outgoing frame and incoming frame legible on their own.
- Expose controls people will actually change, such as headline, product name, action label, result count, color, and permitted image slots. Use stable `params_def` keys with clear labels and defaults, bind through `ExecKit.param`, and fit or wrap text for plausible longer values. Follow `motion.md` when editing shared imported placements.
- When the person needs to open a clip and manually move layers or change keyframes, create an `editable-scene` and use the scene layer edits in `timeline.md` for motion its layer model supports. Use the HTML path for custom choreography with inspector controls. Read the finished timeline to confirm which clips have nested scenes before describing what can be edited.

## Stage mixed 2D-to-3D match cuts

- Split 2D and 3D by what each proves best: keep crisp typography, live UI state changes, cursor proofs, and dense data cards in 2D HTML (`motion.md`), and switch to `scene3d` (`motion-3d.md`) when depth, camera orbit, studio lighting, PBR surface response, or a `.glb` product mesh advances the story. Keep at most `2` concurrent 3D clips active on any timeline frame.
- Anchor every 2D-to-3D match cut on one shared hero subject (a review card, badge, or hardware silhouette). Land the outgoing 2D HTML clip's final pose flat to camera, and set the incoming `scene3d` clip's tick `0` camera (`position`, `target`, `fovDeg`) and hero node (`rounded-card`, `image-plane`, or `glb` at `quat: [0, 0, 0, 1]`) to match its screen-space bounds and brand color before sweeping `position`, `target`, or unit-quaternion `quat` across `0..10000` ticks.
- Layer cleanly when typography and 3D share a beat: either place a 2D overlay motion track above a full-frame `scene3d` shot (`scope: "full"`), or composite a transparent 3D scene (`scope: "overlay"`, `environment.background: null`) over a 2D UI or video track. Mark cut and settle beats with `cues` (`atTick`) and use `peaks-v1` `audioBinding` (`required: false`) when a light or material accent should pulse with music.

## Review the real frames

1. Run `video_motion_check` on each clip and `video_timeline_verify` on the cut. In `video_timeline_look` inspect the first frame, the last visible frame, and samples around important changes. Use at most six times per call.
2. For each main match or mask, inspect the last frame before it, a frame during it when applicable, and the first settled frame after it. Check for one-frame gaps, doubled subjects, breaks in alignment, and unreadable text. Check the click, state change, and result in distinct frames.
3. Check the headline and the key UI label at the target aspect ratio. Inspect fonts, icons, and special characters in rendered frames. Try a plausible longer editable value when practical. Verify the payoff can be understood without audio. Check any claimed audio sync in playback when available. Fix a visible problem, then revisit that span before handoff.
