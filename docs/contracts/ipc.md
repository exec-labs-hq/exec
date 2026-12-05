# Interface Contract: Tauri Desktop IPC

Interface contracts governing commands invoked between `apps/desktop/ui/platform/tauri/` and `apps/desktop/src-tauri/`.

## Command Envelope Convention

Frontend request via `invokeFinite<T>`:
```ts
invokeFinite<T>(commandName: string, payload?: Record<string, unknown>): Promise<T>
```

### Domain Endpoints

| Domain | Tauri Command Prefix | Rust Handler Module | Frontend Platform Client |
| :--- | :--- | :--- | :--- |
| **Projects** | `projects_*` | `src-tauri/src/projects/` | `ui/platform/tauri/projects/` |
| **Terminal** | `terminal_*` | `src-tauri/src/terminal/` | `ui/platform/tauri/terminal/` |
| **Harness** | `harness_*` | `src-tauri/src/harness_host/` | `ui/platform/tauri/harness/` |
| **Files** | `fs_*` | `src-tauri/src/fs/` | `ui/platform/tauri/files/` |
| **Git** | `git_*` | `src-tauri/src/git/` | `ui/platform/tauri/git/` |
| **Auth** | `auth_*` | `src-tauri/src/auth/` | `ui/platform/tauri/auth.ts` |
| **Voice** | `voice_*`, `onboarding_*` | `src-tauri/src/voice_input/`, `src-tauri/src/voice_settings/` | `ui/platform/tauri/voice.ts`, `ui/platform/tauri/voice-settings.ts`, `ui/platform/tauri/onboarding-voice.ts` |
| **System permissions** | `permission_status`, `request_permission_setup`, `reveal_accessibility_app` | `src-tauri/src/permissions.rs`, `src-tauri/src/permissions/` | `ui/platform/tauri/permissions.ts` |
| **Companion** | `companion_*` | `src-tauri/src/companion/` | `ui/platform/tauri/companion.ts` |
| **Problem report** | `diagnostics_export` | `src-tauri/src/system/problem_report/` | `ui/platform/tauri/diagnostics.ts` |
| **Metrics** | `metric_record`, `metrics_enabled`, `set_metrics_enabled` | `src-tauri/src/metrics/` | `ui/platform/metrics/`, `ui/platform/tauri/privacy.ts` |

The project sidebar's local Git and hosted pull request commands follow the
[source control contract](source-control.md).

### Local backups

Settings > Privacy & Data reads the device's preferences with
`storage_backup_preferences` and patches them with
`storage_set_backup_preferences {enabled?, interval_days?}`. Both return
`{enabled, interval_days}`. Automatic backups start off and the interval defaults
to 30 days. The daemon accepts 30-day increments from 30 through 360 and persists
both preferences independently of database restore. An interval change takes
effect immediately and is measured from the current backup. Turning backups off
pauses automatic creation and leaves the current `exec-current.db` in place.
`storage_reclaim` deletes only the retired, dated automatic backup files after
confirmation in Settings. It preserves the current backup and migration safety
copies. A removal failure returns `storage_reclaim_failed`. After removal it
returns the updated storage measurement, or `storage_unavailable` if that
measurement fails.

### Inactive worktree cleanup

Settings reads `storage_worktree_cleanup` and saves `storage_set_worktree_cleanup {days}`.
Both return `null` (off) or one of `15`, `30`, `60`, and `90`. The preference is
private to the current account on the device and persists independently of a database
restore. Cleanup only considers linked worktrees allocated by Exec. It waits for a
quiet period after all clients and accepted requests disconnect, protects local files
and active or ambiguous worktrees, and records an archive before Git removes a checkout.
The existing Archive view restores saved worktrees. The packaged macOS daemon stays
alive after Exec quits to run this maintenance. Development and isolated QA daemons
stop with their parent app and cannot run maintenance after it exits.

### Usage data and renderer metrics

`metric_record`, `metrics_enabled`, and `set_metrics_enabled` are registered in `shell` scope (`lane: "shell"`, `area: "shell"`).
Settings > Privacy & Data reads the current consent state with `metrics_enabled` and updates it with `set_metrics_enabled {enabled}` via `invokeFinite`.
Both commands accept only the Console window and return `{enabled: boolean, lockedByEnvironment: boolean}` (or a `ServiceError` when metrics state is unavailable or the consent marker cannot be persisted).
`DO_NOT_TRACK=1` and `EXEC_METRICS=0` lock collection off (`enabled: false, lockedByEnvironment: true`) for the whole process regardless of the saved marker.
Turning usage data off writes the `disabled` marker in the metrics directory and discards unsent in-memory deltas, child spool files, and `pending.json`.

`metric_record {event: {name, labels?, value?}}` (strict fields, `value` defaults to `1`) is fire-and-forget from `ui/platform/metrics/` and deliberately bypasses `invokeFinite` so instrumentation never times out or reports on its own failure.
Native admission accepts only primary webview callers (the Console and detached workspace windows, refusing embedded browser or untrusted webviews) and restricts `name` to renderer-origin catalog metrics (`exec_ui_*` and `exec_app_ipc_timeouts_total`).
Any unknown, non-renderer, or invalid sample is counted as a refusal and dropped without returning an error to the caller.

### Problem report

`diagnostics_export {}` is a finite shell command for the Console's primary
webview. It saves a redacted ZIP under 20 MB to Downloads with owner-only
permissions, publishes the final filename after writing is complete, and returns
`{fileName, issueUrl}`. The manifest records omissions. One native export can
run at a time, even if the webview times out or remounts. ServiceError codes are
`forbidden`, `busy`, `downloads_unavailable`, `prepare_failed` and `save_failed`.

The Console opens the GitHub issue draft with only Exec version, build channel
and macOS version prefilled. The ZIP stays on disk until the person attaches it.
GitHub uploads the attachment immediately when added and attachments in public
repositories are accessible without authentication. Submit publishes the issue.
If opening the browser fails, the Console can retry with the saved draft link
and ZIP. [GitHub attachment behavior](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/attaching-files)

### Accessibility recovery

`reveal_accessibility_app {}` is a finite macOS command for the Console's primary webview.
Finder selects the running application bundle, so a person can add that exact copy in System Settings.
It accepts no path and never changes the grant. `permission_status` and `perms:changed` remain the source of grant state.

### Spoken replies

With spoken replies on, `voice:transcript` carries `delegationId` for a request the person made by voice.
The Console sends the text to the bound conversation like typed text, follows that turn, and reports with `voice_delegation_update {delegation_id, kind, text}` where `kind` is `progress`, `say`, `status`, `done` or `failed`.
`status` is a note on what the agent is doing now (what it said it would do, and its latest step, never its answer or reasoning): the voice says it in its own words only if it is quiet, and drops it otherwise, so it is never held for later and never spoken twice.
`text` is clipped to 4,000 characters natively and spoken in a shortened form by the voice host.
`bind_conversation` carries `spoken_replies`, and `voice_settings_set` switches it on the open conversation without rebinding.
Without `delegationId` a transcript is plain dictation and nothing is reported back.

Voice settings are read and saved by the Console through `voice_settings_get {}` and `voice_settings_set {preferences: VoicePreferences}`.
Both commands return `VoiceSettingsView`:
```ts
type VoiceScreenTool = 'pencil' | 'area';
type TalkKeys = 'left_option' | 'right_option';
type DictateKey = 'left_control' | 'right_control';
type WakeStatus = 'unsupported' | 'off' | 'preparing' | 'listening' | 'unavailable' | 'needs_microphone';

interface VoicePreferences {
  enabled: boolean;
  talkKeys: TalkKeys;
  screenTool: VoiceScreenTool; // defaults to 'pencil'
  voice: string | null; // null or a catalog voice name
  spokenReplies: boolean;
  wakeWord: boolean;
  dictation: boolean;
  dictateKey: DictateKey;
  dictationLanguage: string | null; // null or a validated BCP-47 tag
  dictationSounds: boolean;
}

interface VoiceSettingsView {
  preferences: VoicePreferences;
  active: boolean;
  voices: string[];
  wakeStatus: WakeStatus | null;
}
```
Holding the configured Option key arms a transparent layer over the display under the pointer during push-to-talk or an active hands-free call.
The native selector at the top of the display switches tools (`Magic Pencil` first, `Select Area` second) for the current hold; each new hold starts with the saved `screenTool` (`'pencil'` by default).
Magic Pencil attaches the display with the stroke painted on it. Select Area captures only the pixels within the dragged rectangle. Both use the `screen_image {mime_type: "image/jpeg", data}` host message (base64, at most 360,000 characters).
The key release that follows a drawing is held back, for at most 2.5 seconds, until the picture has been written, so the voice has it before its question ends.
A pencil drag must travel at least 12 points. An area selection must be at least four points wide and tall. A click captures nothing.
The same picture is saved as `~/exec/overlay-drawings/drawing-<ms>.jpg` (owner-only, newest 50, at most 7 days).
The `voice:transcript` event (`{messageId, text, createdAt, conversationId?, delegationId?, drawing?}`) of a request handed to the coding agent carries `drawing: VoiceDrawingPayload | null` once, when the person shared a picture for that question:
```ts
interface VoiceDrawingPayload {
  path: string;
  app: string;
  window: string;
  display: string;
  tool?: 'pencil' | 'area';
}
```
The Console adds one line to the hidden brief (never the chat) naming the file and whether it came from a Magic Pencil mark or a Select Area crop.
Escape cancels a drawing.

During first-run setup, global voice shortcuts stay locked via `voice_keys_pause {paused: true, lease?}` and only the Console may drive onboarding practice commands:
```ts
type OnboardingDictationGesture = 'down' | 'up' | 'abort' | 'cancel' | 'leave';
type OnboardingVoiceGesture = 'ptt_down' | 'ptt_up' | 'handsfree_lock' | 'screen_context' | 'end' | 'leave';
type OnboardingRefusalReason = 'signed_out' | 'not_onboarding' | 'disabled' | 'microphone_permission' | 'unavailable';

interface OnboardingGestureResult {
  accepted: boolean;
  reason?: OnboardingRefusalReason; // present only when accepted is false
  screenContextShared?: true; // present only when screen context was accepted
}
```
- `onboarding_dictation_gesture {gesture: OnboardingDictationGesture} -> OnboardingGestureResult`: emits `dictation:pill {pill}` and `dictation:onboarding {takeId, text}`.
- `onboarding_voice_gesture {gesture: OnboardingVoiceGesture, screen_image?: BoundedPracticeImage} -> OnboardingGestureResult`: emits `state:changed {state, mode, session_id}` (`session_id: "onboarding-voice"`, with `mode: null` on post-release `speaking` and `on_call` transitions) and `voice:caption {sessionId, role, delta}`.
- `BoundedPracticeImage` enforces a strict `64,000`-character serde deserialization bound before allocating a heap string and validates canonical base64 JPEG framing (`0xFF 0xD8 0xFF` SOI through `0xFF 0xD9` EOI). `screen_image` is admitted only on `ptt_up` during an active hold or on `screen_context` while hands-free is locked and `voice_keys_pause` is active; practice uses only the in-memory sample report image.

### Voice destination

Spoken work goes to one of two destinations, shown on the call.
**Tasks** is the default: a Personal task is continued if one is on screen, otherwise a new one is created with the agent Home would use.
An explicit agent or model change on the call starts a new Task on the next spoken request when it differs from the open Task; existing work keeps its original binding.
Picking the current agent without a model continues the Task's actual model.
**Project** is the open project: the chat that is open is continued with its own agent, and a different agent picked on the call starts a new chat.
The agent for a project is resolved in this order: a pick on the call, the chat already open, the project's saved voice agent, the agent used last if it is ready, the first ready agent.
A chosen agent that is not ready is named to the person and never replaced.

`bind_voice_conversation` takes an optional `conversation_id`. With none, the call is not tied to a chat and the Console decides where each request goes. The key is omitted, never sent as null.
Binding is kept while voice is on, on every screen. Moving between screens during a call moves the recorded chat without hanging up.

The saved agent is owned by the core service through `voice_project_agent_get`, `voice_project_agent_set`, and `voice_project_agent_clear`.
Their payloads are strict (unknown fields are refused) and never carry the person, which always comes from the authenticated transport.
Call accounting uses a native-only `VoiceRecord` frame on the authenticated core connection. The shell retains the verified user at credential admission; Core echoes its monotonic `auth_generation` on `realtime_session_started`. A missing or unknown admission cannot claim a call. End and late usage retain the original owner, including after logout or account changes. This retained identity can authorize accounting only; renderers cannot invoke `voice_realtime_record` or outbox operations.
Native credential publication is fenced by the auth transition lock. A user change discards pending voice intents and sends `auth_cleared` before replacement credentials; a same-scope refresh preserves the call. Clear closes capture and pending connections and aborts lessons without cancelling admitted background work.
`realtime_sessions.conversation_id` is optional (schema v75), and a call without a chat is still recorded and metered.

### Voice task status

The voice answers "how is it going", "what were we working on" and "is it done" with the `task_status` function, including for work from an earlier call or from before the app restarted.
The shell answers it itself: the call never goes through the Console page, and the coding agent is never asked, so it is instant and cannot disturb a running task.
It calls the core operation `harness_voice_task_digest` (payload `{about?}`, strict, the person always comes from the authenticated transport) within 3 seconds.
Past that, or when the engine is down, the voice is told status is unavailable and says so plainly.
The answer is a read-only summary derived from the ledger, never a second stored copy: up to 6 recent chats, open ones first, each with where it is (project or Tasks), title, agent, the latest request and the first one, state, how long it has run or been quiet, the number of steps, the last 5 steps and the agent's latest words, every text clipped.
`about` narrows the answer by project, title, agent or request words; when it matches nothing, `aboutMatched` is false and all recent tasks are offered.
The read uses its own read-only connection, so it never waits for a ledger write.
`working` is reported only while the Host is running a turn for that chat. A turn left open by an earlier run of the app is `unknown`, and the person is sent to the chat.
The index `conversations_user_recent_idx` (schema v76) keeps the recent-chats read the same cost however much history exists.

### Voice open, stop, steer and the thinking cue

The Console answers `open`, `stop_task` and `steer_task` itself, like the other desktop-owned voice functions.
`open {screen?, project?}` brings the Console forward on one of its route keys, a project's workspace, or the conversation the latest spoken request went to; it never changes where work goes.
`stop_task {}` interrupts only the newest spoken request of the current call that is still running, through the same `harness_session_interrupt` as the chat's stop button; typed work is never reachable from it.
`steer_task {idea}` adds the person's idea to the newest spoken request of the current call that is still running, through `harness_session_steer {conversation_id, text}`.
The operation names the newest open turn, so an idea meant for one turn never lands in the next, and returns `{delivered, reason?}`.
It reaches the agent through the Harness Host's `session.inject`, which `harness_session_steer` sends only to a harness with `midTurnInput` of `steer`, so nothing is interrupted and nothing is restarted.
`reason` is `no_active_turn` (the turn ended) or `unsupported` (the harness cannot take input mid-turn); the voice says so and the running work carries on.
A delivered idea is kept in the conversation as a user message in the turn it joined.
The voice says it was passed along, never that anything has changed.
The voice host sends `awaiting_reply` at most once per spoken question, 2.2 seconds after it was sent with nothing audible yet, and the shell plays the thinking cue for it.

A conversation takes one request at a time.
A send claims its conversation first and is refused with `conversation_busy` before anything is saved when the Host is already running a turn for it, or another send of it is still being delivered.
The voice tells the person the agent is still on the last request.
No failed turn is left in the chat.
A chat is busy only when the Host is running a turn for it and the ledger still shows that turn open.
The ledger alone would lock a chat forever after a restart, and the Host alone would refuse a send that lands just as a turn ends.

### Floating call pill

