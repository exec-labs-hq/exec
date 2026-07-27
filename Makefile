# Exec monorepo command surface.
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
MEMORY := $(ROOT)/packages/memory
API := $(ROOT)/services/api
COMPOSE_ENV_FILE := $(ROOT)/.env
DOCKER_COMPOSE_ENV := $(if $(wildcard $(COMPOSE_ENV_FILE)),--env-file $(COMPOSE_ENV_FILE),)
SQLITE_DB ?= $(HOME)/Library/Application Support/com.exec.app/exec.db
SQLITE_SNAPSHOT ?= /tmp/exec-snapshot.db

export PATH := $(HOME)/.cargo/bin:$(PATH)
MACOS_CLANG_RUNTIME := $(shell if [ "$$(uname -s)" = "Darwin" ] && command -v xcrun >/dev/null 2>&1; then clang_bin="$$(xcrun --find clang 2>/dev/null)"; if [ -n "$$clang_bin" ]; then clang_usr="$$(dirname "$$(dirname "$$clang_bin")")"; find "$$clang_usr/lib/clang" -path '*/lib/darwin/libclang_rt.osx.a' -print 2>/dev/null | sort | tail -n 1 | xargs dirname 2>/dev/null; fi; fi)
export LIBRARY_PATH := $(if $(MACOS_CLANG_RUNTIME),$(MACOS_CLANG_RUNTIME)$(if $(LIBRARY_PATH),:$(LIBRARY_PATH)),$(LIBRARY_PATH))

.PHONY: help install dev run api migrate migrate-status env-check design ui exec doctor demo sidecar-smoke \
        sqlite-db sqlite-db-path sqlite-db-snapshot sqlite-db-check \
        infra infra-check stop \
        engine engine-prereqs engine-test memory-engine memory-engine-test \
        typecheck lint test build build-core build-desktop protocol protocol-check \
        verify reliability-check reliability-faults gates gates-rust gates-ts gates-go clean perms reset-onboarding

help:
	@echo "Exec — root make targets:"
	@echo ""
	@echo "  make install       Install package-local JS deps for core and desktop."
	@echo "  make infra         Start local pgvector Postgres for API/dev work."
	@echo "  make stop          Stop local API infra containers and remove local API images."
	@echo "  make dev           Full local stack: env + DB migration + API + Tauri/Vite/sidecar."
	@echo "  make run           Alias for make dev."
	@echo "  make api           Apply migrations, then run only the local Go API."
	@echo "  make migrate       Apply all pending forward API migrations."
	@echo "  make migrate-status  Show applied/pending API migrations."
	@echo "  make sqlite-db-path Print the local desktop SQLite DB path."
	@echo "  make sqlite-db      Open the local desktop SQLite DB read-only."
	@echo "  make sqlite-db-snapshot  Copy SQLite DB to /tmp/exec-snapshot.db for DBeaver."
	@echo "  make design        Browser design studio: pill + hub, no Rust/sidecar."
	@echo "  make ui            Browser overlay-only harness."
	@echo "  make exec           Run the terminal Exec CLI."
	@echo "  make doctor        Check keys, engine, devices, models, and Node."
	@echo "  make demo          Run synthetic CLI demo."
	@echo "  make engine        Check native tools, then build execd release binary."
	@echo "  make memory-engine       Build execm (local memory engine) release binary."
	@echo "  make memory-engine-test  Run execm's Rust unit + protocol-smoke tests."
	@echo "  make typecheck     Type-check core and desktop."
	@echo "  make protocol      Regenerate the TS/Rust sidecar protocol contract."
	@echo "  make test          Run core TS tests."
	@echo "  make build         Build core and desktop frontend."
	@echo "  make verify        Full core verification."
	@echo "  make reliability-check  Audit reviewed blocking/process/failure boundaries."
	@echo "  make reliability-faults Run bounded cross-layer fault-injection suites."
	@echo "  make gates         Reliability + Rust + TS + desktop build gates."
	@echo "  make clean         Remove build artifacts."
	@echo "  make perms         Open macOS Accessibility settings."
	@echo "  make reset-onboarding  Show first-run onboarding again on next launch."

install:
	npm --prefix $(CORE) install
	npm --prefix $(DESKTOP) install

infra:
	@if ! command -v docker >/dev/null 2>&1; then \
		echo "Docker is required for local infra."; \
		exit 127; \
	fi
	cd $(API) && docker compose $(DOCKER_COMPOSE_ENV) up -d postgres bifrost-db-init bifrost

