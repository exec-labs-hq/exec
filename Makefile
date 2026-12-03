# Exec monorepo command surface.
#
# The repo root is not an npm package. JS dependencies live beside the package
# that declares them:
#   - packages/core/node_modules
#   - packages/studio/node_modules
#   - packages/editor/node_modules
#   - apps/desktop/node_modules
# Use this Makefile from the repo root for common dev/build/test workflows.

ROOT := $(CURDIR)
CORE := $(ROOT)/packages/core
STUDIO := $(ROOT)/packages/studio
EDITOR := $(ROOT)/packages/editor
DESKTOP := $(ROOT)/apps/desktop
TAURI := $(DESKTOP)/src-tauri
DESKTOP_RELEASE_DIR := $(ROOT)/desktop-build
ENGINE := $(ROOT)/packages/engine
RUNTIME_DIAGNOSTICS := $(ROOT)/packages/runtime-diagnostics
API := $(ROOT)/services/api
COMPOSE_ENV_FILE := $(ROOT)/.env
DOCKER_COMPOSE_ENV := $(if $(wildcard $(COMPOSE_ENV_FILE)),--env-file $(COMPOSE_ENV_FILE),)
SQLITE_DB ?= $(HOME)/Library/Application Support/com.exec.app/exec.db
SQLITE_SNAPSHOT ?= /tmp/exec-snapshot.db

export PATH := $(HOME)/.cargo/bin:$(PATH)
MACOS_CLANG_RUNTIME := $(shell if [ "$$(uname -s)" = "Darwin" ] && command -v xcrun >/dev/null 2>&1; then clang_bin="$$(xcrun --find clang 2>/dev/null)"; if [ -n "$$clang_bin" ]; then clang_usr="$$(dirname "$$(dirname "$$clang_bin")")"; find "$$clang_usr/lib/clang" -path '*/lib/darwin/libclang_rt.osx.a' -print 2>/dev/null | sort | tail -n 1 | xargs dirname 2>/dev/null; fi; fi)
export LIBRARY_PATH := $(if $(MACOS_CLANG_RUNTIME),$(MACOS_CLANG_RUNTIME)$(if $(LIBRARY_PATH),:$(LIBRARY_PATH)),$(LIBRARY_PATH))

.PHONY: help install node-deps dev qa-dev qa-stop dev-smoke run api migrate migrate-status env-check ui voice-input-smoke \
        db-generate-postgres-baseline db-generate-sqlite-baseline db-migrate-sqlite \
        harness-check harness-map \
        sqlite-db sqlite-db-path sqlite-db-snapshot sqlite-db-check \
        transcript-scale transcript-soak \
        infra infra-check stop \
        engine engine-prereqs engine-test \
        typecheck lint test build build-core build-desktop desktop-sidecars desktop-bundle-inputs desktop-app desktop-app-oss desktop-dmg build-dmg build-dmg-oss release release-dry-run release-keypair protocol protocol-check \
        verify reliability-check reliability-faults auth-release-check fatal-deps fatal-package-proof \
        fatal-package-proof-test test-scripts \
        gates gates-rust gates-ts gates-go clean clean-build-output prune perms

