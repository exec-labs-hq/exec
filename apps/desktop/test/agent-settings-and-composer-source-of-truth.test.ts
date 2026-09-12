import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { readinessLabel as terminalReadinessLabel } from "../ui/console/agent-readiness.js";

const here = dirname(fileURLToPath(import.meta.url));
const agentSettingsSource = readFileSync(resolve(here, "../ui/console/AgentSettingsPage.tsx"), "utf8");
const harnessComposerSource = readFileSync(resolve(here, "../ui/console/HarnessComposer.tsx"), "utf8");
const mainSource = readFileSync(resolve(here, "../ui/console/main.tsx"), "utf8");
const settingsPrimitivesSource = readFileSync(resolve(here, "../ui/console/settings/SettingsPrimitives.tsx"), "utf8");

test("Agent settings status labels use Enabled and Disabled instead of Ready", () => {
  assert.equal(terminalReadinessLabel("ready"), "Enabled");
  assert.equal(terminalReadinessLabel("not_installed"), "Not installed");

  assert.match(agentSettingsSource, /item\.enabled \? 'Enabled' : 'Disabled'/);
  assert.doesNotMatch(agentSettingsSource, /return 'Ready'/);
});

test("Agent settings tick marks are completely removed from status badges", () => {
  assert.doesNotMatch(agentSettingsSource, /CheckGlyph/);
  assert.doesNotMatch(agentSettingsSource, /icon=\{CheckGlyph\}/);
});

test("Settings status pill has Apple-quality styling supporting light and dark modes", () => {
  assert.match(settingsPrimitivesSource, /bg-success\/12 text-success border border-success\/20 dark:bg-success\/20 dark:border-success\/30/);
  assert.match(settingsPrimitivesSource, /rounded-pill/);
});

test("Prompt input box uses Settings as source of truth without PLAN_HARNESS_IDS filter", () => {
  assert.doesNotMatch(harnessComposerSource, /PLAN_HARNESS_IDS/);
  assert.doesNotMatch(harnessComposerSource, /planHarnessInventory/);
  assert.match(harnessComposerSource, /const selectableInventory = inventory;/);
});

test("Home prompt composer synchronizes homeAgent state bidirectionally", () => {
  assert.match(mainSource, /layout === 'home'\s*\?\s*homeAgent\.harnessId\s*:\s*null/);
  assert.match(mainSource, /layout === 'home'\s*\?\s*homeAgent\.modelId\s*:\s*null/);
});