infra-check:
	@if ! command -v docker >/dev/null 2>&1; then \
		echo "Docker is required for local infra."; \
		echo "Install/start Docker, then run: make infra"; \
		exit 127; \
	fi
	@if ! docker info >/dev/null 2>&1; then \
		echo "Docker daemon is not running."; \
		echo "Start Docker, then run: make infra"; \
		exit 1; \
	fi
	@cid="$$(cd $(API) && docker compose $(DOCKER_COMPOSE_ENV) ps -q postgres 2>/dev/null)"; \
	if [ -z "$$cid" ]; then \
		echo "Local pgvector Postgres is not running."; \
		echo "Run: make infra"; \
		exit 1; \
	fi; \
	status="$$(docker inspect --format '{{.State.Health.Status}}' $$cid 2>/dev/null || true)"; \
	if [ "$$status" != "healthy" ]; then \
		echo "Local pgvector Postgres is not healthy (status: $${status:-unknown})."; \
		echo "Run: make infra"; \
		exit 1; \
	fi

stop:
	@if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then \
		cd $(API) && docker compose $(DOCKER_COMPOSE_ENV) down --remove-orphans --rmi local; \
		docker image rm exec-api:local >/dev/null 2>&1 || true; \
	else \
		echo "Docker is not running; nothing to stop."; \
	fi

env-check:
	@test -f "$(COMPOSE_ENV_FILE)" || { \
		echo "Missing $(COMPOSE_ENV_FILE)"; \
		echo "Create it with: cp .env.example .env"; \
		exit 1; \
	}

migrate: env-check infra-check
	@set -a; . "$(COMPOSE_ENV_FILE)"; set +a; cd "$(API)" && go run ./cmd/migrate up

migrate-status: env-check infra-check
	@set -a; . "$(COMPOSE_ENV_FILE)"; set +a; cd "$(API)" && go run ./cmd/migrate status

sqlite-db-check:
	@if ! command -v sqlite3 >/dev/null 2>&1; then \
		echo "sqlite3 is required for SQLite DB inspection."; \
		exit 127; \
	fi
	@if [ ! -f "$(SQLITE_DB)" ]; then \
		echo "Local desktop SQLite DB not found: $(SQLITE_DB)"; \
		echo "Run the desktop app once to create it."; \
		exit 1; \
	fi

sqlite-db-path:
	@echo "$(SQLITE_DB)"

sqlite-db: sqlite-db-check
	@sqlite3 -readonly "$(SQLITE_DB)"

sqlite-db-snapshot: sqlite-db-check
	@sqlite3 "$(SQLITE_DB)" ".backup '$(SQLITE_SNAPSHOT)'"
	@echo "SQLite snapshot written to: $(SQLITE_SNAPSHOT)"
	@echo "Use this file in DBeaver for read-only inspection."

api: migrate
	@set -a; . "$(COMPOSE_ENV_FILE)"; set +a; cd "$(API)" && exec go run ./cmd/api

dev: env-check infra engine
	@"$(ROOT)/scripts/dev-stack.sh"

run: dev

design:
	npm --prefix $(DESKTOP) run design

ui:
	npm --prefix $(DESKTOP) run ui

exec:
	npm --prefix $(CORE) run exec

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

memory-engine:
	npm --prefix $(CORE) run memory:build

memory-engine-test:
	npm --prefix $(CORE) run memory:test

typecheck:
	npm --prefix $(CORE) run typecheck
	npm --prefix $(DESKTOP) run typecheck

protocol:
	npm --prefix $(CORE) run protocol

protocol-check:
	npm --prefix $(CORE) run protocol:check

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

reliability-check:
	node scripts/check-reliability.mjs

reliability-faults:
	node scripts/reliability-faults.mjs

gates-rust:
	cd $(TAURI) && cargo check
	cd $(TAURI) && cargo clippy -- -D warnings
	cd $(TAURI) && cargo fmt --check
	cd $(TAURI) && cargo test

gates-ts:
	npm --prefix $(CORE) run typecheck
	npm --prefix $(CORE) run lint
	npm --prefix $(DESKTOP) run typecheck

gates-go:
	cd $(API) && go vet ./...
	cd $(API) && go test ./...

gates: reliability-check protocol-check gates-rust gates-ts gates-go memory-engine-test build
	@echo "All gates green."

clean:
	cd $(TAURI) && cargo clean
	rm -rf $(DESKTOP)/dist $(CORE)/dist

perms:
	open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"

reset-onboarding:
	rm -f "$(HOME)/Library/Application Support/com.exec.app/onboarded"
