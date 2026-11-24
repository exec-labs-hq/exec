/** Display-only labels for known coding harness identifiers. */
export const HARNESS_DISPLAY_NAMES: Record<string, string> = {
  codex: "Codex",
  claude_code: "Claude Code",
  pi: "Pi",
  opencode: "OpenCode",
  copilot: "GitHub Copilot",
  kimi_code: "Kimi Code",
  grok_build: "Grok Build",
  antigravity: "Antigravity",
  antigravity_cli: "Antigravity",
  hermes: "Hermes",
  muse_code: "Muse Code",
  qwen_code: "Qwen Code",
  prime_agent: "Prime Agent",
  mistral_vibe: "Mistral Vibe",
  cursor: "Cursor",
  cloud_code: "Cloud Code",
  omp: "OMP",
  droid: "Droid",
};

export function formatHarnessName(harnessId: string): string {
  const normalized = (harnessId || "").trim().toLowerCase().replace(/^terminal:(?:curated|managed):/, "");
  if (HARNESS_DISPLAY_NAMES[normalized]) return HARNESS_DISPLAY_NAMES[normalized];
  return harnessId
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}
