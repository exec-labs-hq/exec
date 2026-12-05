import { defineConfig } from '@playwright/test';
import base from './playwright.config.js';

// Diagnostics live outside e2e/specs so they never join a CI shard. Run them with
// `npx playwright test -c playwright.diagnostics.config.ts`.
export default defineConfig({ ...base, testDir: './e2e/diagnostics', timeout: 90_000 });