help:
	@echo "Exec — root make targets:"
	@echo ""
	@echo "  make install       Install package-local JS dependencies."
	@echo "  make infra         Start local pgvector Postgres for API/dev work."
	@echo "  make stop          Stop local Exec development, then remove API containers and images."
	@echo "  make dev           Start the full local stack in this terminal with labeled diagnostics."
	@echo "  make qa-dev        Start a separate Exec QA window on a same-login virtual display."
	@echo "  make qa-stop       Stop isolated QA and remove its rebuildable Rust output."
	@echo "  make dev-smoke     Bounded API startup verification."
	@echo "  make run           Alias for make dev."
	@echo "  make api           Apply migrations, then run only the local Go API."
	@echo "  make migrate       Apply all pending forward API migrations."
	@echo "  make migrate-status  Show applied/pending API migrations."
	@echo "  make db-generate-postgres-baseline  Generate PostgreSQL migration 1 from a disposable database."
	@echo "  make db-generate-sqlite-baseline    Export SQLite version-1 schemas from disposable files."
	@echo "  make db-migrate-sqlite              Initialize or migrate the local Exec SQLite database."
	@echo "  make sqlite-db-path Print the local desktop SQLite DB path."
	@echo "  make sqlite-db      Open the local desktop SQLite DB read-only."
	@echo "  make sqlite-db-snapshot  Copy SQLite DB to /tmp/exec-snapshot.db for DBeaver."
	@echo "  make transcript-scale    Measure payload-safe transcript page-read targets."
	@echo "  make transcript-soak     Observe bounded transcript resources over time."
	@echo "  make ui            Browser overlay-only harness."
	@echo "  make voice-input-smoke  Verify the narrow Voice Input Host handshake."
	@echo "  make engine        Check native tools, then build exec-audiod release binary."
	@echo "  make fatal-package-proof APP=/path/to/Exec.app  Verify packaged fatal evidence."
	@echo "  make fatal-package-proof-test  Test the packaged fatal-evidence verifier."
	@echo "  make test-scripts  Run all root script test suites."
	@echo "  make typecheck     Type-check core and desktop."
	@echo "  make protocol      Regenerate the TypeScript/Rust host protocol contracts."
	@echo "  make test          Run core TS tests."
	@echo "  make build         Build core and desktop frontend."
	@echo "  make desktop-app       Build Exec.app for local desktop testing."
	@echo "  make desktop-app-oss   Build hermetic self-hosted Exec.app with bundled Go API + PostgreSQL."
	@echo "  make build-dmg         Build Exec.app and an installable DMG into desktop-build/."
	@echo "  make build-dmg-oss     Build hermetic zero-setup OSS Exec.app + DMG into desktop-build/."
	@echo "  make desktop-dmg       Alias of build-dmg."
	@echo "  make release-keypair   Generate an Ed25519 update-signing keypair."
	@echo "  make release-dry-run   Preview the next automated GitHub release."
	@echo "  make release           Trigger an automated GitHub release from main."
	@echo "  make desktop-sidecars  Stage execd and exec-mcp for the host architecture."
	@echo "  make desktop-bundle-inputs  Stage all generated macOS bundle inputs."
	@echo "  make verify        Full core verification."
	@echo "  make reliability-check  Audit reviewed blocking/process/failure boundaries."
	@echo "  make reliability-faults Run bounded cross-layer fault-injection suites."
	@echo "  make harness-check  Gate: no clean entry point reaches the legacy coding loop."
	@echo "  make harness-map    Print the Harness Host cutover dependency map."
	@echo "  make gates         Reliability + Rust + TS + desktop build gates."
	@echo "  make clean         Remove regenerable build output (never source or deps)."
	@echo "  make prune         Prune incremental cache and bundles (keep precompiled deps)."
	@echo "  make perms         Open macOS Accessibility settings."

install:
	npm --prefix $(CORE) install --include=dev
	npm --prefix $(STUDIO) install --include=dev
	npm --prefix $(EDITOR) install --include=dev
	npm --prefix $(DESKTOP) install --include=dev
	@bash "$(ROOT)/scripts/hooks/install.sh"

node-deps:
	@for pkg_bin in \
		"$(CORE):tsc" \
		"$(STUDIO):tsc" \
		"$(EDITOR):tsc" \
		"$(DESKTOP):tauri"; do \
		pkg="$${pkg_bin%%:*}"; \
		bin="$${pkg_bin##*:}"; \
		if [ ! -x "$$pkg/node_modules/.bin/$$bin" ]; then \
			echo "[deps] installing JS dependencies in $$pkg"; \
			npm --prefix "$$pkg" ci --include=dev; \
		fi; \
	done

infra:
	@"$(ROOT)/scripts/dev/ensure-infra.sh"

infra-check:
	@"$(ROOT)/scripts/dev/ensure-infra.sh" --check-only

stop:
	@node "$(ROOT)/scripts/dev/stop-dev-supervisors.mjs" --root "$(ROOT)"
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
	@cd "$(API)" && node "$(ROOT)/scripts/build/safe-dotenv.mjs" --env-file "$(COMPOSE_ENV_FILE)" -- go run ./cmd/migrate up

migrate-status: env-check infra-check
	@cd "$(API)" && node "$(ROOT)/scripts/build/safe-dotenv.mjs" --env-file "$(COMPOSE_ENV_FILE)" -- go run ./cmd/migrate status

