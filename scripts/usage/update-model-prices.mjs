#!/usr/bin/env node
// Regenerates the vendored model price snapshot used to estimate coding-agent cost.
//
//   node scripts/usage/update-model-prices.mjs [path-to-litellm-json]
//
// Source: LiteLLM `model_prices_and_context_window.json`. Only first-party chat
// models with both an input and an output price are kept, because a half-priced
// model would under-report cost silently. Prices are USD per token, stored as
// [input, output, cacheRead, cacheWrite]. A missing cache rate falls back to the
// input rate, matching how providers bill uncached input.

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const SOURCE_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const OUTPUT = fileURLToPath(new URL(
  '../../apps/desktop/src-tauri/crates/exec-domain/src/agent_sessions/usage/pricing/model_prices.json',
  import.meta.url,
));
const FIRST_PARTY_PROVIDERS = new Set([
  'anthropic', 'openai', 'gemini', 'xai', 'deepseek', 'mistral', 'moonshot', 'zai',
  'dashscope', 'minimax', 'github_copilot',
]);

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);
const normalize = (name) => name.trim().toLowerCase();
const bare = (key) => key.slice(key.lastIndexOf('/') + 1);

async function loadDocument() {
  const path = process.argv[2];
  if (path) return JSON.parse(await readFile(path, 'utf8'));
  const response = await fetch(SOURCE_URL);
  if (!response.ok) throw new Error(`LiteLLM price table request failed: ${response.status}`);
  return response.json();
}

const rates = new Map();
for (const [name, entry] of Object.entries(await loadDocument())) {
  if (typeof entry !== 'object' || entry === null) continue;
  if (!FIRST_PARTY_PROVIDERS.has(entry.litellm_provider)) continue;
  if (entry.mode !== 'chat' && entry.mode !== 'responses') continue;
  const input = finite(entry.input_cost_per_token);
  const output = finite(entry.output_cost_per_token);
  if (input === null || output === null) continue;
  rates.set(normalize(name), [
    input,
    output,
    finite(entry.cache_read_input_token_cost) ?? input,
    finite(entry.cache_creation_input_token_cost) ?? input,
  ]);
}

// A bare name ("gemini-2.5-pro" for "gemini/gemini-2.5-pro") is aliased only when
// no canonical entry exists and every qualified entry agrees on the price.
const aliases = new Map();
for (const [key, rate] of rates) {
  const alias = bare(key);
  if (alias === key || rates.has(alias)) continue;
  const held = aliases.get(alias);
  if (held === undefined) aliases.set(alias, rate);
  else if (held !== null && JSON.stringify(held) !== JSON.stringify(rate)) aliases.set(alias, null);
}
for (const [alias, rate] of aliases) if (rate !== null) rates.set(alias, rate);

const lines = [...rates]
  .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  .map(([key, rate]) => `  ${JSON.stringify(key)}: ${JSON.stringify(rate)}`);
const generatedOn = new Date().toISOString().slice(0, 10);
await writeFile(OUTPUT, `{\n "source": ${JSON.stringify(SOURCE_URL)},\n "generatedOn": "${generatedOn}",\n "models": {\n${lines.join(',\n')}\n }\n}\n`);
console.log(`Wrote ${rates.size} model prices to ${OUTPUT}`);
