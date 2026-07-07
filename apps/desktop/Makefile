# Vox app-native — one entry point for every dev/build/verify command.
#
# Why this exists: commands are split across packages (this Tauri app, the TS
# core at ../../packages/core, the Rust engine at ../../packages/engine) and
# Rust needs ~/.cargo/bin on PATH, which the login shell here does not always
# have. This Makefile hides both facts so you never retype the long invocations
# or hit "cargo: command not found".
#
# How it fits: `make dev` boots the whole stack — Tauri Rust shell + Vite UI +
# the TS core sidecar (packages/core/src/sidecar) which itself spawns voxd.
# Run `make` (or `make help`) to see everything.

# --- paths & environment ------------------------------------------------------

# This app lives in apps/desktop/; the TS core ("voxy") is at ../../packages/core
# and the Rust engine at ../../packages/engine (see docs/ARCHITECTURE.md).
APP := $(CURDIR)
VOX := $(abspath $(CURDIR)/../../packages/core)

# Put cargo on PATH for every recipe — the user's shell profile may omit it,
# which is the "cargo metadata: No such file or directory" failure mode.
export PATH := $(HOME)/.cargo/bin:$(PATH)

# Fallback summon key for `make dev-key` — an accelerator needs no macOS
# permission, unlike the fn/🌐 CGEventTap. Override: `make dev-key KEY="F5"`.
KEY ?= F6

# Every target is a command, not a file — declare them so make never skips one
# because a same-named file happens to exist.
.PHONY: help dev dev-key ui design install engine sidecar-smoke typecheck build \
        gates gates-rust gates-ts clean perms

# --- default: self-documenting help ------------------------------------------

# `make` with no target prints this menu (grep pulls the ## comments below).
help:
	@echo "Vox app-native — make targets:"
	@echo ""
	@echo "  make dev           Boot everything (Tauri + Vite UI + TS core sidecar)."
	@echo "  make dev-key       Same, but summon via accelerator KEY=$(KEY) (no macOS"
	@echo "                     permission needed — use if the fn key won't fire)."
	@echo "  make design        DESIGN STUDIO — pill + admin panel (hub) on ONE page in"
	@echo "                     the browser, populated, no Rust/sidecar. Iterate freely."
	@echo "  make ui            UI ONLY in the browser — no Rust, no sidecar. Opens the"
	@echo "                     overlay alone with a toolbar to drive every pill state."
	@echo "  make install       npm install in BOTH packages (run once after clone)."
	@echo "  make engine        Rebuild the Rust audio engine (voxd, release)."
	@echo "  make sidecar-smoke Handshake test of the TS core alone (no UI)."
	@echo "  make typecheck     tsc --noEmit for BOTH packages."
	@echo "  make build         Production frontend build (tsc + vite)."
	@echo "  make gates         Full verification: Rust + TS gates + build."
	@echo "  make clean         Remove build artifacts (cargo target, dist)."
	@echo "  make perms         Open the macOS permission pane the fn key needs."

# --- run ----------------------------------------------------------------------

# The one you'll use most: Vite + cargo + the TS-core sidecar, hot-reloading.
# fn/🌐 is the primary summon key; ⌥Space is the built-in accelerator fallback.
dev:
	npm run tauri dev

# Same stack, but forces the summon accelerator to KEY (default F6). Use this
# when the fn key does nothing and you don't want to grant Accessibility yet.
dev-key:
	VOX_HOTKEY="$(KEY)" npm run tauri dev

# The design loop you'll reach for: plain Vite in the browser, NO Rust and NO
# sidecar. Opens /dev/ — the studio — which shows the pill AND the hub (admin
# panel) side by side on a fake desktop, each populated with a mock session via
# its own dev-harness, with a shared theme + wallpaper switch. Edit any
# component and the frame hot-reloads. No fn/space/lock ceremony to see the hub.
design:
	npm run design

# UI-only: plain Vite in the browser, NO Rust and NO sidecar — instant reload
# for pill/overlay work. Opens /overlay/ ALONE with a dev toolbar (top of page)
# that fires core events so you can flip through every state and inject captions,
# tool rows, approval gates, errors, and a live waveform by hand.
ui:
	npm run ui

# --- setup --------------------------------------------------------------------

# Install deps in both packages. The TS core carries the real brain/voice SDKs;
# this app carries Tauri + React. Both are needed before `make dev`.
install:
	npm install
	cd $(VOX) && npm install

# Rebuild voxd (the Rust mic/AEC engine the sidecar spawns). Only needed if you
# change engine/ — the checked-in release binary already works otherwise.
engine:
	cd $(VOX) && npm run engine:build

# --- verify -------------------------------------------------------------------

# Boot the TS core headless and confirm it reaches the ready handshake, then
# exits clean. Fastest way to prove the brain works without launching the UI.
sidecar-smoke:
	cd $(VOX) && printf '{"t":"hello","v":1}\n{"t":"shutdown"}\n' | node_modules/.bin/tsx src/sidecar/main.ts

# Type-check both packages (no output emitted — pure correctness gate).
typecheck:
	npm run typecheck
	cd $(VOX) && npm run typecheck

# Production frontend bundle (also runs tsc first via the npm script).
build:
	npm run build

# Rust side of the app shell: compile, lint (warnings are errors), format check,
# and the unit-test suite. Mirrors what CI would enforce.
gates-rust:
	cd $(APP)/src-tauri && cargo check
	cd $(APP)/src-tauri && cargo clippy -- -D warnings
	cd $(APP)/src-tauri && cargo fmt --check
	cd $(APP)/src-tauri && cargo test

# TS core gates: type-check + strict lint (zero warnings allowed).
gates-ts:
	cd $(VOX) && npm run typecheck && npm run lint

# Everything a merge should pass: both language gates plus a real build.
gates: gates-rust gates-ts typecheck build
	@echo "All gates green."

# --- housekeeping -------------------------------------------------------------

# Wipe build artifacts. `make dev` rebuilds them; harmless, just slower next run.
clean:
	cd $(APP)/src-tauri && cargo clean
	rm -rf $(APP)/dist

# The fn/🌐 summon key is a low-level CGEventTap; macOS gates it behind
# Accessibility. This opens that exact settings pane — enable your terminal.
perms:
	open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