While a call is live and the Console is not the window in front, the call pill floats above other apps in its own small window (label `companion`).
Only one pill shows at a time.
With the floating widget enabled, live controls remain at the selected desktop corner even while the Console is in front.
With the widget disabled, the existing focused-sidebar presentation remains available.
The Console owns the call.
It sends the pill's state with `companion_sync`.
A live state shows the full controls; `null` with optional `launcher:true` shows a 40 x 32 point corner tab containing a 24 x 18 Baymax face, and `null` without that flag hides the window.
The tab touches both desktop edges, with top corners below the menu bar and bottom corners at the physical display edge; only its inward-facing corner is curved.
It has no transparent outer inset.
The anchored face has a continuously moving gaze with automatic double blinks, either wink and smiling eyes on a 7.8-second cycle.
Motion continues during hover and while voice starts; reduced motion keeps the face still.
The flag defaults to false for older callers.
Settings > Voice can hide the idle widget on this device without changing microphone or live-call state.
The shell owns placement.
`companion_corner()` returns `top-left`, `top-right`, `bottom-left` or `bottom-right`, and `companion://corner` reports changes independently of call state.
The page subscribes before reading the initial corner and does not paint the idle shape until its orientation is known.
`companion_drag()` starts a native drag and records explicit user intent; it is refused while a picker is open.
Native tracking feedback uses `companion_drag_feedback()` and `companion://drag`, both `{revision, dragging}`.
The ordered revision prevents a delayed read or old completion from clearing newer feedback.
On macOS, dragging shows four neutral 48 x 40 point desktop corner targets, with the nearest destination emphasized, in a click-through native panel below the widget.
It tracks the actual window during Cocoa's tracking loop, without dimming the desktop, changing the widget's level or using accent-colored borders.
The widget uses a grabbing cursor; its size, corner shape and eye motion stay unchanged.
Keyboard focus retains a visible neutral outline.
Feedback ends after native release/settling or a start failure, without relying on a DOM pointer-up; native hints also have bounded cleanup if the window disappears or completion is delayed.
A native worker waits for release and an 80ms quiet move burst, reads the final frame, snaps to the nearest corner and saves the result outside the OS callback.
The macOS tab uses status-window level and permits physical edge placement; expanded call controls return to normal floating level.
The pill sends its controls back through `companion_action`, which the shell forwards to the Console as `companion://action` (`mute`, `unmute`, `end`, `open_console`, `stop_lesson`, `start_voice`).
`start_voice` is admitted only for an enabled idle launcher and goes through the Console's existing call action without activating the Console.
Pending starts are deduplicated; idle never means the microphone is open.
`open_console` first brings the Console to the front in the shell, then reaches the Console like the others, because only the Console knows which conversation the latest spoken request went to.
It shows that conversation, or only the Console when no request has been spoken yet.
Optional `choices` (at most 32 of `{id, name}`, each bounded to 80 Unicode characters without control characters, ids unique) and `selected` (an id in `choices`) let the pill offer where spoken work goes.
The Console builds the list: Tasks first, then the projects voice can reach, always including the current place.
Optional `agents` (at most 32 of `{id, name}`; ids unique, and `agent.harnessId` must be one of them) lets the pill offer which coding agent does the work.
Optional `models` (at most 96 of `{id, name, isDefault?, efforts?}` for the current agent only, each rung `{id, name}` with at most 8 per model; ids unique), `model` (an id in `models`) and `effort` (a rung of that model) let the pill offer which of that agent's models does the work and how hard it thinks.
The Console builds the lists from the ready agents and the catalog the Composer remembers for the current agent, and marks the model the call resolved (the agent's default when none is named).
A bound Task's known catalog remains visible through an inventory refresh, without authorizing discovery for an absent agent.
An open Task does not restrict the next request's agent or model choices.
When inventory no longer lists the bound managed agent, its identity remains a no-op selected row alongside ready replacements.
This preserves native selected-membership validation without authorizing a new session for an unavailable agent.
The pill draws them with the same agent list, effort popover and model list as the prompt box, so the two cannot differ.
Native controls and ready menus paint without an entrance opacity animation or transition; a paused background WebKit animation clock must never hide microphone controls or choices.
Picking an agent or model uses the same choice as the destination: a project remembers it for the call, and Tasks remembers the explicit pick and changes the agent Home would use.
Effort is the model's own ladder and is shared with the Composer, so a rung picked on the pill is the one typed messages use, and spoken requests carry the same effort the Composer would send for that model.
All text is bounded to 80 Unicode characters without control characters, and the whole state is refused if `model` is not listed or `effort` is not one of that model's rungs.
The pill sends a pick through `companion_choose(kind, id)` with `kind` one of `place`, `agent`, `model` or `effort`, which the shell forwards to the Console as `companion://choose` (`{kind, id}`) only when the id is in the last list it was given for that kind (an effort only for the current model); the Console turns it back into a destination or agent itself.
`companion_menu_side(extra)` says which side of the pill, `above` or `below`, a menu of `extra` points would open on, and changes nothing, so the page can lay itself out for that side before the window grows.
`companion_menu(extra)` makes the pill's window `extra` points taller (0 to 360; 0 restores it) so its destination, agent or model menu fits (only one is open at a time), in a single native frame change so the pill does not move, and returns the same side.
While a menu is open the shell watches the mouse buttons and sends `companion://dismiss` to the pill when one goes down outside its window, because the pill never becomes the key window and would not otherwise hear of a click elsewhere.
After a call, the controls fade for 180ms; after 220ms the native window shrinks to the idle shortcut or hides.
A newer state cancels an older pending transition.
Resizing preserves the selected corner: expanded controls grow inward within the monitor's usable area, clear of the Dock and menu bar; idle restores the tab to the desktop edges.
The renderer always keeps the idle tab at its compact dimensions, including during the native resize interval.
It changes only the window's size and place; the pill's remembered position stays the pill's own.
The shell keeps the last state so a window that opens late draws the right thing.
`companion-position.json` persists full-pill-normalized logical coordinates for display selection and an optional explicit `corner`, committed together.
Legacy `{x,y}` files remain readable and project to the nearest corner; first use defaults to bottom-right.
A missing display selects a reachable display while preserving an explicit saved corner.
Each command checks its caller: `companion_sync` accepts only the Console, the others only the pill.
The state is validated natively: a known live call state, and a short single-line destination.
Optional `endFailed` defaults to false; an unsuccessful End leaves the live call visible with a retry action.
Lesson Stop remains available while muted.
Optional `agent` contains `harnessId`, `harnessName`, and an optional paired `modelId` and `modelName`.
Each name/id is bounded to 80 Unicode characters without control characters.
The Console resolves this identity from the same project or Tasks selection used for admission; unresolved identities are omitted.
The companion renders compact harness/model marks with the full names in an accessible tooltip.
Older state payloads without `agent` remain valid.
The window is a non-activating panel on macOS, so using it never pulls focus from the app in front.
If the pill cannot be shown while a call needs it, the Console ends the call, so an open microphone is never unseen.

Positions are in logical points, because screens of different density report pixels in their own scale.

### Call states

The voice host reports `connected` when a spoken call is up and nobody is talking, which the app calls `on_call`.
It keeps the call on screen between turns and while muted.
`end_call` (host message, sent by `end_session`) hangs up the call; the next time the person talks, a new one starts.
A call with no activity for 45 seconds hangs up by itself.

### Lessons

An agent teaches by voice with a lesson: one `exec-ui` block of scenes in its reply.
Exec says each scene's sentence and shows the scene when its sentence is heard.

```text
person asks by voice -> Console delivers it, calls screen_grant_begin(conversation, lease), and the voice hand-over begins
agent writes a reply holding <lesson><scene say="..."> -> the transcript streams it -> Console opens that chat
Console conductor -> voice_narrate(scene line) -> voice:narration started -> the scene is shown
```

- **Where a lesson lives.** In the assistant message, so it is saved, replayed and searched like any reply.
  There is no lesson artifact, overlay window or lesson command.
  A lesson that is not part of a spoken request is not spoken: the person steps through its scenes themselves.
- **Spoken only for a spoken request.** A lesson is spoken only while a spoken request is being worked on in its conversation, from the hand-over to the turn's end.
  The conductor outlives the view that shows it, so a transcript row that unmounts neither restarts the lesson nor silences it.
  Taking over with Back or Next, the pill's `stop_lesson`, Escape, or the call ending stops the voice and leaves the microphone alone.
- **The Console comes to the lesson.** When the agent's reply first holds a lesson, the Console opens the conversation the spoken request went to and comes to the front.
  The voice stays in the background and keeps the person company with the agent's progress notes until the first scene is ready.
- **Results wait for the lesson.** A progress note or result of the same request is held until the lesson has been heard, so nothing talks over it.
  A result made of views is spoken as its words only, or as a pointer to the screen when it was all picture.
  When the person ends a lesson early (speaking over it, Escape, the stop button or taking over), its request still ends but its result is not said: they have moved on, and it would be heard as the answer to what they ask next.
  A failure, and the results of other requests, are still said.
- **Scoped screen reading.** `screen_read` is listed as acting outside Exec, so external clients are refused unless allowed.
  A call works only for the conversation named by the verified call identity, only while a live voice call is active and at least one `screen_grant_begin` lease on that conversation remains open, and only while the account that granted it is still signed in.
  Ending a lease with `screen_grant_end` releases only that lease (leaving a short-lived tombstone if `screen_grant_end` arrives before `screen_grant_begin`), and all grants are cleared on call end, Console reload, MCP disconnect, or account change, with a 20-minute backstop and at most eight conversations at once.
  Looking never edits files, and a refusal tells the agent why in plain words.
- **Screen reading.** `screen_read` checks the grant and account owner both before and after display capture, discarding the pixels and text if the grant ended mid-capture.
  It captures the display under the pointer with ScreenCaptureKit, without Exec's windows, reads the words on this computer with Vision, and adds labels from the accessibility tree.
  The agent gets a bounded image as MCP image content beside text and 0 to 1 fractions of the same display. Secure-field regions are masked before the image is encoded.
  A recognized password field and text over it are left out. AX field values are not queried; ordinary visible text, including text in editors, can appear in the screenshot and OCR.
  Accessibility permission, known sensitive front/visible windows, and a secure focused field with unknown bounds gate the read. Ordinary incomplete accessibility trees are permitted. Screen changes during the read discard the result.
  A read is refused when Exec itself is in front or the front app cannot be identified: excluding Exec's windows would reveal background content without a matching privacy tree. The person can switch to the window to explain and use the shortcut again. Known secure-field masking covers the front window's accessibility tree; it does not detect every secret in arbitrary pixels or other windows.
  System login, SecurityAgent and screen-saver front surfaces are refused before capture. A visible SecurityAgent credential prompt also blocks export. A background loginwindow wallpaper owner alone does not block an otherwise ordinary screen.
  The selected harness receives the image and can send it to its provider or retain it in conversation history; Pi supports storing tool images as transcript artifacts. There is no claim that screenshots stay local or are never retained.
  Agents refresh `screen_read` before explaining changed screen content; there is no continuous video feed. Nothing is drawn over the screen.
- **Speech sync.** `voice_narrate` asks the voice to say a line; the line itself is the spoken commentary, with no instruction around it, because the voice read such an instruction aloud.
  `voice:narration {id, phase}` reports `started` when the line's own words are heard, then one of `ended`, `interrupted` or `skipped`.
  While a line is heard the conductor asks for the next one, so the voice runs on without a pause; the voice's transcript tells where one line ends and the next begins, and the transcript's stamps, pinned to when each stretch of speech is first heard, say when.
  A pause before the next line's words are heard does not end a line, and a line whose words are never recognised starts 2.5 seconds after its sound.
  A scene is shown when its line is heard, never before, and a line that is never heard still shows its scene after 12 seconds.
  Speaking over a line stops the lesson and leaves the microphone alone.
  The person's stop calls `voice_stop_speaking` (Console only, host message `stop_speaking`): the voice is cut off and what it is still saying is dropped until it goes quiet (at most 30 seconds), while the microphone, hands-free and the call are untouched.
- **Pill.** `companion_sync` accepts `lesson: {step, total}` (1 to 40), and the pill's new action `stop_lesson` reaches the Console.
  The pill position is saved in `companion-position.json` when a call ends and restored on the next launch while it is on a connected screen.
- **Usage.** Voice usage is stored by the core service.
  The shell drains it with `usage_outbox_next` and `usage_outbox_settle`, posting each batch to `/v1/usage/events`, and retiring only what the cloud proved it can never accept.
  Store queries and settlements are scoped to the authenticated user. Optional `expected_user_id` is a comparison-only denial fence, never an identity override. Cloud dispatch checks the admitted account and transition epoch. Startup and native auth changes schedule a bounded drain, so returning to an account retries its retained rows.

### Projects other than the open one

A call can send work to any project that has a worktree that is not archived.
The work starts a new chat in the project's most recently used worktree, added to the tabs without opening it.
A project with no worktree is refused out loud: voice never creates a branch or a folder.

### Modification Rule

Library inventory uses `library_list_files` with strict snake_case arguments
`{repository_id, thread_id: string | null}`. The authenticated Store owns the
project and checkout paths. The read-only result is `{files: [{name, path,
relativePath, updatedAt}], truncated, unavailable}`; timestamps are Unix
milliseconds. Scans skip symlinks, Git metadata, dependencies and build outputs,
and bound file count, entry count, depth and elapsed time. Available results
survive partial read failures.

`library_list_generations` accepts the same owned repository and optional thread
arguments and returns `{generations: [{id, name, path, relativePath, updatedAt,
draft, canvasId, canvasTitle, durationMs, threadId}], truncated, unavailable}`.
`canvasTitle` and `durationMs` are null when the manifest has none. Generated images, video,
and audio come only from Canvas manifests with `source: "generated"`; imported
media is excluded.
Saved canvases and the checkout's derived private drafts are scanned read-only,
with descriptor-relative no-symlink access and bounded entries, bytes and time.
Same-checkout chats share one draft root. `threadId` names an owned active chat
for opening a draft, or is null. Opening a draft in the workspace selects its
owning Canvas by `canvasId`.

Gallery previews call `open_document` with an optional strict `generation`
identity `{repository_id, thread_id, generation_id}`. Native authorization checks
ownership and exact manifest membership and grants only that generated file,
including private draft media. Descriptor-path equality prevents redirecting the
grant through a replacement symlink. The renderer receives an opaque capability,
reads bounded ranges, and releases it after creating a preview Blob. Document
responses permit ranged GET/OPTIONS from the configured Console and QA origins
and expose Content-Range; explicit foreign origins are refused. At most three
preview reads run concurrently; files over 32 MiB remain available through the
workspace action but are not downloaded for gallery previews.

Bot chat Browser resources use `browser_task_list {threadId}`, `browser_task_open {threadId, resourceId, reopen?}` and `browser_task_create {threadId}`.
They ask the daemon operation `personal_browser_pages {thread_id}` (native channel and account lease only) for the Task's saved page receipts.
An account or sign-in change during the call refuses the answer.
A saved page is recreated only by an explicit `reopen`.
Create verifies a writable Task and returns `{threadId, resourceId, tab}` for a new, blank person-owned Browser tab. Its webview opens on the first navigation. The tab has no saved address receipt and is excluded from panel restoration.

Agent instructions use `read_agent_instructions` and `save_agent_instructions` (strict snake_case, no path input):
- `read_agent_instructions({ thread_id, scope? }) -> { content: string, exists: boolean, sha256: string | null }`
- `save_agent_instructions({ thread_id, scope?, content, expected_sha256: string | null }) -> { content: string, exists: boolean, sha256: string | null }`

`scope` is optional `{ surface: "canvas" | "editor", slug }`:
- `scope` omitted (`null` / `None`) targets only a registered repository worktree (`ThreadKind::Repository`), both locally and over SSH. It reads `AGENTS.md` up to 128,000 bytes (`EDITABLE_LIMIT`) and saves up to 64,000 bytes (`MAX_INSTRUCTIONS_BYTES`), preserving Exec's `<!-- BEGIN EXEC (managed) --> ... <!-- END EXEC (managed) -->` block, deleting or omitting `AGENTS.md` when the saved text is empty and no managed block is present, and creating or updating `CLAUDE.md` with `@AGENTS.md` (treating `@AGENTS.md` or `@./AGENTS.md` outside Markdown code fences as already present, leaving symlinks alone, and validating `CLAUDE.md` before modifying `AGENTS.md`). Personal bot threads with `scope` omitted are refused (`workspace_unavailable`); bot instructions live solely in SQLite (`conversations.bot_description`) and are injected through `<exec_bot_context>`.
- `scope: { surface: "canvas" | "editor", slug }` targets `<base>/canvases/<slug>/AGENTS.md` or `<base>/editor/<slug>/AGENTS.md` for a saved Canvas or Video inside the repository worktree or an owned active personal Task folder. It is local-Studio-only (refused over SSH with `local_only`), refuses symlinks and any folder without its saved manifest (`style_unavailable`), reads up to 128,000 bytes, saves up to 8,000 bytes (`MAX_STYLE_BYTES`), and never creates or edits `CLAUDE.md`. Its saved text reaches the agent as `style` in local `canvas_open` and `video_open` results.

Optimistic concurrency and refusals: `sha256` is the hex SHA-256 of the raw `AGENTS.md` file on disk (`null` when absent). `save_agent_instructions` checks `expected_sha256` against the current file before writing; a hash mismatch or unexpected file creation or deletion refuses with `conflict`. Refusal codes are `workspace_unavailable`, `style_unavailable`, `local_only`, `read_only`, `signed_out`, `conflict`, `instructions_not_editable`, `exec_scaffold_conflict`, `invalid_instructions`, `instructions_too_large`, and `file_too_large`.

Bot chat results use `personal_resource_list`, `personal_resource_open` and `personal_resource_save`.
Requests are strict snake_case: `{thread_id}`, `{thread_id, resource_id, claim?}` and `{thread_id, resource_id, claim?, content, expected_modified_at}`.
`claim` is `{worker_id, generation, report_revision}`, required only for a file a worker declared.
No path, root or label is an input, and resources stay derived: there is no resource table.
Native re-derives the target under the owner's personal Task folder on every call.
An unknown, foreign, stale, moved or symlinked target is `not_found`, and an archived chat is listed and opened read only (`read_only` on save).
The list works with Swarm OFF and no Run, is bounded, and answers `{threadId, access, truncated, resources: [{resourceId, kind, title, version, state, claim}]}`.
Open answers the same item plus `access` and an `admission` tagged by `type`: `artifact`, `canvas` or `file`.
A personal file can also be previewed through `open_document` with an optional strict `personal` identity `{thread_id, resource_id, claim}` and an empty `path`.
Native then mints a capability for exactly that file and registered roots are never widened.
`authorize_studio_worktree` grants an owned, active bot chat's Task folder as the only root.
Canvas and Artifact calls scoped to that chat may name only that folder, and external clients stay project-only.
Unsaved personal Canvases live in the native-owned `work_drafts/<thread id>` folder beside the Task folder.

`personal_resource_list` also takes optional `cursor` and `limit` (at most 64) and answers `nextCursor`.
Ordinary result files of the owned Task folder are listed from one bounded no-follow scan (depth 4, 5,000 entries, 500 files, 3 s), so a direct chat with no Run still lists its outputs.
Hidden names, key and credential files, the Artifact and Canvas folders and symlinks are never listed.
`truncated` means the scan hit a bound.
A listed ordinary file opens and saves by its id alone and is never attributed to a worker.
`personal_resource_create_markdown {thread_id}` creates an empty Markdown file in the active bot chat and returns its normal editable Open admission. The native command chooses an unused `Untitled.md` or numbered name. It refuses archived, foreign and non-personal scopes.
A file admission carries `sha256`, and `personal_resource_save` requires both `expected_modified_at` and `expected_sha256` (a missing proof is `invalid_request`).
The save runs on one pinned descriptor, with the temp file and rename anchored to the held parent folder, and the replaced file's identity checked right before the rename.
The `open_document` grant carries the checked file's inode, size and modification time, and the shell refuses a descriptor that differs (not a content hash).
Saves of one file are serialized, and a concurrent one answers `busy` or `conflict`.
`authorize_studio_worktree` takes optional `allow_read_only`, which an archived bot chat answers with `access: "read_only"`.
Native read and open commands ask for it, every mutating command refuses it, and the read-only Canvas Host keeps its working folders in the native-owned drafts folder.

`load_workspace` accepts an optional `include_archived: boolean` (default `false`).
When enabled, the owned workspace response includes active and archived repository
worktrees, excluding worktrees currently archiving and soft-deleted records.
Settings filters this response to archived worktrees; normal hydration remains active-only.

`repository_resolve_user_navigation` accepts strict `{ repository_id: string }` and returns the account's explicitly selected eligible repository worktree or `null`.
Native ownership, active state, Git worktree root, repository identity and branch are checked before returning a destination.
An absent, archived, removed or replaced destination never falls back to another worktree.
`repository_record_user_navigation` accepts strict `{ repository_id: string, thread_id: string }`.
The authenticated native account and current native timestamp own the write; renderer-supplied identity or timestamp fields are refused.
It returns `{ userId, repositoryId, lastUserThreadId, selectedAtMs, revision }` and advances the account/project pointer without changing thread activity.
Only explicit user open, select, send and Continue actions call this writer.
Workspace hydration, history reads, restores and background worker or ledger updates do not write it.
Home preserves its captured request while the person explicitly chooses an existing worktree or creates one when resolution returns `null`.

`harness_session_create` and `start_create_worktree` accept an optional canonical UUID `request_id` for an explicit creation attempt.
Retries reuse the original account, worktree or repository, agent, model, title and planning arguments as appropriate.
Native compares immutable stored creation arguments and replays a running operation or saved destination; a changed request under the same key fails.
Callers retain the key while recovering a lost response and allocate a new key for the next deliberate creation.
Existing callers that omit the key keep their current creation behavior.

`harness_session_send` accepts an optional canonical UUID `request_id` for Home's initial message.
The owned conversation, text, display text, ordered pasted text and effort options form an immutable fingerprint on the canonical user item.
An identical retry returns an acknowledgment only when its canonical turn has completed; a pending, failed or unconfirmed turn returns `send_delivery_unconfirmed` without sending again.
Changed arguments return nonretryable `send_request_conflict`; request-aware sends cannot include a continuation ticket.
Home opens the saved chat for uncertain delivery and preserves its draft for review. Callers that omit the key keep ordinary distinct-message behavior.

`start_delete_archived_worktree` accepts `{ thread_id: string }` and returns a
`remove_worktree` operation snapshot. Only the authenticated owner may permanently
delete an archived repository worktree. Cleanup removes its saved Git references,
Exec-owned chat records and private files, preserving the project repository and
shared coding-agent histories. Failed cleanup retains the archive for retry.

Personal workers returned by `orchestration_get_thread` and `orchestration_list_active`
may carry `personalReceipt` with generation, report revision, explicit/fallback source,
status and declared/resolved artifact counts. Native verifies the owned personal root
and resolves at most eight current-generation result references inside its private
Task folder. Explicit successful reports with all references resolved (including zero
references) are `ready`; missing or unsafe references are `partly_finished`; fallback
results are `finished_without_report`. Unknown or bounded-out checks stay `checking`.
This additive receipt contains no filesystem paths or provider transcript text.

`load_tasks` accepts optional `archived: boolean` (default `false`). Archived
queries are owner-scoped and retain the existing bounded cursor pagination; they
never create or require a task execution folder. `start_delete_archived_task`
accepts `{ conversation_id: string }` and returns a supervised operation snapshot.
It removes only that archived task's Exec data and its own private folder.
Archive filters use explicit task/project kinds, never ID formats or numeric tests.
There is no shared Tasks thread or page scope: every chat belongs to one bot with its own
thread and folder, or to a project. `load_tasks` returns `{ tasks, nextCursor }` only.
`harness_models` takes `harness_id` alone for unscoped discovery, or adds `thread_id` or
`repository_id` to read a place's own catalog. `personal_bot_create` takes no source thread,
and every new chat has a bot or project.

`start_restore_archived_worktree` accepts `{ thread_id: string }` and returns a
`create_worktree` operation snapshot. It restores the owned worktree at its
original path and branch from its saved archive commit, retaining its identity
and chats. Conflicting folders, moved references and missing snapshots are
preserved and reported as failures. A retry may settle an exact checkout whose
Git restore succeeded before its durable state update.
Startup cleanup preserves undeleted archived locations. If legacy cleanup
cleared one, restore recovers its exact path from a matching owned receipt and
checkpoints it before Git creation. Only a verified empty Exec runtime scaffold
may be moved aside into private, thread-owned storage; other existing files
remain untouched and block restoration.

`restore_archived_task` accepts `{ conversation_id: string }` and returns
`{ conversationId: string }`. It clears only the exact owned Task's archive
marker, retaining its conversation, provider binding, history and private folder.
Restore and permanent deletion use the same exclusive lifecycle admission.
Unarchive does not automatically start coding turns; unfinished Runs remain
paused until explicitly continued. Successful UI restores refresh the active
sidebar collections through renderer-local invalidation.
Saved terminal agent tabs remain paused after unarchive. Process-local resume
tickets are never replayed from these tabs; the person resumes the correct
conversation through Agent sessions, which validates history and issues a fresh
ticket. Existing archives without saved tab metadata keep their native chats
and provider histories but cannot reconstruct their previous tab layout.

When altering an IPC signature:
1. Update Rust command handler and protocol DTO in `src-tauri/crates/exec-protocol/`.
2. Update frontend TypeScript interface in `apps/desktop/ui/platform/tauri/<domain>/`.
3. Run `npm --prefix apps/desktop run typecheck` and `cd apps/desktop/src-tauri && cargo test`.

Plans, local Loop definitions, Run navigation, harness discovery and native notification activation follow [the local Loop contract](loops.md).

### Native Clerk persistence

Clerk token-cache commands accept only `__clerk_client_jwt`. Read, save and explicit
clear commands also take `publishable_key`; save additionally takes `auth_epoch`.
These commands use snake_case argument names. The key's exact HTTPS host scopes
the credential and binds the process.
`get_clerk_auth_epoch` returns the current native lifecycle epoch. Callers capture it
before requesting a Clerk token or starting a Frontend API request.

`sync_clerk_session` includes `session.auth_epoch` and returns the app-local
receipt `{authEpoch, becameSignedIn}` captured under the exact accepted commit's
transition lock. Only an initial same-user queued publication with the same
captured input epoch may adopt that commit's acknowledged next epoch. The
renderer never reads the latest epoch to revive queued authority. Logout and
subsequent user/workspace/role transitions still fence that acknowledged epoch.
The input, durable publication order, errors and events stay unchanged; this is
an app-local auth DTO, independent of the generated daemon wire protocol.
`clerk_fapi_request` includes
`request.authEpoch` alongside its existing camelCase request fields. Native code
rejects superseded results before publishing account authority or saving credentials.
Native FAPI saves the response's restoration credential directly; renderer response
hooks do not write it again. Network operations retain the configured host, limits,
no-cookie behavior and bounded command watchdog.

`sign_out_clerk({ publishable_key })` fences old requests and clears the native
session, persisted account and saved credential before provider logout. It returns
the logout operation's epoch. `finish_clerk_sign_out({ auth_epoch })` completes
only that pending operation; an old or duplicate completion cannot clear a newer
session. A pending logout prevents new session publication or credential saves.
The renderer temporarily retains the previous client credential only for Clerk's
pinned session-removal routes. Those FAPI requests set `request.logout: true`;
native code validates the route and never persists their response credentials.
The internal epoch and logout headers are never forwarded to Clerk.

`clear_clerk_session({ auth_epoch, expected_user_id })` reconciles a loaded
signed-out webview without deleting a valid anonymous Clerk client. Its epoch and
previous user must still match; an initially signed-out window cannot erase a
different window's new session.
The UI's **Reset saved sign-in** action calls `sign_out_clerk` followed by
`finish_clerk_sign_out`, clearing both saved credentials and background account
authority. `clear_clerk_client_token` is the narrower explicit cache-clear command;
it is never an automatic network retry and is not the UI's full reset action.
Storage failures return structured `auth_storage_read`, `auth_storage_save`,
`auth_storage_delete` or `auth_storage_invalid` errors without credential contents.
Superseded work returns `auth_stale`.
Incomplete logout returns non-retryable `auth_logout_pending` with a finish-signout
action. Session synchronization stops its automatic retries until cleanup finishes.

### Checked memory writes

- Memory detail/list/candidate results carry an optional `read_ref` with token, revision and content hash.
- Update/archive/restore/approval forward the displayed reference and an operation ID.
- `memory_create` (`MemoryOp::CreateMemory`) accepts a required `operation_id`, `title`, `body`, optional `labels`/`applies_when`/`refs`, `scope_kind`, and `scope_id`. It is restricted to non-delegated Console callers, verifies that the authenticated user owns the selected project scope before writing, observes unindexed workspace checkouts on demand, and returns the created `MemoryRecord` idempotently per `operation_id`.
- A stale write returns the typed `conflict` code; UI keeps the draft and requires an explicit fresh read.
- Fresh-read recovery presents current content before a separate deliberate save; it never silently retries the mutation.
- Memory detail also returns bounded `recovery_conflicts` for durable interrupted writes. `memory_conflict_resolve` takes the displayed `read_ref`, an `operation_id` and the fresh all-target `resolution_token`; its separate **Keep current files** action preserves the versions and cancels the old intent without applying its effects.
- Agent tools derive checkout context from the authenticated session and retain it across continuations.
- `memory_retrieve` and `memory_overview` use typed note contracts; historical search/get shapes retain adapters.
- Ownership health probes identify the spawned child; ordinary health remains available.
- See [memory storage and recovery](../architecture/memory.md) for authority, runtime schema and file preconditions.

## Exec Studio IPC

## 2. Tauri IPC (UI <-> Rust)

Added to `packages/core/src/exec-protocol/operations.contract.json` with `scope: "shell"`, `lane: "shell"`, `area: "studio"` (harness ops use the existing harness area).
All are called through `invokeFinite` (45 s watchdog). Request keys retain the
operation snake_case convention. UI result and event DTOs use camelCase; native
commands explicitly select the request naming convention.

S6 first extracts the existing desktop main() and setup_app wiring into
`src/composition/bootstrap.rs` and its sole generated shell handler plus daemon
routing into `src/composition/invoke.rs`, with a small `composition/mod.rs`
facade. Private `composition::run() -> ()` preserves root main();
`composition::invoke::handler() -> Box<tauri::ipc::InvokeHandler<tauri::Wry>>`
preserves the current harness-stream, PTY-stream, core-unary, shell routing order.
Existing root command/type/window/fatal helpers and reliability tests keep
their identities and namespace. Copied handler entries use explicit crate::
paths; the registration tool reads this single authored composition/invoke.rs.
The private setup_app is called only by main() and moves with that startup
wiring; Studio state is managed after auth/daemon initialization and before
creating Console windows.
New Studio manage/scheme/exit wiring stays in the extracted bootstrap. There
is no include!-based split, second handler registry or public command change.

The native `studio_media_import` request types `import_job::Point` and
`import_job::Replacement` have crate visibility so the single composition
handler can deserialize them. Their fields remain Studio-private and their
strict existing wire shapes remain unchanged.
The native command obtains the same flat snake_case JSON payload through
Tauri's injected `Request<'_>` and private `media_input::decode(&InvokeBody)`.
Its private `MediaImportArgs` contains project_id, client_id, source, drop_token,
at and replace with their existing types. Optional fields accept omission/null;
extra top-level fields retain Tauri's existing ignored-field behavior. Raw bodies,
missing required fields and invalid types refuse before admission. This groups
input decoding without changing command arguments, permissions or result types.
The internal `SendRequest` groups only the same exchange request id, operation
and value; project/connection/deadline/I/O ownership and marker bytes are unchanged.

| Command | Args | Result |
|---|---|---|
| `studio_project_create` | `{thread_id, title, draft?}` | `{projectId, slug, dirLabel, draft}` |
| `studio_project_list` | `{thread_id}` | `{projects: [{projectId?, slug, title, pages, updatedAt, missing: bool}]}` (empty list is valid) |
| `studio_project_open` | `{thread_id, slug, client_id, state_vector?, draft?}` | `{projectId, title, update, history, conflict}` |
| `studio_project_close` | `{project_id, client_id}` | `{}` |
| `studio_sync_push` | `{project_id, client_id, update, origin}` | `{history}` |
| `studio_viewport_report` | `{project_id, client_id, page_id, rect, obstacles?}` | `{}` |
| `studio_selection_report` | `{project_id, client_id, node_ids}` | `{}` |
| `studio_undo` / `studio_redo` | `{project_id, client_id, state_vector?}` | `{history, label?, update}` |
| `studio_run_begin` | `{project_id, run_id}` | `{leaseId}` |
| `studio_run_end` | `{project_id, run_id, outcome}` | `{summary}` |
| `studio_run_undo` | `{project_id, run_id}` | `{undone}` |
| `studio_media_import` | `{project_id, client_id, source: "dialog" \| "clipboard" \| "drop", drop_token?, at? {x, y}, replace? {nodeId, fillIndex, expectedHash}, fill_node_id?}` | `StudioFileOperationStart` (dialog/drop accept images up to 100 MiB, audio `m4a/mp3/wav/aac/aiff` up to 512 MiB, and video `mp4/mov/m4v` up to 8 GiB via streaming SHA-1 install and `exec-media probe`; unsupported video containers fail with `unsupported_video_format` and `"Exec can't read this video format. Convert it to MP4 or MOV and add it again."` creating nothing. Replace/fill remain image-only. The UI never passes paths.) |
| `studio_media_derive_status` | `{project_id, hashes: string[<=64]}` (`deny_unknown_fields`, Console only, 5 s deadline) | `{[hash]: {poster, sprite, peaks, proxy: "missing" \| "queued" \| "ready" \| "failed"}}` (read-only; never spawns the lazy derive worker while idle) |
| `studio_media_lease` | `{project_id, hash}` (`deny_unknown_fields`, Console only, 5 s deadline) | `{token, expiresInMs}` (authorizes once via `project_readable` and mints a 64-hex capability bound to `(webview_label, project_id, hash, local_epoch, project_generation)`, max 8 active leases evicting oldest idle, 60 s lazy idle expiry with zero timers, revoked on project close and account change) |
| `studio_timeline_edit` | `{project_id, client_id, ops: TimelineEditOp[1..64]}` (`deny_unknown_fields`, Console only, 10 s deadline, 1-in-flight write per canvas, no `path`/`url` keys outside primitive motion `params`) | `{applied, created: id[], changed: id[], durationF, warnings: string[]}` \| `{error: {code, op_index, message}}` (authority, writable grant, active client, and project generation fenced before and after Host `timeline.edit`; supports `track_set {duck?, duckDb?}`, `place {from_nodes?, layout: "sequence", gap?, transition?, fit_to_music?}`, and `split {id, at, right_id?}` with an optional unused ID for the right-hand clip that later ops in the batch can reference; timeline reads and `timeline_verify` badge findings derive from the Yjs replica; `storyboard` ops take identity from the grant: only a person actor may `approve` or `unapprove`, and a `comment`'s author is set by the Host, never read from the payload) |
| `studio_scene_still` | `{project_id, client_id, scene_id, expected_revision: "sr2:<16 hex>", at_f}` (`deny_unknown_fields`, Console only, writable grant, 40 s deadline so it answers before the 45 s UI watchdog, `at_f <= 216000`) | `{hash, ext, atF, revision}` (Host `timeline.still_begin` validates the scene, the revision and that the frame is inside the scene, and compiles the page from that same timeline state; one capture on the single heavy-job slot; exactly one frame is accepted, it must lie under the job's `frames` directory, and it is read with an 8 MiB limit on a blocking thread; the PNG is installed as an immutable content-addressed blob that is never deleted; project, client and authority are rechecked; then Host `timeline.still_commit` verifies the image and, with no await between, rechecks the revision and writes the media record and the board link together. A request whose scene changed fails with `scene_changed` and leaves no media record and no replacement still. The commit takes the project's timeline writer slot, capture does not) |
| `studio_popout_open` | `{tabId, payload}` (Console only, `payload <= 4,096` bytes) | `{}` (opens `canvas-popout-<tabId>` at `console.html?standalone_canvas=<payload>` for detached Canvas editing, or `console.html?standalone_player=<payload>` (`720x460`, min `480x320`) when `payload` is validated `{projectId: "cp_<uuid>", view: "player", ...}`. Player pop-outs open a read-only replica, synchronize playhead via `studio://player-playhead {projectId, frame, playing, muted?, source: "console" \| "popout"}`, and unmount the Console's `PlayerSurface` until `studio://popout-returned` so at most one `PlayerSurface` is ever live.) |
| `studio_popout_request_return` | `{tabId}` (Console only) | `{}` (emits `studio://popout-close-requested` to `canvas-popout-<tabId>`) |
| `studio_popout_return` | `{}` (`canvas-popout-*` primary webview only) | `{}` (emits `studio://popout-returned {tabId}` to `console` and destroys the pop-out window) |
| `studio_export_estimate` | `{project_id, size: "project" \| "1080p" \| "4k" \| "720p" \| {width, height}, fps: 24 \| 25 \| 30 \| 60, quality: "standard" \| "draft"}` (`deny_unknown_fields`, Console only, 5 s deadline) | `{estSeconds, estPeakMb, motionSeconds, bytes}` (read-only Host `timeline.export_plan` estimate) |
| `studio_export_start` | `{project_id, client_id, size, fps, quality, name?, folder?}` (`deny_unknown_fields`, Console only, 10 s deadline) | `{jobId}` (claims single heavy-job slot with `busy`, checks active agent run lease with `agent_busy`, snapshots frozen export plan, drops Host lease before rendering, and re-acquires brief completion handle in `Saving` to register a 64-hex viewer handle in `media_registry` without exposing raw paths) |
| `studio_export_cancel` | `{job_id}` (`deny_unknown_fields`, Console only, 5 s deadline) | `{}` (`SIGTERM` to helper process group, `SIGKILL` after 2 s grace, removes `video-tmp/<job_id>`, emits `cancelled`) |
| `studio_export_status` | `{job_id}` (`deny_unknown_fields`, Console only, 5 s deadline) | `{state, pct, error?: {code, message, stderrTail?}, output?: {handle, projectId, fileName, bytes, durationMs, planHash, loudness?}}` |
| `studio_export_reveal` | `{job_id}` (`deny_unknown_fields`, Console only, 5 s deadline) | `{}` (verifies epoch/thread authority on the completed job's native path and spawns `/usr/bin/open -R <path>` as a discrete argument array) |
| `studio_generate_image` | `{project_id, client_id, request}` | `{generationId, placeholders}` |
| `studio_generate_audio` | `{project_id, client_id, request: {kind, place, ...}}` (`deny_unknown_fields`, Console/studio only, 15 s admission deadline, 240 s background audio job deadline, 3 x (32 + 8) MiB weighted memory reservation) | `{generationId, placeholders: [], clip}` (creates a pending audio clip on the editor timeline, streams `POST /v1/media/audio` to `.part` with 32 MiB cap, probes via `exec-media`, installs CAS blob, registers media + `peaks-v1` waveform derive, and records Spike S3 `trimOutMs`/`fadeOutMs` when upstream returns a longer track than requested; retains `jobId` from `X-Exec-Generation-Id` on failure after payment and never falls back to another paid model) |
| `studio_generated_audio_list` | `{project_id, client_id, cursor?}` (Editor client only, current account) | `{items: {id, kind, durationMs, createdAt}[], nextCursor}` (32 items per page, newest first, from local Exec storage) |
| `studio_generated_audio_import` | `{project_id, client_id, asset_id}` (writable Editor client only) | `{hash, ext, durationMs}` (streams a digest-verified copy into the video and registers it for timeline placement) |
| `studio_media_transcribe` | `{project_id, client_id, request: {kind: "transcribe", node \| clip, model?, language?, to_captions?}}` (`deny_unknown_fields`, Console/studio only, 15 s admission deadline, 240 s background transcribe job deadline, 2 x (25 + 8) MiB weighted memory reservation) | `{generationId, placeholders: []}` (creates zero placeholder canvas nodes; extracts 16 kHz mono WAV part(s) via `exec-media audio-extract` inside an `0700` RAII temp dir, enforces `< 25 MiB` per part, streams multipart parts to `POST /v1/media/transcribe` with per-part `Idempotency-Key`, merges word timestamps by part `offsetMs` and clip `speed`, refuses unavailable models without paid fallback, and populates a `caption` track + `CaptionClip` on completion when `to_captions` is true) |
| `studio_generation_chips` | `{project_id, client_id, kind: "image" \| "music" \| "voice" \| "sfx" \| "transcribe", model?, params?, set_by_person: string[]}` (`deny_unknown_fields`, Console/studio only, 10 s deadline) | `{}` (stores session-memory person option chips on the Host for the 4-level precedence rule `person chip > agent value > project saved > model default` without mutating Yjs history) |
| `studio_media_default` | `{kind: "image" \| "music" \| "voice" \| "sfx" \| "transcribe"}` | `{model: string \| null}`: this device's default model for `kind` on new canvases |
| `studio_media_default_set` | `{kind, model: string \| null}` | `{model}`: saves a model the `kind` catalog offers in `media-generation.json`, or clears the choice with null; refused with `model_not_allowed` otherwise |
| `studio_media_models` | `{kind}` | per-kind catalog (`GET /v1/media/models?kind=<kind>`, coercing catalog string defaults to typed numbers/booleans) |
| `studio_image_default` | `{}` | `{model: string \| null}`: alias for `studio_media_default {kind: "image"}` (reads legacy `image-generation.json` when `media-generation.json` has no `image` key) |
| `studio_image_default_set` | `{model: string \| null}` | `{model}`: alias for `studio_media_default_set {kind: "image", model}` |
| `studio_image_models` | `{}` | alias for `studio_media_models {kind: "image"}` |
| `studio_fonts_list` | `{}` | `{families}` |
| `studio_export_code` | `{project_id, node_id?, node_ids?, format: "jsx" \| "tailwind"}` | `{code}` (same exact-target union as host export.code) |
| `studio_clipboard_copy` | `{project_id, client_id, node_ids}` | `{}` (native encodes the selection through the host and writes HTML plus plain text to the pasteboard; no HTML or bytes cross IPC) |
| `studio_clipboard_paste` | `{project_id, client_id, state_vector?, at? {x, y}}` | `{kind: "scene", nodeIds, update, history}` (scene HTML pasted as one person step) \| `{kind: "image"}` (the UI continues with the `studio_media_import` clipboard source) \| `{kind: "none"}` |
| `studio_export_png` | `{project_id, node_id, scale}` | `StudioFileOperationStart` (native save dialog starts asynchronously) |
| `studio_export_fig` | `{project_id, node_ids}` (1..1,000 distinct layers on one page) | `StudioFileOperationStart` (native save dialog starts asynchronously; writes a Figma `.fig` of the layers and what they reference) |
| `studio_import_fig` | `{project_id, client_id}` | `StudioFileOperationStart` (native open dialog starts asynchronously; the file is adopted as one "Paste" person step and completes as `{kind: "import"}`. The UI never passes paths.) |
| `canvas_harness_session_create` | `{thread_id, project_id, harness_id, model_id}` | `{ready: SessionReadyResult, runId}` (native reserves and begins this run before private session creation) |
| `canvas_harness_session_send` | `{thread_id, project_id, session_id, text, effort}` | `AcknowledgedResult` |
| `canvas_harness_session_respond` | `{thread_id, project_id, session_id, native_request_id, response}` | `AcknowledgedResult` |
| `canvas_harness_session_close` | `{thread_id, project_id, session_id}` | `AcknowledgedResult` |

S11/SL10 internal Host operations include `generation.progress {projectId,generationId,done}` and
immediate `generation.status {projectId,generationId}`. Progress is monotonic
0..total (total <=4); status returns `{kind,state,done,total,elapsedS,items:[{node,state,error?}],nodeIds?,error?}`.
Internal `generation.settings {projectId,kind?}` returns saved `{model?,params?}` plus session-memory
`chips?: {model?,params?,setByPerson}` for the requested `kind` (default `"image"`, migrating legacy flat
`{model,params}` as `models.image` on read without mutating `project.doc`) before catalog
validation and begin. Internal `generation.chips {projectId,kind,model?,params?,setByPerson}` updates
session-memory person chip selections. String bounds match the Host's existing 1..256 UTF-16-unit schema. A malformed
saved model fails with `invalid_arguments`; malformed saved parameter values
are omitted individually. Native refuses malformed reply fields before fresh
catalog validation and refuses unavailable explicit or saved models without paid fallback.
`generation.complete` accepts image or audio outputs (`{index,hash,ext,kind:"audio",durationMs,trimOutMs?,fadeOutMs?}`) or transcribe outputs (`transcribe: {language?, durationS?, words: [{ms, dur, text}]}`);
`generation.status` additionally surfaces `words`, `language`, and `captionClipId` for completed `transcribe` jobs;
`generation.fail` additionally accepts optional provider-reported `costUsd` and retained `jobId`.
Native generation owns a 150-second image deadline and a 240-second audio deadline,
four jobs per verified user, sixteen globally, and a separate 2 GiB weighted memory budget
(3 x (32 + 8) MiB for audio) retained by real work. Existing initial
IPC/watchdog deadlines remain unchanged. Paid image and audio POST calls disable redirects
and automatic retries, retain fresh account authority, and use the generation
id as their idempotency key (`Idempotency-Key` on `/v1/media/audio`, reading `X-Exec-Generation-Id`). Canonical Canvas contracts section 13 owns these ports.

`studio_project_list` entries with `missing: false` always contain a validated
nonempty `projectId` from their manifest. Entries with `missing: true` may omit
it and cannot be selected in Open Canvas. Check that existing result invariant
before durable tab placement. Native list row `pages` is
`readonly {id:string;name:string;file:string}[]`, with validated indexed page
metadata. `updatedAt` is `string | null`: existing valid manifest metadata uses
its `created_at` string; an unavailable entry uses null and an empty page list.
Do not interpret this metadata as a scene-node count or claim a later save time.
New/Open commands do not allocate a pre-open
logical client; the tab provider alone opens the retained replica owner.

### 2.0 Authority and additional UI operations

Rust binds each client id to the authenticated account and open project. Person origins
are derived from that binding, not from the actor supplied by the webview. A person
cannot claim an agent run or system origin. The host validates updates on a candidate
replica before applying them: identity/schema, node/tree limits and field shapes must
hold; UI updates cannot mutate media or generation records. Failure leaves the
authoritative document and undo histories unchanged.

The renderer's `studio_sync_push.origin` is a strict UI hint with required
`actor` and `label`, and optional `clientId`. Reject other fields, including
`runId`. The actor is a nonempty `person:<opaque hint>` string of at most 256
characters; its suffix never supplies authority. The nonempty label is bounded
to 256 characters. When supplied, `clientId` must equal the admitted outer
`client_id`. Native constructs the host origin from the exact retained account/
client binding, using its authenticated actor and the validated label. The UI
may use `person:ui` without learning or inferring an account identifier.

Native `AuthService` exposes the narrow internal
`subscribe_session_changes() -> tokio::sync::watch::Receiver<()>` accessor over
its existing private watch sender. Studio captures `transition_epoch()` and,
on a changed epoch, immediately fences client, run, dialog and blob capabilities
and begins bounded host shutdown, independent of renderer auth-event delivery.
A refresh retaining the same transition epoch does not tear down Studio.
Every request and effect still checks its captured local transition epoch and
persisted daemon `account_epoch`; the watch contains no session or token data.

When a Studio host has started, native `RunEvent::ExitRequested` prevents the
first exit and atomically fences new Studio commands, restarts and capabilities.
It schedules durable flush and child shutdown outside the OS callback, with a
five-second total deadline and forced child termination at the deadline. Cleanup
requests the original exit code once; the following exit request passes. With
no started Studio host, exit proceeds immediately. The callback never waits for
the worker, and repeated exit requests cannot start additional shutdown workers.

The following commands fill verified interface gaps in the planned UI flows. They use
`invokeFinite`, shell scope and the studio area like the other Studio commands.

| Command | Args | Result |
|---|---|---|
| `studio_font_bytes` | `{font_id}` (opaque id from fonts list, never a path) | `{bytes}` (base64, bounded 8 MiB) |
| `studio_project_resolve_conflict` | `{project_id, choice: "keep_mine" \| "load_disk"}` | `{conflict}` |
| `studio_project_edit` | `{project_id, client_id, edit, state_vector?}` | `{id?, update, history}` |
| `studio_project_reveal` | `{thread_id, slug}` | `{}` |
| `studio_project_copy_path` | `{thread_id, slug}` | `{}` (native checked path copied as plain text) |
| `studio_project_duplicate` | `{thread_id, project_id, client_id, title}` | `StudioFileOperationStart` |

`edit` is a discriminated union: `{kind:"title",title}`, `{kind:"page_create",name}`,
`{kind:"page_rename",id,name}`, `{kind:"page_delete",id}`,
`{kind:"page_order",ids}`, `{kind:"image_settings",model,params}`, or
`{kind:"media_settings",mediaKind:"image"|"music"|"voice"|"sfx"|"transcribe",model,params}`. Last-page
removal fails with `invalid_arguments`. These edits use person origins and undo.
`project.edit` and `files.resolve` are the matching host operations with camelCase
arguments. The three native mutation commands accept optional state_vector,
mirrored as stateVector at the host. The UI always captures its vector after
input settlement and completed-commit drain. The host validates it before any
mutation using the same bounded base64/Yjs rules as project.open, then returns
the authoritative update against that vector plus current person history.
Omission returns a full authoritative snapshot for existing internal callers.
A host pre-operation vector is insufficient: earlier remote clock prefixes may
not have reached the UI. The client's vector includes those prefixes with this
operation. Existing blob exchange handles large results.
The captured UI owner checks its recovery/account epoch, applies the returned
update through applyAuthoritativeUpdate, publishes history, and only then
resumes editing. Event-first/result-first replay is idempotent and creates no
echo or additional person undo boundary. sync.push stays history-only because
the UI already retains that exact admitted update. No optimistic second write
authority, pending-echo registry, extra open call or new actor grant is added.
Required actual owning regressions withhold events for page/title/settings
edits, delay an earlier remote clock prefix, delay undo/redo events,
refuse malformed vectors before mutation, and fence retired result epochs.
The native response validator keeps sync.push history-only, while its existing
history-result label mode requires update for undo/redo; project-edit validation
requires update/history and only optional id. Both updates stay opaque in Rust.
`fonts.bytes` is native only. Font list entries include opaque `fontId`
in addition to family/styles; no filesystem location is sent to the UI. Precisely,
`families` is `[{family, fontId, styles: [{name, fontId, faceIndex}]}]`; the
family-level id names its default face and style ids select the respective face.
Every published style has `faceIndex: 0` and points to the validated standalone
selected-face bytes described in section 1.3; no source collection is returned.

A missing checked project directory or manifest returns service code
`studio_project_missing`; a missing indexed page remains a recoverable file error.
`studio_project_reveal` opens only the checked project location in Finder, with
account/thread authorization repeated before the native effect.

#### Native worktree authority

The desktop has no SQLite Store. Its internal `authorize_studio_worktree`
operation is served by execd (`scope: "core"`, `lane: "unary"`, `area:
"filesystem"`): `{thread_id}` returns `{worktree_path, roots, account_epoch}`. Execd derives the
user from the authenticated principal, checks the thread is the person's active
repository thread, and resolves its worktree inside their registered roots.
An optional `conversation_id` names the conversation of a tool call: when that conversation
belongs to a swarm worker in an isolated worktree of that thread, the grant is that worktree
(`roots` is the worktree and its drafts) and never the chat's. The path must sit under the
daemon's own `.rsi` folder, and any other conversation gets the thread's worktree as before.
No caller-supplied account or worktree path is accepted. Rust rechecks the returned
root before constructing `canvases/<slug>`, `.exec/design/<slug>` and `.exec/.cache/studio` directories.
The epoch is the persisted authenticated AccountLease epoch, not an auth
transition counter. Native project/run bindings retain it for scoped startup.
This grants filesystem authority only; it does not open a second database owner.

#### Finite native file operations

Native dialogs are user-paced, while every Studio IPC still uses `invokeFinite`.
Import/export therefore returns promptly with an operation token after starting
the dialog; native selection completion performs the bounded work independently.

```ts
type StudioFileOperationResult =
  | {kind: 'import'; hashes: string[]; nodeIds: string[]}
  | {kind: 'export_png'; savedPathLabel: string}
  | {kind: 'export_fig'; savedPathLabel: string}
  | {kind: 'duplicate_canvas'; projectId: string; slug: string; dirLabel: string};
type StudioFileOperationStart =
  | {state: 'completed'; result: StudioFileOperationResult}
  | {state: 'pending'; operationToken: string};
type StudioFileOperationStatus =
  | {state: 'pending'}
  | {state: 'completed'; result: StudioFileOperationResult}
  | {state: 'cancelled'}
  | {state: 'failed'; error: {code: string; message: string; retryable: boolean}};
```

| Command | Args | Result |
|---|---|---|
| `studio_file_operation_result` | `{operation_token}` | `StudioFileOperationStatus` |
| `studio_file_operation_cancel` | `{operation_token}` | `{}` |

Tokens are random UUID capabilities bound to the Console webview, authenticated
account epoch, project and operation kind. Import also binds the exact client id
for person undo ownership and cancels on that client's teardown. There is at most one active dialog per
Console, 16 pending operations and 64 retained records per host. A pending
operation expires after 10 minutes; terminal results remain queryable for 10
minutes. Capacity refuses new work and never evicts an active operation. Explicit
cancel or account/project teardown fences late callbacks before file access or
project mutation; native dialog dismissal is attempted where supported. Cancel
is idempotent for a known token. Unknown/foreign tokens return `not_found`.
UI subscribes before starting; `studio_file_operation_result` recovers a missed
completion event. Import places media through `media.place`; export writes only
the native-selected destination and returns a display label, never a path grant.

The native implementation retains one private operation context:

```rust
struct FileJob {
    state: Arc<StudioState>,
    project: Arc<Project>,
    operation: Arc<Operation>,
    connection: Arc<Connection>,
    deadline: Deadline,
}
impl FileJob {
    async fn check(&self) -> Result<(), ServiceError>;
    async fn call(&self, op: &str, args: Value) -> Result<Value, ServiceError>;
}
fn Operation::retain_work(self: &Arc<Self>) -> Result<WorkOwner, ServiceError>;
```

Check repeats exact client/project/grant and current Connection Arc authority,
operation cancellation and the original deadline before every effect and final
publication. The counted RAII WorkOwner belongs to the existing bounded
operation and moves into actual blocking work or accepted RequestTicket
settlement ownership, independently of its timed waiter. Cancellation/deadline
publishes failure promptly while retaining accepted work until correlated
completion or actual captured process exit; disconnection alone is insufficient.
No terminal operation admits new work. Capacity includes these live owners and
retains their terminal records until cleanup, without evicting them at result TTL.
The dialog flag clears only on its actual selection callback or proven launch
failure. FileJob::call uses bounded metadata arguments and the existing checked
receive for large PNG responses. It never invokes ordinary timeout-killing call,
retries, starts another host or introduces a second authority registry.
The ten-minute dialog lease is separate from one 42-second composed work
deadline, captured after selection. Authorization, disk work and host effects
consume that same deadline; each accepted host request is capped at the
existing 30 seconds. At most the existing sixteen operation owners retain
uncertain settlement, polling at a bounded cadence. Duplicate cancellation
revokes only its owned lease marker before awaiting actual settlement; owned
stage cleanup follows that settlement or captured process exit.

For owning tests without a fabricated AppHandle, extract that exact call flow:

```rust
struct RetainedFileCall {
    project: Arc<Project>, connection: Arc<Connection>, operation: Arc<Operation>,
    blobs: Arc<BlobExchange>, io: Arc<Semaphore>, deadline: Deadline, request_id: u64,
}
async fn dispatch_file_call<F, Fut>(
    retained: RetainedFileCall, op: &str, args: Value, before_effect: F,
) -> Result<Value, ServiceError>
where F: Fn() -> Fut, Fut: Future<Output = Result<(), ServiceError>>;
```

FileJob supplies only its existing full check closure before dispatch and after
checked receipt. The dispatcher retains the actual accepted RequestTicket,
captured child and operation owner through cancellation/late correlation/exit,
with no new host, retry, actor reconstruction or weaker authority. Owning tests
use real Connection requests, UUID files and current-Arc/account fencing. Direct
registry work-count tests alone do not establish dispatcher conformance.

Duplicate publication and cleanup stay inside that one retained operation
worker; returning a cancellable settlement proof to a separate caller would
lose stage ownership. Its private specialized seam is:

```rust
async fn settle_duplicate_call<F, Fut>(
    stage: Arc<DuplicateStage>, ticket: RequestTicket,
    connection: Arc<Connection>, operation: Arc<Operation>,
    owner: WorkOwner, io: Arc<Semaphore>, publish: F,
) -> Result<Value, ServiceError>
where F: FnOnce(Arc<DuplicateStage>, Value) -> Fut,
      Fut: Future<Output = Result<Value, ServiceError>>;
```

Cancellation revokes only the exact lease in counted physical IO, then waits
for the SAME accepted ticket's confirmed settlement or captured actual child
exit. Keep the stage and exact WorkOwner throughout those tasks. Only a
confirmed success with the operation still pending invokes publish. The native
closure repeats FileJob.check and its original deadline, validates the exact
result, then performs no-replace publication in the actual blocking worker.
The helper awaits that physical completion; failure/cancellation cleans only
the owned stage after settlement, holding stage and WorkOwner in that physical
cleanup. No retry, new host, timeout-killing call or separate completion grant
is introduced. Real delayed host response tests call this actual helper; lease
primitive or fixture-owned settlement tasks cannot prove coordinator lifetime.

### 2.0.1 Renderer log forwarding (`ui_log`)

`ui_log` carries one renderer log line into the native log file.
It is fire and forget and never goes through `invokeFinite`, so a log call cannot time out or log about itself.

Request: `{ event: { level, component, message, fields? } }`, camelCase, unknown fields rejected.

- `level` is `warn` or `error`. `info` and `debug` are rejected and stay in the dev console.
- `component` is 1 to 48 characters of `[A-Za-z0-9._-]`.
- `message` is 1 to 200 bytes.
- `fields` is optional JSON text of at most 2048 bytes, already redacted by the renderer logger.

A malformed event is dropped silently.
More than 100 events in a 10 second window are dropped, and the throttle is logged once per window.
There is no return value.
The renderer reduces an `Error` to its `name` and `code` before sending, so message text never crosses this command.

### 2.1 Events (Rust -> UI)

| Event | Exact UI payload |
|---|---|
| `studio://sync` | `{projectId, update, origin, clientId?}` |
| `studio://saved` | `{projectId, at}` |
| `studio://save-failed` | `{projectId, message}` |
| `studio://conflict` | `{projectId, conflict: StudioConflictState}` |
| `studio://history` | `{projectId, clientId, history: StudioHistoryState}` |
| `studio://project-state` | `{projectId, state: "missing"}` |
| `studio://generation` | `{projectId, generationId, state, done, total}` |
| `studio://run` | `{projectId, runId, phase}` |
| `studio://host` | `{state: "starting"|"ready"|"restarting"|"failed"}` |
| `studio://retired` | `{}`; native account-epoch retirement, Console only |
| `studio://agent-opened` | `{projectId, slug, threadId}` |
| `studio://file-operation` | `{projectId, operationToken, kind: "import"|"export_png"|"export_fig"|"duplicate_canvas", status: StudioFileOperationStatus}` |
| `studio://derived` | `{projectId, hash, recipe: "poster-v1"|"sprite-v1"|"peaks-v1"|"proxy-v1", state: "queued"|"ready"|"failed"}` |
| `studio://export` | `{jobId, state: "idle"|"preparing"|"capturing"|"encoding"|"verifying"|"saving"|"done"|"cancelling"|"cancelled"|"failed", pct, error?: {code, message, stderrTail?}, output?: {handle, projectId, fileName, bytes, durationMs, planHash, loudness?}}` (progress throttled to at most 4 per second; `output.handle` is a 64-hex capability served at `exec-studio://<projectId>/export/<handle>.mp4`, never a raw path) |
| `studio://drop` | `{dropToken, x, y}` (Console client coordinates in CSS pixels; paths stay native) |

Native emits `studio://retired` directly to the Console after fencing the old
account epoch and before awaiting host/file cleanup. A same-user role/session
transition also emits it; a token refresh with unchanged transition epoch does
not. It carries no identity, path or capability. This is distinct from the
run-specific, native-only Harness cleanup event. Host event filtering cannot
discard this native retirement notice as an old-generation host event.

The single Studio workspace provider subscribes before opening any replica.
On retirement it disposes every current or opening replica's admitted queue,
input and surface ownership, clears its central Canvas focus pin, and fences
all old completions. An unchanged React user id cannot preserve old bytes for
automatic replay after reopening. Ordinary host failure recovery retains its
existing semantics; account retirement does not replay an old admitted queue.

Each is added to `docs/contracts/events.md` and `ui/platform/tauri/event-contract.ts`.
The outer `sync.update.clientId` identifies only the echo of bytes accepted by
`sync.push` from that UI replica. Native person mutations, including page edits,
undo/redo, media placement/replacement and generation, omit that outer field
and reach every bound replica, including the originating person's replica.
Their `origin.clientId` remains present for person history ownership and is
never an instruction to discard the update. This distinction adds no wire
field, pending-echo registry or media-result snapshot. The private host seam is
`ProjectSession.withSyncEcho(origin: Origin, effect: () => void): void`.
It retains one exact origin reference only during the synchronous accepted
push transaction and restores the previous reference in `finally`. The update
listener sets the outer clientId only when rawOrigin is that exact reference.
Actual owning regressions apply native media events through the same-client
echo filter, preserve person undo ownership, and prove a real UI sync push still
marks its echo. Authoritative native edit/undo replies remain required for
withheld events and recovery. History
events target only the owning client/account epoch; stale revisions within the
captured recovery epoch are ignored. Authoritative open seeds the new epoch.
Conflict state is included in the initial open response and published again after
external change/resolution, including empty state. A native watcher detecting the
whole project missing emits project-state; indexed-page deletion is a recoverable
file error. File hashes and font/blob paths remain native-only. File-operation
events go only to the bound Console/account epoch and emit once on terminal result.
After retaining the exact current project/client and host connection, malformed
known sync/history/conflict DTOs or their checked exchange payloads fail that
captured generation through the existing failure path, pausing replicas for
bounded recovery instead of silently losing an update. An obsolete connection
cannot fail its replacement. Events for retired/unknown projects or clients
remain ignored before publication. Unknown event names confer no effects.
The private native worker extraction retains that same admission and queue:

```rust
struct RetainedEvent<'a> {
    project: Arc<Project>,
    connection: Arc<Connection>,
    generation: u64,
    blobs: &'a Arc<BlobExchange>,
    io: Arc<Semaphore>,
    current: &'a (dyn Fn() -> bool + Sync),
    fail: &'a (dyn Fn() + Sync),
    publish: &'a (dyn Fn(&str, Value) + Sync),
}
async fn process_project_event(
    retained: RetainedEvent<'_>, name: &str, data: Value,
);
```

`events::start` retains the sole queue and account/project registry admission.
Its current callback repeats epoch, exact Project Arc and captured Connection
Arc/generation. Failure checks that same current predicate before existing
fail_current(generation); publication checks it again before Console emission.
The worker owns checked blob receipt, strict known DTOs and saved hashes. Its
owning regression uses actual fake-host Connection/EventSink events, UUID files
and a captured-connection replacement during file IO. No AppHandle generic
expansion, second registry or scene parsing is introduced.

The private native watcher seam is
`async fn authorize_changes<T,F>(pending:&mut BTreeSet<String>,rescan:&mut bool,
authorization:F)->Result<(T,BTreeSet<String>,bool),ServiceError>` where
`F:Future<Output=Result<T,ServiceError>>`. The existing run loop passes its exact
`authority::project` future. It awaits successful authority before taking paths
or the rescan flag; transient refusal leaves both queued for the next existing
300 ms tick. Exact project/account/connection checks, the bounded 128-entry
queue, debounce and content-hash suppression remain unchanged. The owning
regression proves retained paths and full-rescan state across refusal and then
success using this same mechanically extracted helper.



Native OS Drop callbacks retain selected paths behind a random UUID capability
bound to the Console and local authenticated epoch, then publish only
`studio://drop`. Coordinates are normalized to CSS pixels for the receiving
window. At most 16 unconsumed tokens exist, each with at most 64 paths of at most
4,096 UTF-8 bytes; tokens expire after 30 seconds and are consumed once by a
checked project/client import. Account/window teardown clears them. The UI picks
the Canvas under the drop point and converts that point to scene coordinates;
native repeats account, project and client checks before file access. Capacity
refuses new tokens rather than evicting live ones. OS callbacks only capture
bounded metadata and queue the event; file reads run outside callbacks.
The private `file_operations::handle_drop(window: &tauri::Window,
event: &tauri::WindowEvent)` lives in file_operations/drop_events.rs. It accepts
only Console DragDropEvent::Drop, finite coordinates and the existing bounded
absolute UTF-8 path metadata. The callback captures the local epoch and tries
one existing sixteen-slot Studio admission permit, then returns without IO,
scale queries, token capture, emission or await. Its off-callback worker retains
that permit and one original 42-second deadline, ensures native authentication,
rechecks epoch, reads the exact Console's positive finite scale factor and
converts physical coordinates to CSS pixels. It rechecks authority before token
capture and publication. Failure removes only its newly owned token through
the existing epoch-bound take; no second queue or path-bearing event is added.
Owning fixtures cover admission/lifetime and account retirement in addition to
metadata and coordinate validation.

### 2.2 Media scheme

`exec-studio://<projectId>/<hash>.<ext>`, `exec-studio://<projectId>/derived/<hash>/<file>`, `exec-studio://<projectId>/motion/<hash>.html`, and `exec-studio://<projectId>/export/<handle>.mp4` served by `src-tauri/src/studio/media_scheme.rs`:
- Studio webviews only (`console` and `canvas-popout-*`); GET and OPTIONS only; `hash` must be 40 lowercase hex (`handle` 64 lowercase hex for `export`); else 403.
- Originals: images (`png|jpg|jpeg|webp|gif`) keep the unleased path and 8 MiB response cap; audio (`m4a|mp3|wav|aac|aiff`) and video (`mp4|mov|m4v`) require a valid `studio_media_lease` token via `?lease=<token>` or `x-studio-lease` header.
- Derived assets (`exec-studio://<projectId>/derived/<hash>/<file>`): read-only, strict filename allow-list (`poster-v1.jpg`, `sprite-v1.jpg`, `sprite-v1.json`, `peaks-v1.bin`, `peaks-v1.png`, `proxy-v1.mp4`), returns 404 when not yet generated, and never serves `.part` or `.failed` files. `proxy-v1.mp4` uses the leased A/V fast path (`?lease=<token>` or `x-studio-lease`).
- Motion fragments (`exec-studio://<projectId>/motion/<hash>.html`, 45 s command deadline): read-only `media/<hash[..2]>/<hash>.html`, strictly capped at 128 KiB (`131_072` UTF-8 bytes), no-symlink descriptor check plus SHA-1 content verification, returned with `Content-Type: text/plain; charset=utf-8` and `X-Content-Type-Options: nosniff` so HTML never enters Yjs or executes on the `exec-studio://` origin.
- Export viewer handles (`exec-studio://<projectId>/export/<handle>.mp4`): read-only range serving (`2 MiB` max per `206 Partial Content` response via `state.av_workers`) over `MediaRegistry`'s bounded 8-entry `ExportHandleTable` (`64`-hex capability bound to `(project_id, local_epoch, account_epoch)` with descriptor/parent chain verification and `clear()` on teardown, exposing no raw filesystem paths).
- Range requests: images and non-video derived files cap at 8 MiB per response (`state.media.workers`, 8 permits). Audio and video (`Original` A/V and `proxy-v1.mp4`) use the leased fast path: atomic lease/epoch/generation verification with zero daemon round trips per range read, 2 MiB max per `206 Partial Content` response, and a dedicated 4-permit worker semaphore with a bounded 32-waiter queue (2 s timeout, returning 503 only on queue overflow or timeout).
- CSP: `img-src`, `media-src` and `connect-src` gain `exec-studio:`.

The existing scheme guards expose two private owning-test seams:
`request_reference(label:&str,request:&Request<Vec<u8>>)` returns
`Result<(String,String,String),StatusCode>` and performs the same Console/GET
and validated reference checks used by the OS callback. The existing async
reader uses `require_current_project(admitted:&Arc<Project>,generation:u64,
current:Result<Arc<Project>,ServiceError>)->Result<(),ServiceError>` after I/O.
It propagates missing-project refusal and requires the same Project Arc and
captured generation before returning bytes. Account/grant/epoch reauthorization,
bounded workers, response limits and the responder panic boundary remain in
their existing owners. These seams add no public operation or authority.


## Studio native-only Canvas harness operations

The core stream lane carries four native-only operations, `studio_canvas_harness_create`, `studio_canvas_harness_send`, `studio_canvas_harness_respond` and `studio_canvas_harness_close`.
They are not `harness_session_*` or `document_harness_session_*` names, so the webview forwarder never routes them.
Only the four `canvas_harness_session_*` shell commands above reach them, through native run and account checks.
Their DTOs deny unknown keys and carry no token, path or actor.
Cancellation and the start deadline come from the stream transport itself, not from the payload.

## Studio native-only MCP authorization



Add native-only `authorize_studio_mcp` in the core filesystem lane with exact
input `{call_id,canvas?,worktree?,run_id?}` and output
`{thread_id,worktree_path,roots,actor,run_id?,account_epoch,expires_at_ms?}`.
The request contains no principal, account, context or session that can be forged
through generated request JSON. AppTools retrieves those from the retained
verified call and rechecks its deadline, current native connection and exact
tool argument targets. Execd checks current account, owned active thread, live grant/scope for
Canvas and the conversation run binding when applicable. This is the required
per-effect recheck of grant expiry/revocation after a call waited in the native
queue. Native rechecks account epoch and deadline before filesystem/host effects;
the host also fences the active run before candidate commit.

Desktop `handles_core_unary` explicitly excludes internal Studio authorization
operations, although they remain generated core operations for native use. The
daemon's request admission also requires `supports_native_session`
and the exact currently attached native connection. Remote
requests cannot call them. Test both boundaries; a UI-supplied call id grants no
access even if it names a pending call. Thread/worktree hints are resolved only
after pending-call authorization, never before it.

Add native-only `authorize_studio_worktrees {call_id}`. The exact current native
connection and retained, unexpired call supply its principal, original strict
arguments and account; caller-provided worktree or hello hints confer no
authority. Admit only the curated Canvas tools: `canvas_list` requires original
`{}`; another tool with an original `canvas` target derives that exact target
from its retained arguments. A supplied Canvas target must equal a Canvas
principal's granted project before any store query. A targetless
`canvas_models` returns `{worktrees:[],account_epoch}` without a root lookup or
filesystem scan. Creating a canvas through `canvas_open.create` requires an
explicit authorized worktree or an authorized hello workspace entry; it cannot
select an arbitrary first entry. Refuse unknown tools and malformed arguments.

Recheck the current account and live grant/conversation binding. The result is
`{worktrees:[{thread_id,worktree_path,roots}],account_epoch}` with at most 200
owned active repository threads. LocalUser may discover a closed target or list
canvases without a hello workspace hint. Canvas/Conversation principals narrow
to their verified thread before any store query or root resolution. Native
rechecks each canonical root and all path segments before scanning
`canvases/*/canvas.json`, capped at 200 canvases; Canvas results additionally
retain only the exact granted project. Discovery reads bounded manifest
metadata, never scene nodes. Before an effect, native rechecks the selected
manifest ID and calls `authorize_studio_mcp` with that exact discovered target
and worktree. The daemon compares it with the retained original canvas target
and verified scope again. A target-bearing call may use this discovered owned
worktree without a hello hint; explicit worktree arguments and create hints
must exactly select a currently authorized entry. Its router admission uses the
same internal native-only policy, including superseded-connection refusal. The
existing S6 `authorize_studio_worktree {thread_id}` remains separate.

Required refusals include changed original targets, wrong manifest IDs or
worktrees, out-of-scope projects/threads, expired or ended calls, revoked grants
and changed account epochs. Foreign canvases never appear in list results, and
targetless model discovery performs no filesystem scan.

For LocalUser enumeration, `Store::active_repository_worktrees(user_id: &str)`
returns at most 200 `Thread` rows from owned, active, undeleted repository threads
joined to that same user's undeleted repositories, ordered by last activity and
thread id. Scoped principals use the existing singular owned-thread query instead.
No renderer hint or arbitrary path filters this ownership query. An unavailable
worktree is omitted from enumeration; a requested unavailable worktree fails.
Authorization results may narrow `roots` to the validated canonical worktree
itself, avoiding repeated unrelated root lists while granting no additional reach.


### 2.3 Duplicate, Copy path and image replacement

These complete the existing Design PRD title menu and image inspector flows.
Duplicate uses the finite file-operation lifecycle without a dialog. Its token
binds source project/client, Console and account epoch. Native chooses a fresh
sibling folder inside the authorized thread's design root; title uses the
existing nonempty 256-character bound. The UI settles interactions and drains
completed edits first. The host snapshots admitted changes, including unsaved
committed edits, and refuses unresolved file/merge conflicts or active runs and
pending generations with `conflict`/`busy`.

The duplicate receives a fresh project id, title and creation timestamp. All
project-scoped page/node/variable/collection ids, immutable media, generation
records, prompts, costs, actor/run ids and node provenance remain exact, including
unused media. Missing or mismatched media fails instead of omitting data. The
original document, files, history and caches remain intact. The new project has
independent empty in-memory undo stacks; v1 stores no persistent undo stack.
The source recovery cache is never installed under the new identity. Preview is
regenerated. Copy one bounded media file at a time, checking deadlines/account
cancellation between writes. Publish the new manifest after all validated files
are present. Failed/cancelled work may clean up only its own staging files and
never removes existing source/destination files. Completion opens the returned
canvas; querying its result again does not repeat the duplicate.

Native owns a fresh private staging directory on the destination filesystem and
an exclusive ordinary `.studio-duplicate-lease` file containing its random UUID
token. Host captures directory/marker device and inode, then checks both
identities and exact bounded ASCII token before each media/text write and after
the final write. The existing 30-second request deadline also applies. Native
cancellation removes only the lease marker, retaining the directory until
correlated host completion or host epoch death. Unconfirmed completion retains
one bounded cleanup owner and operation capacity, without retries or a broad
host shutdown. Only then may native remove that operation's staging files.
Publication repeats account/client/token/deadline checks and atomically renames
without replacing an existing destination. The host receives the native-checked
final slug separately from the staging directory and returns that exact slug.

Copy path repeats authorized worktree/project-directory checks before placing
the absolute project directory as plain text on the native clipboard. It returns
no path or capability and executes no shell command.

Import replacement is allowed only with source `dialog`, without `at` or a drop
token, and selects exactly one supported image. Its token additionally binds
node, fill index and expected old hash. The index is an integer 0..99,999 within
the existing array bound; hashes use the existing 40-lowercase-hex format. After
immutable file write and media registration, native derives actor and calls
`media.replace`. The host repeats client/node/page admission and checks the
exact IMAGE fill still has `expectedHash`; a deleted/changed/locked target or
read-only page refuses mutation. One person history boundary changes only its
imageHash, preserving fit/crop/transform/opacity, sibling fills, node geometry
and generation provenance. Undo restores the prior hash and retains immutable
media and generation logs. Provenance display matches the displayed hash to
generation outputs, falling back to imported source without deleting metadata.
Return the existing import result with one hash and node id. A final mutation
failure retains the already registered immutable file.

### 10.2 Bounded XPath read worker

```ts
export interface CanvasXPathQueryArgs {
  xpath:string; name?:string; type?:string; limit?:number;
}
export interface CanvasQueryResult {
  nodes:{id:string;name:string;type:string}[];
}
export function querySandbox(graph:SceneGraph,pageId:string,
  args:CanvasXPathQueryArgs,timeoutMs?:number):Promise<CanvasQueryResult>;
```

This Node-only tools export validates the same strict query fields as section
3.8. Trusted timeoutMs is 1..6,000, default 6,000; it is not a public argument.
Host passes its smaller remaining deadline and asserts session liveness after
completion. The no-XPath branch uses copied bounded find_nodes directly.

The existing realm.js adds `StudioRealm.query(inputJSON)`. Decode nodes/root
with the existing realm codec, then call the copied pure queryByXPath without
importing Figma layout, media, fonts or WASM services. Its additive pageId option
fixes the admitted page. Export the already-copied escapeXPathName for safe
filter literals; compose filters, CANVAS exclusion and position<=limit before
evaluation. Preserve copied name/type semantics and result order. Arbitrary
XPath intermediate work remains contained by the worker's memory/time bound.

Reuse the existing request-owned worker bootstrap for trusted entrypoints
`run` and `query`, preserving rendering behavior. Both retain the 256 MiB old/
32 MiB young/4 MiB stack bounds, 5,000 ms VM CPU limit and at most 6,000 ms outer
deadline. Clear only owned timers/listeners, terminate and await worker exit
before resolving or rejecting. No retry, additional staged asset or long-lived
process is introduced. Query input uses the existing 64 MiB serialized bound;
output uses the existing MCP 256 KiB UTF-8 text limit. Validate at most the
requested 200 exact id/name/type records against the admitted snapshot.
Return invalid_arguments, too_large or timeout rather than a successful empty
result for realm failures. MCP code export also enforces that 256 KiB text cap;
separate native UI export.code retains its 8 MiB bound.

Required regressions cover equal-name page isolation, late filtered matches,
quote-safe filters, eager-result limits, expensive valid XPath timeout followed
by a responsive host ping, binary/Map revival and cleanup before completion.
The bundled production query must work without repository fallback.

### 1.5 Pre-open font manifest exchange

`fonts.set` accepts exactly one strict shape:

```ts
type FontManifest = {families: ExistingFontFamily[];files: ExistingHostFontFile[]};
type FontSetArgs =
  | {fontDir:string;families:ExistingFontFamily[];files:ExistingHostFontFile[]}
  | {fontDir:string;manifest:{file:string;bytes:number;sha256:string}};
```

The existing family/file schemas and 10,000-family/20,000-file bounds remain
unchanged. The file variant contains the whole strict UTF-8 JSON FontManifest.
Filename is a lowercase UUID v4 without suffix or separator; bytes is 1..128 MiB
and sha256 is 64 lowercase hex. Mixed/unknown fields fail; both variants return
`{}`. Use inline when the complete NDJSON frame fits its unchanged 4 MiB limit.

Native derives the private fontDir and pins every ordinary directory ancestor's
device/inode. It creates the UUID file exclusively with mode 0600, writes the
bounded manifest, synchronizes and closes, then repeats directory/file identity,
account and deadline checks before dispatch. Share the global sixteen outstanding
exchange-file permits. A timeout with unconfirmed consumption retains its permit
and owned file until correlated completion/consumption or the captured host
process actually exits. A generation change alone is not exit evidence.
No renderer-supplied path, source font path or source collection face is exposed.

The native pre-open helper shares the existing exchange owner and pool:

```rust
async fn BlobExchange::send_font_manifest(
    self: &Arc<Self>, fonts: Arc<ScannedFonts>, connection: Arc<Connection>,
    request_id: u64, value: Value, deadline: Deadline,
    io: Arc<tokio::sync::Semaphore>,
) -> Result<PreparedFontCall, ServiceError>;
fn PreparedFontCall::dispatch(self) -> Result<CallWaiter, ServiceError>;
```

Only FontCatalog supplies the scanned native directory. The private exchange
record retains `project: Option<Arc<Project>>`: ordinary blob calls always
retain Some(exact admitted project), fonts retain None plus their checked font
directory and exact captured connection. Never fabricate a project for fonts.
`FontCatalog::install` receives `state: &Arc<StudioState>`, `epoch: u64` and
`deadline: Deadline`; it repeats local authority immediately after preparation
and before dispatch. Both prepared-call types share the captured ticket, same
global sixteen permits and exact-inode cleanup in section 1.1.

Install serially once per host generation before project.open/text/render work.
This initializes the account-scoped host without requiring an already-open project
or client. Captured account/host generation and the existing composed 42-second
native / 30-second host deadlines fence late work. Account teardown never reuses
an old child for a new account; a late result cannot publish success.

The host pins fontDir and every ancestor, opens only that exact UUID with
O_NOFOLLOW, and requires a regular file whose fstat size equals marker bytes
before allocating. Read at most bytes+1; compare descriptor and path device/inode,
size, mtime and ctime plus every ancestor before/after read. Verify exact length,
SHA-256, fatal UTF-8 decoding and the complete existing strict font schema before
atomically replacing loader configuration. Failure preserves the old manifest.
The selected standalone SFNT bytes and faceIndex zero rules remain unchanged.

Cleanup removes only the admitted owned inode with its unchanged ancestor chain;
never unlink an exchanged path unconditionally after replacement. A malformed
marker can only reclaim a verified owned UUID inode, never a normalized .sfnt
file. Native retains the same identity checks for cleanup. Startup may reclaim
ordinary owned UUID files older than ten minutes while preserving font faces.
Tests cover pre-open catalogs larger than a frame, unchanged inline behavior,
digest/length/inode/symlink/UTF-8/growth refusals, preserved configuration, shared
capacity and account/host epoch fencing.

### 12.5 Scoped Canvas API availability and capability privacy (S12)

The current Console dock submits ordinary chat with Canvas context. It never
calls `useCanvasAgent.start` or creates a `canvas_scoped` session. Canvas focus
preserves the chat's selected agent, model, voice delivery and task lifecycle;
the context carries the saved Canvas id, selection, placement and image model.
Drafts must be published before chat submission. Conversation principals use
the existing authorized `canvas_*` MCP path.

The restrictions below apply to the retained native scoped-session API, not the
ordinary-chat picker. Scoped status, settlement and retirement remain available
for that API; they are not progress or Undo-run guarantees for a chat turn.

The user approved Pi remaining in ordinary chat only on 2026-10-10 and requires
proper Canvas MCP integration for all other supported coding agents. Canvas v1
therefore includes codex, claude_code, copilot, kimi_code, grok_build, opencode,
and antigravity_cli after their exact per-session MCP integration
passes verification. Pi and unknown ids fail native Canvas admission with
`unsupported_capability` before reservation, grant issuance or child startup.
Ordinary chat retains its current inventory and behavior.

Native rechecks installed harness/model and this Canvas eligibility before
admitting a run. UI filtering never substitutes for authorization. Each enabled
integration must supply the exact request-issued capability to that session's
Exec MCP child, using explicit child environment or the vendor's verified stdio
MCP descriptor. No process-global token fallback, plaintext argv, persisted
token config or shared MCP child is allowed. A global server configuration must
not shadow the scoped descriptor; choose a verified per-request server identity
or refuse the conflicting setup before publication. Process startup alone is
not proof that its Canvas tools were registered. Existing print/plan modes that
cannot call MCP do not satisfy Canvas. Record the verified vendor-specific
registration seam before implementing it; ordinary chat's adapter path stays
compatible.

The shared `HarnessModelPickerProps` supports optional
`disabledHarnessReasons?:Readonly<Record<string,string>>`. A scoped caller supplies the
Pi reason; omission preserves every existing ordinary-chat caller. A disabled
row exposes accessible disabled state and its reason, and never invokes
onHarnessChange. Canvas copy is "Canvas is not available for this agent yet."
Native refusal copy is "Canvas is not available for this agent yet. Choose
another agent." Terminal agents are not an alternate Canvas route.

An explicit scoped-session UI would need an eligible selection without changing
the parked chat's agent/model/draft. The current context-only dock uses ordinary
chat selection and does not mount that scoped picker or redirect the prompt.

The generated Rust SessionCreateRequest keeps its exact serde fields and wire
format but must never expose mcp_token through Debug, including enclosing
frames. Remove only its Debug derive in the existing build AST and implement
safe Debug without the capability value. Diagnostic redaction recognizes quoted
JSON MCP token keys and removes known launch secrets even when echoed without
a key. OpenCode child stdout/stderr passes the bounded redactor before logging;
its per-create helper forwards request.mcpToken explicitly. Resume never reuses
a Canvas capability.
A resume of the person's own chat carries a freshly issued conversation capability, so a reattached agent keeps its Exec tools.
It is issued only when no process is still attached, because issuing replaces the previous secret.
HelloFrame likewise keeps serde serialization but uses safe Debug that never
prints its token, including enclosing wire frames. No real vendor credential
echo was observed; retained
synthetic fail-before-fix regressions prove these privacy boundaries.

Required evidence covers each eligible adapter's exact descriptor/env path,
distinct same-worktree sessions and independent closure, token absence in argv/
files/diagnostics/Debug, no global fallback or resume reuse, native Pi/unknown
refusal, accessible disabled rows and parked-choice restoration. Source audits
do not replace S12's actual supported-agent turn and G4 tool evidence.

### 12.6 Authoritative admitted-session metadata and replay

The hub Registry retains admitted validated hello metadata for at most 64 live
sessions, with a checked monotonic revision. This is the existing session owner,
not a Canvas/project registry. Only the existing server-generated session-start
path can add it; no JSON/IPC method mutates admissions.

```rust
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionMetadata {
    pub revision: u64,
    pub project_id: Option<String>,
    pub workspace_path: Option<String>,
    pub harness_id: Option<String>,
}
impl Registry {
    pub fn session_metadata(&self, session: &str) -> Option<SessionMetadata>;
}
```

Identity strings are nonempty and at most 512 UTF-8 bytes, workspace paths at
most 4,096. An invalid repeat removes only that session's prior admission;
overflow refuses without evicting live sessions. Revision overflow fails closed
rather than wrapping. An admitted absent workspace differs from an unknown or
refused session. Remove metadata before session-ended provider callbacks.

Provider registration installs its instance and snapshots admitted metadata in
one short Registry State write lock. After releasing it, replay at most 64
existing session_started callbacks under catch_unwind. After each replay, check
the same provider instance and admission revision; obsolete/ended replay gets
session_ended cleanup. No callbacks or external lookups occur under Registry
locks. Replayed hints do not confer admission authority.

AppLink holds Weak<Registry>, avoiding a Registry/Provider ownership cycle, and
reads that authoritative record directly. Remove its duplicate hint-admission
map. Missing/dead registry fails contextual admission. Preserve legacy unknown
non-Canvas contextNone compatibility. A contextual call retains internal
session_revision:Option<u64>, which never enters wire JSON. Recheck identical
revision/metadata after account lookup before retaining its pending call.
trusted_call requires the same current connection, pending deadline and live
matching revision. Thus an end invalidates authority even if replay/end callback
delivery is delayed. Never acquire pending-call locks within Registry critical
sections; callbacks start only after releasing that lock.

Required regressions include sessions started before attachment, provider
replacement, end/replay/account-lookup races, 64/65 admissions without eviction,
malformed repeats, unchanged hints re-admitted with a fresh revision, provider
callback panic containment, old-connection refusal and owner release without
an Arc cycle. Existing strict hint and account/scope refusal regressions remain.

### 10.3 Shared native client retirement (S6/S9)

Native keeps client ownership in the existing Project.clients map:

```rust
enum ClientBinding {
    Active { generation: u64, host: Arc<Connection> },
    Closing { generation: u64, owner: u64, dispatched: bool, host: Arc<Connection> },
}
```

Bind each client to the exact already-admitted `Arc<Connection>` during open;
retain that same connection when transitioning to Closing. This field belongs
to the existing bounded client map, with no additional connection registry.
A later bridge replacement cannot lose the old child or substitute the new one
as dispatch target or death evidence. The captured connection is used only for
cleanup after its generation stops admitting effects.

Active admission requires the current account/project/host identity. Retiring
transitions Active to Closing under the existing client lock, cancels that
client's native file operations and wakes one cleanup owner. Closing entries
count toward the 64-client limit and prevent project idle eviction; they cannot
be rebound over an uncertain host client. Repeated retirement is idempotent for
the same known Closing identifier. Unknown clients remain not_found. Native
close returns {} after revocation, without promising host acknowledgment.

`StudioState::retire_client(project_id,client_id)` repeats existing account/
project admission without requiring a surviving directory or healthy host.
Native-only `retire_session_clients(client_id)` visits at most the twelve
existing projects and retires only that trusted MCP session's hidden client.
Derive the hidden id as `mcp:<lowercase SHA256 of server session id>`, within
the existing 128-byte limit. No renderer hint creates a binding or new project
registry. Close-owner counters are checked and never wrap.

One weak-state worker uses a coalescing Notify and bounded periodic tick, scanning
existing Closing bindings and owning at most sixteen in-flight correlations.
`HostBridge::current_connection(epoch,generation)` returns only the current
already-live matching connection during admission; it is not old-child death
evidence. Add native-only `HostBridge::capture_current(&self) -> Option<Arc<Connection>>`
to retain the exact current child even after its healthy-admission flag clears.
It never ensures, starts or replaces a child. Account teardown captures it
before fencing effects and retains its project/exchange owners until that exact
process has exited. Host ensure refuses replacement while the old captured child
is still stopping; generation change or disconnection cannot prove exit. Cleanup reads the exact retained binding connection and never starts
or restarts a host. Use the existing
safe-integer request ids and `Connection::request` for one accepted
`project.close` with its 30-second deadline. A full queue defers first dispatch.
After acceptance, dispatched stays true for that exact owner; no replay occurs.

`RequestTicket::try_settle()` accepts late correlated completion. Timeout,
cancellation or synthetic disconnection retains the slot and request owner while
the child lives. Cleanup bypasses the ordinary response-timeout path that kills
the host, so it cannot terminate unrelated work. Success {} or source-verified
project/client not_found removes only the exact project Arc, client id, generation
and close-owner token. Other errors retain the slot until confirmed process exit.
An account/host generation change alone is not proof of death.

Account/quit teardown fences effects immediately and retains captured project/
client cleanup ownership until the existing bounded child shutdown confirms
process exit. Never discard undispatched Closing records or reuse that child
under a new account. Actual exit releases only its captured owners.
No per-session task, second project mapping or unbounded queue is introduced.

Native startup adds the following private constructor seams, preserving the
existing direct spawn callers:

```rust
fn Connection::spawn_retained(
    launch: Launch, generation: u64, events: EventSink,
    retain: impl FnOnce(&Arc<Connection>),
) -> Result<(Arc<Self>, ReadyReceiver), ServiceError>;
fn HostBridge::new(
    launch: Result<Launch, ServiceError>, epoch: u64, events: EventSink,
) -> Arc<Self>;
```

`Connection::is_ready(&self) -> bool` reports a valid pinned ready frame and
current liveness. Its private confirmed-ready flag is set only after validating
that frame, before waking the startup waiter. Host live/current_connection
admission requires this getter; capture_current retains booting/failed children
independently. Taking the ready sender or alive alone cannot prove readiness.

The native metadata-only `CheckedFile::bytes(&self) -> u64` returns its captured
fstat size. Eligible ordinary UUID cleanup admission may use its existing open
with no expected digest and a metadata-only ceiling; strict marker size/digest
validation and exact size equality still precede every allocation/read. Malformed
or too-large files permit only admitted-inode cleanup, never data ingestion.

Retain the exact Connection immediately after Arc construction and before
starting the stdout reader, so a reader-start failure cannot lose child
ownership. Existing spawn delegates with a no-op retain callback. Resolve lazy
launch errors only on ensure, preserving ordinary app startup when Canvas
resources are unavailable. A kill request, elapsed grace or failed wait cannot
set Process.has_exited. Confirm actual reap/exit before releasing captured
owners; stop remaining owned process-group descendants on leader exit. Retain
ownership on uncertain exit, and prove the failure paths with owned fixtures.
The private OS helper is
`pub(super) fn observe_exit(child: &std::process::Child) -> std::io::Result<bool>`.
On macOS, verified `waitid(P_PID, child.id(), ..., WEXITED|WNOHANG|WNOWAIT)`
observes only that child's validated exit status without reaping or signaling.
No status returns false, its exact valid terminal status returns true, and
syscall/malformed-status failure returns an error.
Signal the owned group only after successful non-reaping observation while the
leader pins its numeric identity. A failed group signal, including macOS EPERM
for a zombie-only group, cannot prevent reaping a successfully observed dead
exact child. Disarm the existing numeric registry guard before that reap;
never signal that PGID afterward. EPERM is not exit proof: retain the
actual Process/Child and captured owners until successful reap plus signal-free
ESRCH group-disappearance observation. A reused PGID can conservatively retain
capacity but cannot be signaled by this worker. A non-reaping observation error
also disarms the numeric registry guard and refuses a new numeric signal while
retaining actual ownership/capacity. A later successful observation may authorize
the one owned stop; no second registry or global process policy is introduced.

An optional per-owned-child `cfg(test)` read-only observer proves that ordering:
`type ExitObserver = Arc<dyn Fn(ExitPoint, &std::process::Child, bool) + Send + Sync>`
and `enum ExitPoint { BeforeGroupSignal, BeforeReap, AfterReap, BeforeGroupObservation }`.
The bool reports whether that exact child's existing numeric registry guard is
still retained. Production fields, OS calls and default behavior are unchanged.
Owning fixtures use actual children and exact-child exit observations, record
guard absence before reap and ECHILD after reap, and refuse any later signal
point. They physically clean the retained original source before RED assertions.
No synthetic PID is signaled and no fake process launcher is introduced.

The existing global `ChildProcessRegistry` keeps its public API and sole group
set. Its shutdown snapshot does not authorize a later signal after the tracking
guard has retired. Recheck membership under the existing group mutex and hold
that mutex only across the short, nonblocking signal syscall. Guard retirement
therefore completes before exact-child reap and revokes any outstanding
snapshot's permission to signal. Preserve the existing grace, poll interval
and return-count behavior. The private injection seam is:

```rust
fn terminate_all_with<S, A>(&self, grace: Duration, signal: S, alive: A) -> usize
where S: Fn(u32, bool), A: Fn(u32) -> bool;
fn signal_if_tracked<S>(&self, process_id: u32, force: bool, signal: &S) -> bool
where S: Fn(u32, bool);
```

The public method delegates to the existing termination and observation
functions. An owning regression uses an isolated real child, its real tracking
guard and an injected signal recorder; dropping that guard during the final
observation must suppress escalation. No signal is sent to a synthetic PID.

Host startup ownership survives caller timeout/cancellation. Keep the existing
single boot mutex as an Arc and move its OwnedMutexGuard into one startup
worker; it owns the actual spawn_blocking work and retains the spawned exact
Connection in current before waiting for ready. The caller's existing four-
second readiness bound and original operation deadline remain unchanged. The
worker observes caller retirement/deadline/epoch failure, requests bounded child
shutdown and retains the boot guard/Connection until that exact process exits.
No cancelled await may release startup admission while spawn or the child still
runs. Teardown fences immediately and keeps new Studio account admission closed
until both startup ownership is quiescent and the captured child has exited.
Use the existing boot/current owners, with no second child registry or retries.

Private background-only `HostBridge::wait_stopped(&self) -> ()` is async. It
waits for the single boot owner to become quiescent and for the exact retained
current process to exit, then removes only that exited current Arc. It never
starts, retries, replaces or kills another child and never unlinks exchange
files. Account teardown fences immediately, requests the existing bounded stop,
then retains cleanup ownership through this wait before clearing old project/
media owners and publishing the latest account epoch. Quit keeps its existing
five-second total bound and does not await this ownership condition indefinitely.
`has_started` is true while the actual startup owner is active or any child is
retained, so the existing off-callback quit cleanup also covers accepted cold
startup. A missing launch with no active startup remains false.

Owning startup regressions may use a per-bridge `cfg(test)` hook, excluded from
production state and behavior: `type StartupHook = Arc<dyn Fn(StartupPoint,
Option<Arc<Connection>>) + Send + Sync>` and
`enum StartupPoint { BeforeSpawn, Retained }`. BeforeSpawn receives None;
Retained passes the exact connection to the owning fixture for safe cleanup,
without changing native current or admission. Invoke it only
inside the existing actual blocking spawn worker and after retaining the exact
connection. Controlled test channels may hold that worker while its caller is
aborted or epoch-fenced. A mechanical baseline extraction preserves the old
guard ordering for genuine runtime RED. No global hook or alternate launcher
is introduced, and no OS callback blocks.

Required regressions cover immediate effect denial with retained capacity,
late/old acknowledgment ownership, uncertain timeout with exactly one dispatch
and no child kill/restart, actual exit versus mere epoch change, bounded MCP
session retirement isolation, deletion/host failure, deferred first dispatch,
and closing-id rebind refusal.

### Canvas private harness mode and teardown

This is the retained native scoped-session contract. The Console dock's Canvas
context does not activate this mode; ordinary conversation tool authorization
remains separate.

Canvas contracts12.7 add native-only SessionCreateRequest.sessionMode='canvas_scoped'
with an explicit bounded base64url mcpToken and no delegation/planning environment.
Resume cannot accept either field. Pi/unknown Canvas agents fail before startup;
ordinary chat and private lesson behavior remain compatible. Shared descriptors
add optional name/canvasOnly, deriving a native per-session exec-canvas UUID name
and discrete --canvas-only args. Antigravity CLI uses the same
session-scoped ACP path (`agy acp`): the Canvas descriptor is passed in the ACP
newSession/resumeSession MCP server list, so the exact child capability and
--canvas-only args exist only for that session. An absent/invalid token is refused
without ordinary fallback. No batch path, global registration or configuration
rewrite occurs.

Contracts12.8 require the existing hub serve lifetime's admission guard to remove
exact authoritative Registry metadata before Provider.cancel/output teardown,
including unwind. It adds no public admission mutator or separate registry.
The verified Canvas grant owner still revokes capability on every setup/I/O failure.

### Shared checked native Studio open/create

Canonical Canvas contracts10.4 define internal checked helpers shared by UI and
MCP. Caller-owned native admission/deadline/account remain captured; after
asynchronous font/IO preparation, a native-only before_effect callback repeats
the appropriate UI owner or retained MCP call authorization immediately before
folder/host effects, with another publication recheck. No JSON authority input
or fabricated renderer window is added. Hidden MCP clients retain existing
person/account project.open ownership; verified agent actors apply only to
tool/generation effects. Existing client retirement ownership remains unchanged.

### Trusted native host exchange ownership

Native exchange ownership is derived from the already-admitted `Arc<Project>`;
there is no second project-to-directory binding map. The following internal
seams preserve the wire marker and use the existing captured connection:

```rust
pub(crate) struct SendRequest<'a> {
    request_id: u64,
    operation: &'a str,
    value: Value,
}
async fn BlobExchange::send(
    self: &Arc<Self>, project: Arc<Project>, connection: Arc<Connection>,
    request: SendRequest<'_>, deadline: Deadline,
    io: Arc<tokio::sync::Semaphore>,
) -> Result<PreparedCall, ServiceError>;
fn PreparedCall::dispatch(self) -> Result<CallWaiter, ServiceError>;
async fn CallWaiter::wait(self) -> Result<Value, ServiceError>;
async fn BlobExchange::receive(
    self: &Arc<Self>, project: Arc<Project>, connection: Arc<Connection>,
    value: Value, deadline: Deadline, io: Arc<tokio::sync::Semaphore>,
) -> Result<Value, ServiceError>;
async fn BlobExchange::receive_owned(
    self: &Arc<Self>, project: Arc<Project>, connection: Arc<Connection>,
    value: Value, deadline: Deadline, io: Arc<tokio::sync::Semaphore>,
    owner: WorkOwner,
) -> Result<Value, ServiceError>;
```

Send prepares the complete request frame, including id/op/newline, before
choosing inline versus file at the exact line limit. Project id, directory and
epochs come from that retained project, and captured connection generation must
match it. The caller repeats its current Console/MCP authority after preparation
and immediately before dispatch. Dispatch is bounded queue admission. Accepted
work moves the exact RequestTicket, global16 exchange permit and owned inode
into the existing bounded file owner until correlated settlement or actual
captured process exit. Dropping/timing out a waiter never frees them. Wait uses
the original deadline. A known-unsent prepared frame reclaims only its exact
owned inode off-thread. No caller supplies a directory or epoch authority.

Native retains a verified read-only descriptor for each owned exchange inode after
synchronizing and closing its write handle; verify it while the write descriptor
still pins that inode. Settlement cleanup compares ordinary file dev/ino and the
pinned ancestor chain, preserving foreign replacements while reclaiming a
mutated owned inode. Read validity separately checks exact size and stamps.
`BlobExchange::reclaim_old(self: &Arc<Self>, directory: PathBuf,
 deadline: Deadline, io: Arc<tokio::sync::Semaphore>) -> Result<(), ServiceError>`
is an async native-only helper. It opportunistically acquires all sixteen shared
exchange permits, skips reclamation if any are owned, then retains them and one
I/O permit in the actual blocking worker. Keep the bounded 4,096-entry scan,
ten-minute eligible UUID rule and admitted-inode cleanup. Age alone never proves
settlement of a tracked exchange or permission to release its owner.

Native positional reads refuse after eight consecutive Interrupted results,
reset that counter only on successful byte progress and retain original
operation deadlines. No failed waiter releases actual work ownership.

Receive retains the same project/connection and moves global16 exchange and
io16 permits into its actual blocking validation/owned-cleanup work, surviving
waiter cancellation. Font manifests use this same global file owner pool and
native-derived fontDir before project admission, without a fabricated Project.
Finite file-call settlement hands its exact WorkOwner into receive_owned.
Both receive paths delegate to the same private receive_inner with an optional
owner moved into the actual blocking read/cleanup closure. A timed-out receive
waiter cannot free operation capacity while that reader is still running.
The ordinary receive signature and all wire markers remain unchanged. Prove
this with an actual correlated file response and a ReceiveHook-paused read
past the original deadline, retaining capacity until physical cleanup finishes.
An owning native regression may use a per-BlobExchange `cfg(test)` hook:

### Canvas startup ownership and credential isolation

Canonical Exec Canvas contracts12.4.1 and12.7 define the private startup owners;
these additions do not add UI authority or a public JSON cleanup handle. Host
capacity includes cleanup-only failed starts. An adapter whose startup cleanup
cannot confirm exit transfers its exact session and failed close promise through
non-enumerable AdapterStartupCleanupError fields. Concurrent close observes that
same attempt; a later explicit close can retry. OpenCode retains its provisional
session and actual connection until exit is confirmed. A health-check failure
with uncertain server cleanup transfers the exact connection/failed promise
through OpenCodeStartupCleanupError, so neither layer loses the child or begins
another startup attempt.

Canvas Claude Code starts with empty strict MCP configuration and no parent
capability, then attaches its sole scoped server over the SDK control pipe and
verifies it connected before Ready. Canvas OpenCode starts without the grant or
OPENCODE_CONFIG_CONTENT in its parent environment, attaches the scoped descriptor
through its existing authenticated in-memory MCP API, and verifies connected
status before Ready. Canvas Codex retains the exact request descriptor through
thread startup and first prompt and marks its scoped MCP server required. Its
capability is delivered through filtered named child environment variables,
never a command-line value. Ordinary chat keeps its existing vendor paths.

Actual supported-vendor initialization and unrelated-child isolation evidence
are required in addition to adapter fixtures. Pi remains available for ordinary
chat only. See canonical12.7 for all eight required non-Pi Canvas agents, exact
private signatures, payload bounds, safe error handling and regression cases.

### Unsaved Canvas publishing (2026-10-11)

Canonical Canvas contracts 11.11 govern worktree-scoped drafts at
`<exec>/drafts/<repository>/<thread>/canvases/<slug>/`. New person canvases use `draft: true`;
omission/false preserves the saved `canvases/` root. Native derives both roots.

#### Canvas folder layout (2026-10-15)

Each root (the worktree, or its drafts folder) keeps a canvas in two folders.
Content lives in `canvases/<slug>/`: `canvas.json`, `pages/*.jsonl`, `media/**` and `preview.png`.
Exec's wiring lives in `.exec/design/<slug>/`:

| Path | Holds | Git |
|---|---|---|
| `generations/<generation id>.json` | One finished image request, `{"canvas":"<project id>","generation":{...}}` | Committed |
| `local/pending.jsonl` | Requests still generating on this machine, first line `{"id":"<project id>","t":"canvas"}` | Ignored |
| `local/ydoc.bin` | Recovery copy | Ignored |

`.exec/.gitignore` gets `design/*/local/` and `design/.*/` (the hidden folders duplicate and draft publishing use while they work).
A finished record file is created once and never rewritten, so histories from different people merge in git without conflicts.
A finished record wins over a pending copy of the same request.
The wiring folder is named by slug and can outlive its canvas, so every file names its canvas and files for another canvas are ignored.
An unreadable history file is skipped alone; missing history never stops a canvas opening.
Host `project.open` takes `wiringDir` (it replaced `cacheDir`) and `project.duplicate` takes the copy's `wiringDir`.
Watchers and conflict detection cover content files only.
Saved history only grows, so an accepted recovery copy takes any saved record it lacks, including one pulled from git.
History pulled while a canvas is open joins when it next opens.

| Command | Args | Result |
|---|---|---|
| `studio_project_publish_draft` | `{thread_id, project_id, slug}` | `{slug, dirLabel}` |
| `studio_project_discard_draft` | `{thread_id, project_id, slug}` | `{}` |

Publish/discard confirm all clients closed with an eight-second bound and
unload through Host `project.unload`, then verify the exact manifest identity.
Its internal `{projectId, discard?: boolean, projectDir?: string}` defaults to normal flushing;
only authorized draft discard selects `discard: true` with the native-derived exact directory.
Native verifies the registered draft root/slug/grant or the exact manifest, and Host refuses
a missing or different discard directory. That mode stops timers,
awaits already running text/cache/preview writes and releases resources without
starting a save. A completed teardown whose save failed may then be discarded.
Live clients, runs and generations remain busy in both modes.
Publish uses no-replace atomic rename to a unique saved slug; failure preserves
the draft. The draft's wiring then follows, retiring stale saved wiring by rename without deleting
it during publication; a failed wiring move never fails the publish. Each duplicate keeps its
wiring in a private operation stage until its content wins publication, so a losing duplicate
cannot overwrite the winner's history. Discard follows an explicit person choice,
removes the draft and its wiring, and never touches saved canvases.
The renderer fences, settles and closes the same session before publishing, then
retargets the same tab and reopens the saved project. A failed publish lifts the
fence and reopens the unchanged draft. The tab persists its optional draft flag.

Viewport reports optionally include at most sixteen document-space obstacles.
Both native and Host validate finite positive rectangle arrays atomically.
Omission/empty clears the previous snapshot; bounds stay in the existing admitted
client and capped per-page presentation memory. No authority/history is added.

### Catalog managed-capacity flag

`orchestration_catalog` returns `capacity.canStartManaged` next to `canStartReadOnly` and `canStartMutating`.
It is an additive bound, not a reservation, and is false while the Host session cap of 32 is full.
Details are in `orchestration.md`.

### Personal notification targets

`exec_resolve_notification_target` returns an account-checked `personal_chat` target with a Task thread `chatId`, the chat's `conversationId` that the Tasks list opens, and optional `workId`, `decisionId` and `resultId`.
The narrower ids are hints validated against that chat; they never grant execution or filesystem access.
A missing, foreign or unknown notification returns `personal_index` with neutral recovery copy, while valid Loop targets retain their existing routes.
Bot chat activation opens its existing route and briefly focuses its matching work row.
The resolved `conversationId` is opened through `harness_conversation_open`, which checks account ownership natively, so the Task opens even when it is archived or outside the loaded Tasks page.
Both `harness_conversation_open` and `harness_conversation_snapshot` mark archived Task history with `readOnly: true`; a missing flag in an older snapshot means false.
Archived history can be read and paged, but native resume/send admission still refuses it and the UI disables work mutations. Active tasks outside the loaded list open normally.
The view changes only after native lookup and leave confirmation. A newer navigation or account change makes an older open inert; a transient lookup failure keeps the current view and shows recovery copy instead of claiming the task is gone.
The in-memory focus request expires after 30 seconds and is cleared on account change or consumption.

Personal notices are produced natively from durable current worker attempts in one transaction.
An open question or current failed attempt stays an alert until its actual condition changes.
Completed work with an explicit report creates a deduplicated silent information notice with neutral wording; resource readiness still comes from native result resolution.
Renderer reconciliation cannot publish personal notices.

### Dictation shortcut

Holding the Control key (left by default, or right) dictates into whatever app has focus.
Dictation is on by default and has its own group in Voice settings.
A hold under 150 ms is ignored, and pressing any other key, a mouse button or scrolling while it is held cancels, so Control shortcuts keep working.
Escape cancels a take, and a spoken session starting takes the microphone from it.
Releasing the key sends `dictation_stop` to the Voice Input Host, which answers with `dictation_result{take_id,text}` or `dictation_failed{take_id,reason}`.
`dictation_retry` re-sends the audio of a failed take, and `dictation_cancel` drops it.
After 20 seconds the failed take's audio is dropped. The pill stays visible as `failed_expired` and offers dismissal until another take starts or dictation is cleared.
The pill uses the shell operations `dictation_view` and `dictation_action`.
Both require the primary dictation webview as caller; other windows and child pages
cannot read its state or invoke its recovery actions.
A take ends at two minutes exactly as if the key were released.
A paste is attempted only for a known editable Accessibility target with secure input off.
The target PID and focused element are checked again immediately before posting.
Unknown or changed targets offer Copy. Posting a paste shortcut does not prove
insertion, so unconfirmed delivery also keeps Copy available; text may already
have appeared in the field. No field contents are read to infer success.
The person's clipboard is saved before a paste and restored after it, unless something else was copied in between.

In self-hosted mode, `oss_providers_get`, `oss_providers_save`, and
`oss:providers_changed` carry the local provider revision and redacted key
status. The Console ignores snapshots older than the latest revision it has
seen. Native dictation waits for the local API to acknowledge the effective
key and invalidates pending delivery if that key changes.

### Voice history

The primary Console can invoke `voice_history_list {userId, query}`,
`voice_history_delete {userId, id}`, `voice_history_status {userId}`,
`voice_history_set_enabled {userId, enabled}`, and `voice_history_clear {userId}`.
The shell verifies the current native account against `userId` and scopes every
access to that account. Status returns `{ enabled, hasEntries }` without any
transcript text.

```ts
type VoiceHistoryCursor = { createdAt: number; id: string };
type VoiceHistoryQuery = {
  search?: string;
  kind?: 'voice' | 'dictation';
  since?: number;
  cursor?: VoiceHistoryCursor;
  appName?: string;
};
type VoiceHistoryPage = {
  entries: {
    id: string;
    kind: 'voice' | 'dictation';
    text: string;
    createdAt: number;
    appName: string | null;
  }[];
  nextCursor: VoiceHistoryCursor | null;
  apps: string[] | null; // Filter choices are returned only on the first page.
  enabled: boolean;
};
```

Times are epoch milliseconds, and `since` is inclusive. Search is a
case-insensitive literal substring of up to 256 characters and matches
canonically equivalent Unicode forms. Results use stable descending time and ID
order. Saved entries, deletions, and preference changes emit
`voice-history:changed` with a null payload to the active account's Console.

Each account keeps its own newest 2,000 entries on the device, with up to
16 KiB of text per entry. History is enabled by default. Turning it off retains
existing entries and stops saving new ones. Clearing removes all saved entries
for that account and discards takes already in progress. Confirmed Clerk
account deletion through this Exec instance purges the account's local rows and
preference. Signing out retains history for the next sign-in.

Voice entries contain only the person's captions, including available captions
when the voice host disconnects. Audio, practice sessions, and known secure
contexts stay out of history. The database sits outside workspace backups and
its directory is marked for exclusion from macOS system backups.

### Voice unlock lease

`voice_keys_pause { paused: boolean, lease?: number }` governs the default-deny voice unlock lease and accepts only the Console primary webview as caller.
Voice starts locked (`paused: true`) at boot, so no voice surface, global hotkey, dictation shortcut, wake-word listener, tray voice start, or corner companion runs until an authenticated Console explicitly unlocks it (`paused: false`) after onboarding finishes.
The optional monotonic `lease` number fences ownership across account switches so a late unmount or stale cleanup from an older owner cannot unlock or re-lock a newer owner's lease.
Locking (`paused: true`) immediately cancels any active dictation take, ends any live voice session, stops wake-word listening, and hides the corner companion window.
Native state resets to locked with its lease floor cleared on Console `on_page_load` (navigation or reload), sign-out (`auth_cleared`), and unresponsive Console `FallbackHide`.

### Baymax voice shortcuts

The selected Option key (left by default, or right) works inside Exec and in ordinary desktop apps.
Holding it starts push-to-talk; releasing it closes that capture gate.
Pressing the Command key on the same side while it is held toggles a hands-free call, and the later release leaves the microphone open.
The `handsfree_toggle` Voice Input Host command changes the
mode atomically in Core, so two queued toggles cannot collapse into one. Turning it
off closes the microphone and ends the call. Escape also ends the call.
A saved pair from an older build moves to the left Option key.

Spoken capture has a hard three-minute maximum from the microphone-open edge, for
both held and hands-free input. At the deadline Core clears both capture intents,
mutes native input and closes the turn through the usual end-of-turn silence path.
It keeps the live call and existing background work alive; a new hotkey gesture can
open a fresh request in the same context. Repeated starts and chat moves do not
extend an open request. Authentication retirement and shutdown invalidate its timer.
Dictation is unchanged. The pill does not show the limit; real pending work
uses `Working`. An empty capture does not fabricate work or force a task into existence.

Native permission checks belong to one gesture admission. Release or Escape invalidates
older pending checks. Pressing Command during an admitted hold switches it to hands-free without a new capture request.
Priority stop commands atomically remove pending capture starts while preserving unrelated
normal work. Account changes continue to retire every queued voice intent.