db-generate-postgres-baseline:
	@python3 services/api/scripts/generate-baseline.py

db-generate-sqlite-baseline:
	@python3 scripts/dev/generate-sqlite-baselines.py

db-migrate-sqlite:
	@cd "$(TAURI)" && cargo run --locked -p exec-domain --example open_local_store -- "$(SQLITE_DB)"
	@cd "$(TAURI)" && cargo run --locked -p exec-memoryd --example create_baseline_source -- "$(SQLITE_DB)" --existing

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

TRANSCRIPT_SCALE_ITERATIONS ?= 100
TRANSCRIPT_SOAK_DURATION_SECONDS ?= 10800
TRANSCRIPT_SOAK_INTERVAL_SECONDS ?= 30
TRANSCRIPT_SOAK_OUTPUT ?= /tmp/exec-transcript-soak.ndjson

transcript-scale: sqlite-db-check
	@node scripts/benchmarks/transcript-scale.mjs \
		--database "$(SQLITE_DB)" \
		--iterations "$(TRANSCRIPT_SCALE_ITERATIONS)"

transcript-soak: sqlite-db-check
	@node scripts/benchmarks/transcript-soak.mjs \
		--database "$(SQLITE_DB)" \
		--duration-seconds "$(TRANSCRIPT_SOAK_DURATION_SECONDS)" \
		--interval-seconds "$(TRANSCRIPT_SOAK_INTERVAL_SECONDS)" \
		--output "$(TRANSCRIPT_SOAK_OUTPUT)" \
		$(if $(EXEC_PID),--pid "$(EXEC_PID)",)

api: migrate
	@cd "$(API)" && exec node "$(ROOT)/scripts/build/safe-dotenv.mjs" --env-file "$(COMPOSE_ENV_FILE)" -- go run ./cmd/api
dev: env-check node-deps infra engine-prereqs
	@node "$(ROOT)/scripts/dev/stop-dev-supervisors.mjs" --root "$(ROOT)"
	@"$(ROOT)/scripts/dev/dev-stack.sh"

qa-dev: node-deps
	@node "$(ROOT)/scripts/qa/start-qa.mjs"
qa-stop:
	@node "$(ROOT)/scripts/qa/stop-qa.mjs"

dev-smoke: env-check infra
	@node "$(ROOT)/scripts/dev/stop-dev-supervisors.mjs" --root "$(ROOT)"
	@"$(ROOT)/scripts/dev/dev-stack.sh" --smoke

run: dev

ui: node-deps
	npm --prefix $(DESKTOP) run ui
voice-input-smoke:
	npm --prefix $(CORE) run voice-input:smoke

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
	npm --prefix $(STUDIO) run typecheck
	npm --prefix $(EDITOR) run typecheck
	npm --prefix $(DESKTOP) run typecheck
	npm --prefix $(DESKTOP) run typecheck:e2e

protocol:
	npm --prefix $(CORE) run protocol

protocol-check:
	npm --prefix $(CORE) run protocol:check

fatal-deps:
	@if cd $(TAURI) && cargo tree -p exec-fatal-record --edges normal --prefix none | grep -E '(^| )(app-native|tauri|rusqlite|tokio)( |$$)'; then \
		echo "exec-fatal-record must remain independent of application runtime dependencies"; \
		exit 1; \
	fi

fatal-package-proof:
	@test -n "$(APP)" || (echo "APP=/path/to/Exec.app is required"; exit 2)
	node scripts/build/verify-desktop-fatal-evidence.mjs --app "$(APP)"

fatal-package-proof-test:
	node --test scripts/build/verify-desktop-fatal-evidence.test.mjs

test-scripts:
	node --test scripts/**/*.test.mjs

lint:
	npm --prefix $(CORE) run lint
	npm --prefix $(STUDIO) run lint
	npm --prefix $(EDITOR) run lint
	npm --prefix $(EDITOR) run vendor:check
	npm --prefix $(DESKTOP) run lint
	npm --prefix $(DESKTOP) run lint:e2e

test:
	npm --prefix $(CORE) test

build-core: node-deps
	npm --prefix $(CORE) run build

build-desktop: node-deps
	npm --prefix $(DESKTOP) run build
