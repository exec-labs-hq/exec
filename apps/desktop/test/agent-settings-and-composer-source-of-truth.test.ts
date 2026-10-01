import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { readinessLabel as terminalReadinessLabel } from "../ui/features/agents/model/readiness.js";

const here = dirname(fileURLToPath(import.meta.url));
const agentSettingsPage = readFileSync(resolve(here, "../ui/features/settings/agents/AgentSettingsPage.tsx"), "utf8");
const agentSettingsController = readFileSync(resolve(here, "../ui/features/settings/agents/hooks/useManagedAgentSettings.ts"), "utf8");
const agentSettingsCatalog = readFileSync(resolve(here, "../ui/features/settings/agents/model/catalog.ts"), "utf8");
const agentSettingsDetail = readFileSync(resolve(here, "../ui/features/settings/agents/components/ManagedAgentSettingsDetail.tsx"), "utf8");
const terminalSettingsPage = readFileSync(resolve(here, "../ui/features/settings/agents/components/TerminalAgentSettings.tsx"), "utf8");
const terminalSettingsEditor = readFileSync(resolve(here, "../ui/features/settings/agents/components/CustomTerminalAgentEditor.tsx"), "utf8");
const terminalSettingsCurated = readFileSync(resolve(here, "../ui/features/settings/agents/components/CuratedTerminalAgentDetail.tsx"), "utf8");
const terminalSettingsModel = readFileSync(resolve(here, "../ui/features/settings/agents/model/terminal-agent.ts"), "utf8");
const agentSettingsSource = [agentSettingsPage, agentSettingsController, agentSettingsCatalog, agentSettingsDetail].join("\n");
const harnessComposerSource = readFileSync(resolve(here, "../ui/features/conversations/composer/components/HarnessComposer.tsx"), "utf8");
const composerTargetSource = readFileSync(resolve(here, "../ui/features/conversations/composer/hooks/useComposerTarget.ts"), "utf8");
const composerControllerSource = readFileSync(resolve(here, "../ui/features/conversations/composer/hooks/useHarnessComposerController.ts"), "utf8");
const taskComposerSource = readFileSync(resolve(here, "../ui/features/tasks/components/TaskComposer.tsx"), "utf8");
const homeEntryFlowSource = readFileSync(resolve(here, "../ui/features/home/hooks/useHomeEntryFlow.ts"), "utf8");
const settingsPrimitivesSource = readFileSync(resolve(here, "../ui/features/settings/primitives/components/SettingsStatus.tsx"), "utf8");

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

test("Agent Settings uses its final typed clients directly", () => {
  assert.match(agentSettingsController, /platform\/tauri\/harness\/catalog\.js/);
  assert.match(agentSettingsController, /platform\/tauri\/harness\/configuration\.js/);
  assert.match(agentSettingsDetail, /platform\/tauri\/window\.js/);
  assert.doesNotMatch(agentSettingsSource, /shared\/ipc/);
});

test("Agent Settings retains catalog refresh and configuration invalidation behavior", () => {
  assert.match(agentSettingsController, /items\.some\(\(item\) => item\.harnessId === current\)/);
  assert.match(agentSettingsController, /resetReadyHarnesses\(\)/);
  assert.match(agentSettingsController, /setHarnessEnabled\(selected\.harnessId, enabled\)/);
  assert.match(agentSettingsController, /setHarnessExecutablePath\(selected\.harnessId, targetId/);
  assert.match(agentSettingsController, /setHarnessApiKey\(selected\.harnessId, targetId/);
  assert.match(agentSettingsController, /startHarnessSignIn\(selected\.harnessId, targetId\)/);
});

test("Terminal Agent Settings uses final ports with its existing native behavior", () => {
  const terminalSettingsSource = [terminalSettingsPage, terminalSettingsEditor, terminalSettingsCurated, terminalSettingsModel].join("\n");
  assert.match(terminalSettingsPage, /useTerminalAgentCatalog/);
  assert.match(terminalSettingsEditor, /testTerminalAgentDraft/);
  assert.match(terminalSettingsEditor, /saveTerminalAgent/);
  assert.match(terminalSettingsCurated, /setTerminalAgentEnabled/);
  assert.match(terminalSettingsCurated, /setTerminalAgentExecutable/);
  assert.match(terminalSettingsModel, /TERMINAL_AGENT_ERROR_PREFIX/);
  assert.doesNotMatch(terminalSettingsSource, /console\/|shared\/ipc/);
});

test("Settings status pill has Apple-quality styling supporting light and dark modes", () => {
  assert.match(settingsPrimitivesSource, /bg-success\/12 text-success border border-success\/20 dark:bg-success\/20 dark:border-success\/30/);
  // Radii come from design tokens: the status chip uses rounded-sm, never a raw or pill radius.
  assert.match(settingsPrimitivesSource, /rounded-sm/);
  assert.doesNotMatch(settingsPrimitivesSource, /rounded-\[|rounded-pill|rounded-full/);
});

test("Prompt input box uses Settings as source of truth without PLAN_HARNESS_IDS filter", () => {
  assert.doesNotMatch(composerTargetSource, /PLAN_HARNESS_IDS/);
  assert.doesNotMatch(composerTargetSource, /planHarnessInventory/);
  assert.match(composerTargetSource, /useReadyHarnesses\(\)/);
  assert.match(harnessComposerSource, /useHarnessComposerController/);
  assert.match(composerControllerSource, /inventory: target\.inventory,/);
});

test("Home prompt composer synchronizes homeAgent state bidirectionally", () => {
  assert.match(homeEntryFlowSource, /agent: homeAgent,/);
  assert.match(taskComposerSource, /layout === 'home'\s*\?\s*homeEntry\?\.agent\.harnessId \?\? null\s*:\s*null/);
  assert.match(taskComposerSource, /layout === 'home'\s*\?\s*homeEntry\?\.agent\.modelId \?\? null\s*:\s*null/);
});
