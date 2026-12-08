# Releasing Exec

Releases are manual.
Nothing publishes on a push, a tag, or a schedule.
There is no Apple Developer ID yet, so builds are not notarized.
Trust comes from the update signing key built into the app.

## Run a release

```bash
make release-dry-run            # prints the next version, dispatches nothing
make release                    # publishes: dispatches desktop-release with publish=true
make release VERSION=0.2.0      # explicit version
```

Or open Actions, desktop-release, Run workflow, and tick publish.
A publish run must be on `main`, needs green CI for that exact commit, and waits for you to approve the `Release` environment.

## Rehearse without publishing

Run desktop-release from any branch with publish left unticked.
Every run builds both the Apple Silicon and Intel installers, and a publish run needs both to pass.
Each architecture signs its update archive with a throwaway key, and Assemble verifies the signatures, merges the manifest, and uploads the result as an artifact.
Nothing is published and the real keys are never read.
Do this after any change to the build, the Dependabot bumps, or the workflow itself.

The Intel runner builds CPU-only ONNX Runtime 1.24.2 from pinned Microsoft source and caches the static archive by source, SDK, and build recipe.
The audio engine links the archive into the executable. A clean Intel install needs no system ONNX Runtime.
The Intel job verifies the running Node executable against the pinned distribution before compiling Rust. Packaging reuses that exact executable after checking its checksum and system library dependencies.
The Intel job verifies the installed app's architecture and bundled runtimes, replays a speech fixture through the installed audio engine, and runs the wake-word fixtures before Assemble can accept the artifacts.

## What a release contains

| Asset | Purpose |
|---|---|
| `Exec-macOS-arm64.dmg`, `Exec-macOS-x86_64.dmg` | Stable names for the landing page |
| `Exec_<version>_<arch>.dmg` | Versioned installers |
| `Exec_<version>_<arch>.app.zip` | What the in-app updater downloads |
| `latest.json` | Signed update manifest for both architectures |
| `Exec_<version>_<arch>.dsyms.zip` | Symbols for crash reports |

The landing page links to `https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-arm64.dmg` and `.../Exec-macOS-x86_64.dmg`.
The app reads `https://github.com/exec-labs-hq/exec/releases/latest/download/latest.json`.
Both follow whichever release is marked latest.

## Secrets (GitHub Environment `Release`)

| Secret | Created with |
|---|---|
| `EXEC_UPDATE_SIGNING_KEY` | `make release-keypair`, store `privateKeyBase64` |
| `MOTION3D_SIGNING_SEED_HEX` | Seed matching the verifier key pinned in `packages/editor` |

Never rotate `EXEC_UPDATE_SIGNING_KEY` casually.
The public half is built into every installed app, so installed apps stop accepting updates signed with a new key.
A rotation needs a release signed with the old key that carries the new public key.

## Pulling a bad release

Mark the previous release as latest, or delete the bad one.
`latest.json` and the stable DMG names follow immediately.
Installed apps only update to a version higher than their own, so a rollback ships as a new, higher version.

## First launch without notarization

macOS asks the user to confirm the first launch once.
The release notes explain it.
In-app updates are downloaded by Exec itself, so they open without that step.