# Tauri resolves external binaries before compiling the desktop shell. Keep the
# generated target-suffixed inputs out of source control and derive them only
# from the locked workspace binaries.
desktop-sidecars:
	node "$(ROOT)/scripts/build/build-execd-sidecars.mjs" --host

desktop-bundle-inputs: node-deps
	npm --prefix $(DESKTOP) run prepare-execd-bundle
# Tauri assembles the bundle. Sign nested code and seal the bundle before copying it.
OSS_SANITIZED_ENV = node "$(ROOT)/scripts/build/safe-dotenv.mjs" --hermetic-oss --

desktop-app:
	@node "$(ROOT)/scripts/build/safe-dotenv.mjs" --preflight-signing
	@set -e; \
	cargo_target="$${CARGO_TARGET_DIR:-$(TAURI)/target}"; \
	rm -rf "$$cargo_target/release/bundle/macos/Exec.app/Contents/Resources/oss-runtime"; \
	if [ -z "$${EXEC_UPDATE_PUBLIC_KEY:-}" ] && [ -n "$${EXEC_UPDATE_SIGNING_KEY:-}" ]; then \
		export EXEC_UPDATE_PUBLIC_KEY="$$(node "$(ROOT)/scripts/build/generate-update-manifest.mjs" --derive-public-key-env EXEC_UPDATE_SIGNING_KEY)"; \
	fi; \
	if [ -n "$${EXEC_LINUX_RUNNER_BUNDLE_DIR:-}" ] || [ -n "$${EXEC_NOTARY_PROFILE:-}" ]; then \
		(cd "$(DESKTOP)" && EXEC_OSS_MODE=false node "$(ROOT)/scripts/build/safe-dotenv.mjs" --env-file "$(ROOT)/.env" --optional --refuse-on-release -- \
			"$(DESKTOP)/node_modules/.bin/tauri" build --bundles app --no-sign); \
	else \
		(cd "$(DESKTOP)" && EXEC_OSS_MODE=false node "$(ROOT)/scripts/build/safe-dotenv.mjs" --env-file "$(ROOT)/.env" --optional --refuse-on-release -- \
			"$(DESKTOP)/node_modules/.bin/tauri" build --bundles app --no-sign --config '{"build":{"beforeBuildCommand":"npm run prepare-execd-runtime && node ../../scripts/build/stage-linux-runner-resources.mjs --development && npm run build"}}'); \
	fi; \
	source_app="$$cargo_target/release/bundle/macos/Exec.app"; \
	target_app="$(DESKTOP_RELEASE_DIR)/Exec.app"; \
	if [ ! -d "$$source_app" ]; then echo "Exec.app was not produced where expected."; exit 1; fi; \
	mkdir -p "$(DESKTOP_RELEASE_DIR)"; \
	node "$(ROOT)/scripts/build/sign-app-bundle.mjs" "$$source_app" --dsym-out "$(DESKTOP_RELEASE_DIR)/dsyms"; \
	if [ -n "$${EXEC_NOTARY_PROFILE:-}" ]; then \
		bash "$(ROOT)/scripts/build/notarize-app.sh" "$$source_app"; \
	fi; \
	rm -f "$$cargo_target/release/bundle/dmg"/*.dmg; \
	rm -rf "$$target_app"; \
	ditto "$$source_app" "$$target_app"; \
	node "$(ROOT)/scripts/build/generate-update-manifest.mjs" --app "$$target_app" --out-dir "$(DESKTOP_RELEASE_DIR)" --tauri-conf "$(TAURI)/tauri.conf.json" --arch "$$(uname -m)"; \
	echo "Desktop app: $$target_app"; \
	echo "For launch testing, copy Exec.app to Applications first."

desktop-app-oss:
	@node "$(ROOT)/scripts/build/safe-dotenv.mjs" --preflight-signing
	@set -e; \
	cargo_target="$${CARGO_TARGET_DIR:-$(TAURI)/target}"; \
	rm -f "$$cargo_target/release/bundle/dmg"/*.dmg; \
	rm -rf "$$cargo_target/release/bundle/macos/Exec.app"; \
	if [ -z "$${EXEC_UPDATE_PUBLIC_KEY:-}" ] && [ -n "$${EXEC_UPDATE_SIGNING_KEY:-}" ]; then \
		export EXEC_UPDATE_PUBLIC_KEY="$$(node "$(ROOT)/scripts/build/generate-update-manifest.mjs" --derive-public-key-env EXEC_UPDATE_SIGNING_KEY)"; \
	fi; \
	if [ -n "$${EXEC_LINUX_RUNNER_BUNDLE_DIR:-}" ]; then \
		oss_cfg='{"build":{"beforeBuildCommand":"npm run prepare-execd-runtime && node ../../scripts/build/stage-linux-runner-resources.mjs && npm run typecheck && npm run bundle -- --mode oss"}}'; \
	else \
		echo "EXEC_LINUX_RUNNER_BUNDLE_DIR is unset: building OSS bundle without the bundled Linux runner."; \
		oss_cfg='{"build":{"beforeBuildCommand":"npm run prepare-execd-runtime && node ../../scripts/build/stage-linux-runner-resources.mjs --development && npm run typecheck && npm run bundle -- --mode oss"}}'; \
	fi; \
	(cd "$(DESKTOP)" && $(OSS_SANITIZED_ENV) "$(DESKTOP)/node_modules/.bin/tauri" build --bundles app --no-sign --config "$$oss_cfg"); \
	source_app="$$cargo_target/release/bundle/macos/Exec.app"; \
	target_app="$(DESKTOP_RELEASE_DIR)/Exec.app"; \
	if [ ! -d "$$source_app" ]; then echo "Exec.app was not produced where expected."; exit 1; fi; \
	$(OSS_SANITIZED_ENV) node "$(ROOT)/scripts/build/safe-dotenv.mjs" --verify-oss-dist "$(DESKTOP)/dist"; \
	if [ -z "$${EXEC_OSS_POSTGRES_PREFIX:-}" ]; then \
		pg_build="$$(mktemp -d "$${TMPDIR:-/tmp}/exec-oss-postgres.XXXXXX")"; \
		trap 'rm -rf "$$pg_build"' EXIT; \
		export EXEC_OSS_POSTGRES_PREFIX="$$pg_build/install"; \
		$(OSS_SANITIZED_ENV) bash "$(ROOT)/scripts/build/build-oss-postgres.sh" "$$EXEC_OSS_POSTGRES_PREFIX"; \
	fi; \
	$(OSS_SANITIZED_ENV) node "$(ROOT)/scripts/build/stage-oss-runtime.mjs" --output "$$source_app/Contents/Resources/oss-runtime" --arch "$$(uname -m)"; \
	mkdir -p "$(DESKTOP_RELEASE_DIR)"; \
	$(OSS_SANITIZED_ENV) node "$(ROOT)/scripts/build/sign-app-bundle.mjs" "$$source_app" --dsym-out "$(DESKTOP_RELEASE_DIR)/dsyms"; \
	if [ -n "$${EXEC_NOTARY_PROFILE:-}" ]; then \
		$(OSS_SANITIZED_ENV) bash "$(ROOT)/scripts/build/notarize-app.sh" "$$source_app"; \
	fi; \
	rm -f "$$cargo_target/release/bundle/dmg"/*.dmg; \
	rm -rf "$$target_app"; \
	ditto "$$source_app" "$$target_app"; \
	$(OSS_SANITIZED_ENV) node "$(ROOT)/scripts/build/generate-update-manifest.mjs" --app "$$target_app" --out-dir "$(DESKTOP_RELEASE_DIR)" --tauri-conf "$(TAURI)/tauri.conf.json" --arch "$$(uname -m)" $$(if [ "$${EXEC_REQUIRE_UPDATE_KEY:-}" = "1" ]; then printf '%s' '--require-release-key'; fi); \
	echo "OSS desktop app: $$target_app"; \
	echo "dSYM archive: $(DESKTOP_RELEASE_DIR)/dsyms"; \
	echo "For launch testing, copy Exec.app to Applications first."

build-dmg:
	@node "$(ROOT)/scripts/build/safe-dotenv.mjs" --preflight-signing
	@set -e; \
	cargo_target="$${CARGO_TARGET_DIR:-$(TAURI)/target}"; \
	if [ -z "$${EXEC_NOTARY_PROFILE:-}" ] && [ "$${EXEC_REQUIRE_SIGNING:-}" != "1" ]; then \
		test -f "$(ROOT)/.env" || { echo "Missing $(ROOT)/.env (copy .env.example first, or use make build-dmg-oss)."; exit 1; }; \
	fi; \
	rm -f "$$cargo_target/release/bundle/dmg"/*.dmg; \
	rm -rf "$$cargo_target/release/bundle/macos/Exec.app/Contents/Resources/oss-runtime"; \
	if [ -z "$${EXEC_UPDATE_PUBLIC_KEY:-}" ] && [ -n "$${EXEC_UPDATE_SIGNING_KEY:-}" ]; then \
		export EXEC_UPDATE_PUBLIC_KEY="$$(node "$(ROOT)/scripts/build/generate-update-manifest.mjs" --derive-public-key-env EXEC_UPDATE_SIGNING_KEY)"; \
	fi; \
	if [ -n "$${EXEC_LINUX_RUNNER_BUNDLE_DIR:-}" ] || [ -n "$${EXEC_NOTARY_PROFILE:-}" ]; then \
		(cd "$(DESKTOP)" && EXEC_OSS_MODE=false node "$(ROOT)/scripts/build/safe-dotenv.mjs" --env-file "$(ROOT)/.env" --optional --refuse-on-release -- \
			"$(DESKTOP)/node_modules/.bin/tauri" build --bundles app --no-sign); \
	else \
		echo "EXEC_LINUX_RUNNER_BUNDLE_DIR is unset: building without the bundled Linux runner."; \
		(cd "$(DESKTOP)" && EXEC_OSS_MODE=false node "$(ROOT)/scripts/build/safe-dotenv.mjs" --env-file "$(ROOT)/.env" --optional --refuse-on-release -- \
			"$(DESKTOP)/node_modules/.bin/tauri" build --bundles app --no-sign --config '{"build":{"beforeBuildCommand":"npm run prepare-execd-runtime && node ../../scripts/build/stage-linux-runner-resources.mjs --development && npm run build"}}'); \
	fi; \
	app_bundle="$$cargo_target/release/bundle/macos/Exec.app"; \
	if [ ! -d "$$app_bundle" ]; then echo "Exec.app was not produced where expected."; exit 1; fi; \
	mkdir -p "$(DESKTOP_RELEASE_DIR)"; \
	node "$(ROOT)/scripts/build/sign-app-bundle.mjs" "$$app_bundle" --dsym-out "$(DESKTOP_RELEASE_DIR)/dsyms"; \
	if [ -n "$${EXEC_NOTARY_PROFILE:-}" ]; then \
		bash "$(ROOT)/scripts/build/notarize-app.sh" "$$app_bundle"; \
	fi; \
	rm -rf "$(DESKTOP_RELEASE_DIR)/Exec.app"; \
	ditto "$$app_bundle" "$(DESKTOP_RELEASE_DIR)/Exec.app"; \
	node "$(ROOT)/scripts/build/generate-update-manifest.mjs" --app "$(DESKTOP_RELEASE_DIR)/Exec.app" --out-dir "$(DESKTOP_RELEASE_DIR)" --tauri-conf "$(TAURI)/tauri.conf.json" --arch "$$(uname -m)" $$(if [ "$${EXEC_REQUIRE_UPDATE_KEY:-}" = "1" ]; then printf '%s' '--require-release-key'; fi); \
	dmg_name="$$(node "$(ROOT)/scripts/build/safe-dotenv.mjs" --print-dmg-name "$(TAURI)/tauri.conf.json" "$$(uname -m)")"; \
	dmg_out="$(DESKTOP_RELEASE_DIR)/$$dmg_name"; \
	bash "$(ROOT)/scripts/build/make-dmg.sh" "$(DESKTOP_RELEASE_DIR)/Exec.app" "$$dmg_out"; \
	echo "Desktop app: $(DESKTOP_RELEASE_DIR)/Exec.app"; \
	echo "Desktop DMG: $$dmg_out"; \
	echo "Open the DMG and drag Exec to Applications before launching."

build-dmg-oss: desktop-app-oss
	@set -e; \
	dmg_name="$$(node "$(ROOT)/scripts/build/safe-dotenv.mjs" --print-dmg-name "$(TAURI)/tauri.conf.json" "$$(uname -m)")"; \
	dmg_out="$(DESKTOP_RELEASE_DIR)/$$dmg_name"; \
	$(OSS_SANITIZED_ENV) bash "$(ROOT)/scripts/build/make-dmg.sh" "$(DESKTOP_RELEASE_DIR)/Exec.app" "$$dmg_out"; \
	echo "OSS desktop app: $(DESKTOP_RELEASE_DIR)/Exec.app"; \
	echo "OSS desktop DMG: $$dmg_out"; \
	echo "Open the DMG and drag Exec to Applications before launching."

desktop-dmg: build-dmg

release-keypair:
	@node "$(ROOT)/scripts/build/generate-update-manifest.mjs" --generate-keypair

release-dry-run:
	@node "$(ROOT)/scripts/release/trigger-release.mjs" --dry-run $(if $(VERSION),--version "$(VERSION)",)

release:
	@node "$(ROOT)/scripts/release/trigger-release.mjs" $(if $(VERSION),--version "$(VERSION)",)
build: build-core build-desktop

verify:
	npm --prefix $(CORE) run verify

reliability-check:
	node scripts/ci/check-reliability.mjs

reliability-faults:
	node scripts/ci/reliability-faults.mjs

auth-release-check:
	node scripts/ci/check-auth-release-safety.mjs

# Harness Host cutover: fail if an entry point declared clean still reaches the
# legacy coding loop. See planning/features/2026-07-30-harness-host.md (T1/T10).
harness-check:
	node scripts/ci/audit-harness-cutover.mjs --gate

harness-map:
	node scripts/ci/audit-harness-cutover.mjs

gates-rust: desktop-bundle-inputs
	cd $(TAURI) && cargo check
	cd $(TAURI) && cargo clippy --all-targets -- -D warnings
	cd $(TAURI) && cargo fmt --check
	cd $(TAURI) && cargo test
	@if [ "$$(uname -s)" = "Darwin" ]; then node "$(ROOT)/scripts/build/test-exec-media.mjs"; fi

gates-ts:
	npm --prefix $(CORE) run typecheck
	npm --prefix $(CORE) run lint
	npm --prefix $(STUDIO) run typecheck
	npm --prefix $(STUDIO) run lint
	npm --prefix $(EDITOR) run typecheck
	npm --prefix $(EDITOR) run lint
	npm --prefix $(EDITOR) run vendor:check
	npm --prefix $(EDITOR) test
	npm --prefix $(DESKTOP) run typecheck
	npm --prefix $(DESKTOP) test
# Both database URLs are set here on purpose. Every Go suite that asserts
# database behaviour skips without them, and a skipped gate reads exactly like a
# passing one. The migration round-trip needs its own disposable database
# because it migrates down and back up; it is derived from DATABASE_URL unless
# EXEC_TEST_MIGRATION_DATABASE_URL is already set.
#
# -count=1 because these suites assert against a live database, and Go's test
# cache cannot see that the database changed underneath a cached pass.
gates-go: env-check infra-check
	@set -e; \
	db_url="$$(node "$(ROOT)/scripts/build/safe-dotenv.mjs" --get "$(COMPOSE_ENV_FILE)" DATABASE_URL)"; \
	mig_override="$$(node "$(ROOT)/scripts/build/safe-dotenv.mjs" --get "$(COMPOSE_ENV_FILE)" EXEC_TEST_MIGRATION_DATABASE_URL)"; \
	migration_url="$${mig_override:-$$(printf '%s' "$$db_url" | sed -E 's#/[^/?]+(\?|$$)#/exec_migration_test\1#')}"; \
	if ! psql "$$db_url" -tAc "SELECT 1 FROM pg_database WHERE datname='exec_migration_test'" | grep -q 1; then \
		psql "$$db_url" -q -c 'CREATE DATABASE exec_migration_test' \
			|| { echo "Could not create exec_migration_test. Create it, or set EXEC_TEST_MIGRATION_DATABASE_URL."; exit 1; }; \
	fi; \
	cd "$(API)" && go vet ./... \
	&& EXEC_TEST_DATABASE_URL="$$db_url" EXEC_TEST_MIGRATION_DATABASE_URL="$$migration_url" \
		node "$(ROOT)/scripts/build/safe-dotenv.mjs" --env-file "$(COMPOSE_ENV_FILE)" -- go test -count=1 ./...
gates: reliability-check auth-release-check harness-check protocol-check gates-rust gates-ts gates-go build
	@echo "All gates green."

# Rust crates that produce a target/ directory. Keep this list in sync when
# adding a new crate, otherwise its artifacts grow unnoticed. The old clean
# target only covered src-tauri, which is how engine/ and memory/ silently
# accumulated gigabytes of dead build output.
RUST_CRATES := $(TAURI) $(ENGINE) $(RUNTIME_DIAGNOSTICS)

# Remove regenerable build output only.
#
# Deliberately in scope (all gitignored, all rebuilt from source):
#   - Rust target/ dirs and the managed dev build, leaving QA to qa-stop
#   - compiled JS bundles in dist/
#   - local packaged application bundle in apps/desktop/release
#   - generated sidecars in src-tauri/binaries and resources
#   - local test traces
#
# Deliberately NOT in scope, do not add them:
#   - source code of any kind
#   - node_modules (restoring needs network + a clean lockfile)
#   - .env, credentials, the SQLite database, planning/
clean:
	+@bash "$(ROOT)/scripts/dev/dev-stack.sh" clean "$(MAKE)" -f "$(abspath $(firstword $(MAKEFILE_LIST)))" clean-build-output

clean-build-output:
	@set -e; \
	test "$${EXEC_DEV_CLEAN_LOCKED:-}" = 1; \
	for crate in $(RUST_CRATES); do \
		if [ ! -f "$$crate/Cargo.toml" ]; then \
			echo "skip (not a crate): $$crate"; \
			continue; \
		fi; \
		if [ "$$crate" = "$(TAURI)" ]; then \
			echo "clean: $$crate/target"; \
			if [ -d "$$crate/target" ]; then \
				find "$$crate/target" -mindepth 1 -maxdepth 1 ! -name qa ! -name '.qa-build*' -exec rm -rf {} +; \
			fi; \
		else \
			echo "cargo clean: $$crate"; \
			(cd "$$crate" && CARGO_BUILD_BUILD_DIR="$$crate/target" cargo clean --target-dir "$$crate/target"); \
		fi; \
	done; \
	if [ -d "$(TAURI)/binaries" ]; then \
		find "$(TAURI)/binaries" -mindepth 1 -maxdepth 1 ! -name qa -exec rm -rf {} +; \
	fi; \
	for bundle in "$(DESKTOP)/dist" "$(CORE)/dist" "$(STUDIO)/dist" "$(EDITOR)/dist" "$(DESKTOP_RELEASE_DIR)" "$(TAURI)/resources/exec-harness" "$(TAURI)/resources/exec-notify.app" "$(TAURI)/resources/exec-media.app" "$(CORE)/traces"; do \
		if [ -e "$$bundle" ]; then \
			echo "remove: $$bundle"; \
			rm -rf "$$bundle"; \
		fi; \
	done; \
	echo ""; \
	df -h "$(ROOT)" | tail -1 | awk '{print $$4" free ("$$5" used)"}'

# Prune bloated incremental compilation caches and build bundles without
# deleting precompiled external crate dependencies.
prune:
	@set -e; \
	for crate in $(RUST_CRATES); do \
		inc="$$crate/target/debug/incremental"; \
		if [ -d "$$inc" ]; then \
			echo "prune: $$inc"; \
			rm -rf "$$inc"; \
		fi; \
		inc_rel="$$crate/target/release/incremental"; \
		if [ -d "$$inc_rel" ]; then \
			echo "prune: $$inc_rel"; \
			rm -rf "$$inc_rel"; \
		fi; \
	done; \
	for bundle in "$(DESKTOP)/dist" "$(CORE)/dist" "$(STUDIO)/dist" "$(EDITOR)/dist" "$(CORE)/traces"; do \
		if [ -e "$$bundle" ]; then \
			echo "remove: $$bundle"; \
			rm -rf "$$bundle"; \
		fi; \
	done; \
	echo ""; \
	df -h "$(ROOT)" | tail -1 | awk '{print $$4" free ("$$5" used)"}'

perms:
	open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
