# Vox monorepo command surface.
#
# The repo root is not an npm package. JS dependencies live beside the package
# that declares them:
#   - packages/core/node_modules
#   - apps/desktop/node_modules
#
# Use this Makefile from the repo root for common dev/build/test workflows.

ROOT := $(CURDIR)
CORE := $(ROOT)/packages/core
DESKTOP := $(ROOT)/apps/desktop
TAURI := $(DESKTOP)/src-tauri
ENGINE := $(ROOT)/packages/engine

export PATH := $(HOME)/.cargo/bin:$(PATH)

.PHONY: help install dev run design ui vox doctor demo sidecar-smoke \
        engine engine-prereqs engine-test typecheck lint test build build-core build-desktop \
        verify gates gates-rust gates-ts clean perms reset-onboarding

help:
	@echo "Vox — root make targets:"
	@echo ""
	@echo "  make install       Install package-local JS deps for core and desktop."
	@echo "  make dev           Build voxd, then boot Tauri + Vite + TS core sidecar."
	@echo "  make run           Alias for make dev."
	@echo "  make design        Browser design studio: pill + hub, no Rust/sidecar."
	@echo "  make ui            Browser overlay-only harness."
	@echo "  make vox           Run the terminal Vox CLI."
	@echo "  make doctor        Check keys, engine, devices, models, and Node."
	@echo "  make demo          Run synthetic CLI demo."
	@echo "  make engine        Check native tools, then build voxd release binary."
	@echo "  make typecheck     Type-check core and desktop."
	@echo "  make test          Run core TS tests."
	@echo "  make build         Build core and desktop frontend."
	@echo "  make verify        Full core verification."
	@echo "  make gates         Rust + TS + desktop build gates."
	@echo "  make clean         Remove build artifacts."
	@echo "  make perms         Open macOS Accessibility settings."
	@echo "  make reset-onboarding  Show first-run onboarding again on next launch."

install:
	npm --prefix $(CORE) install
	npm --prefix $(DESKTOP) install

dev: engine
	npm --prefix $(DESKTOP) run tauri dev

run: dev

design:
	npm --prefix $(DESKTOP) run design

ui:
	npm --prefix $(DESKTOP) run ui

vox:
	npm --prefix $(CORE) run vox

doctor:
	cd $(CORE) && npx tsx src/index.tsx doctor

demo:
	npm --prefix $(CORE) run demo

sidecar-smoke:
	cd $(CORE) && printf '{"t":"hello","v":1}\n{"t":"shutdown"}\n' | node_modules/.bin/tsx src/sidecar/main.ts

engine: engine-prereqs
	npm --prefix $(CORE) run engine:build

engine-prereqs:
	@missing=""; \
	for tool in cargo cmake meson ninja pkg-config; do \
		if ! command -v $$tool >/dev/null 2>&1; then missing="$$missing $$tool"; fi; \
	done; \
	if [ -n "$$missing" ]; then \
		echo "Missing native build tools:$$missing"; \
		echo ""; \
		echo "Install them on macOS with:"; \
		echo "  brew install cmake meson ninja pkg-config"; \
		echo ""; \
		echo "Then rerun:"; \
		echo "  make dev"; \
		exit 127; \
	fi

engine-test:
	npm --prefix $(CORE) run engine:test

typecheck:
	npm --prefix $(CORE) run typecheck
	npm --prefix $(DESKTOP) run typecheck

lint:
	npm --prefix $(CORE) run lint

test:
	npm --prefix $(CORE) test

build-core:
	npm --prefix $(CORE) run build

build-desktop:
	npm --prefix $(DESKTOP) run build

build: build-core build-desktop

verify:
	npm --prefix $(CORE) run verify

gates-rust:
	cd $(TAURI) && cargo check
	cd $(TAURI) && cargo clippy -- -D warnings
	cd $(TAURI) && cargo fmt --check
	cd $(TAURI) && cargo test

gates-ts:
	npm --prefix $(CORE) run typecheck
	npm --prefix $(CORE) run lint
	npm --prefix $(DESKTOP) run typecheck

gates: gates-rust gates-ts build
	@echo "All gates green."

clean:
	cd $(TAURI) && cargo clean
	rm -rf $(DESKTOP)/dist $(CORE)/dist

perms:
	open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"

reset-onboarding:
	rm -f "$(HOME)/Library/Application Support/co.ema.voxharness/onboarded"
