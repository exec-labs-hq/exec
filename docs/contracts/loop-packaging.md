# Packaged Loop native verification

The Console, execd, and exec-notify helper must have valid release signatures
from the same Apple team, with identifiers `com.exec.app`, `com.exec.app.execd`,
and `com.exec.app.exec-notify`. The helper rejects unsigned, ad-hoc, foreign-team,
and unexpected executable callers. Its socket is private to the current macOS
user. Native activation carries only a bounded opaque inbox ID.

Set `APPLE_SIGNING_IDENTITY` to the release identity and `EXEC_REQUIRE_SIGNING=1`
before `npm --prefix apps/desktop run prepare-execd-bundle` and the normal Tauri
bundle build. The helper and sidecar staging scripts fail closed when release
signing is requested without an identity. Development helper compilation uses
an explicit ad-hoc mode and is not evidence of packaged notification behavior.
After building, run `node scripts/build/verify-exec-notify-package.mjs --app
<absolute Exec.app path> --architecture arm64` (or `x86_64`). Verification checks
bundle metadata, architecture, strict signatures, daemon identifier, and shared
team. It does not substitute for the native OS tests below.

The authenticated helper socket supports the additive version-1 query
`{"version":1,"request":"readiness"}`. Its fixed `status` response is `ready`,
`pending`, `denied`, or `unavailable`. A connected socket is not authorization.
The daemon leaves banners unclaimed while permission is pending or denied,
observes status at most once per second in those states, and checks readiness
again before each claim after a grant. Status reads do not prompt or submit.
The helper asks for initial permission once at launch. Unknown, missing, or
malformed readiness fails closed before the durable claim. Startup failures
retain a separate finite retry budget; permission waiting does not spend it.
Ship the helper and daemon from the same build, with no connectivity fallback
for an older helper. Existing notice and submission acknowledgement frames
remain unchanged, and an uncertain submission still consumes its prior claim.

Use a disposable owned project and private test data root for native QA:

1. Sign in and start a supported managed-agent Loop. Verify its saved Run page,
   report, Plan checklist, inbox fact, and exactly-once settlement.
2. Close the Console fully. Confirm one independently supervised execd remains
   and a scheduled Loop launches after the Console has exited.
3. Reopen the Console and verify reconnect retains the same daemon owner. Test
   same-build restart and a signed compatible upgrade; no competing process may
   own the root. A crash must recover pending durable state before new starts.
4. On a fresh notification permission state, create a recent actionable Loop
   fact before answering the prompt. Confirm it remains unclaimed while pending
   and denied, then submits once after permission is granted in OS settings.
   Confirm a later permission denial defers new facts. With the Console absent,
   cause a recent actionable Loop inbox fact. Confirm
   the signed helper displays the saved bounded title/body once. Click it and
   confirm cold activation waits for sign-in and opens the exact owned Run.
5. Repeat warm activation, sign-out, account switch, deleted Loop/project, and
   resolved or archived history clicks. No foreign account can open or resume.
6. Quit during an in-flight pass. Confirm bounded joins and the clean marker
   only after exclusive Store closure/checkpoint. Force termination separately
   and verify unexpected-stop wording rather than clean-quit recovery.
7. Capture light/dark surfaces and narrow widths. Check keyboard tab order,
   schedule arrow keys, form retry paths, Dialog Cancel/Escape, Run answer and
   Resume, history expansion, sidebar routing, and accessibility names.

A missing signing identity or OS permission blocks these native proof gates.
Keep the source and other passing evidence; do not label core P0-P7 complete
until these steps succeed with a release-signed installed package.
