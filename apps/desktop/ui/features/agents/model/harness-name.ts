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

const HARNESS_DISPLAY_NAMES_NORMALIZED: ReadonlyMap<string, string> = new Map(
  Object.entries(HARNESS_DISPLAY_NAMES)
    .reverse()
    .map(([id, name]) => [name.toLowerCase(), id]),
);

/** Reverse of `formatHarnessName`, for rows that only carry a display name. Unknown names resolve to null. */
export function harnessIdForDisplayName(displayName: string | null): string | null {
  if (!displayName) return null;
  const wanted = displayName.trim().toLowerCase().replace(/^terminal:(?:curated|managed):/, "");
  if (!wanted) return null;
  if (Object.hasOwn(HARNESS_DISPLAY_NAMES, wanted)) return wanted;
  const byDisplayName = HARNESS_DISPLAY_NAMES_NORMALIZED.get(wanted);
  if (byDisplayName) return byDisplayName;
  const keyCandidate = wanted.replace(/[\s-]+/g, "_");
  if (Object.hasOwn(HARNESS_DISPLAY_NAMES, keyCandidate)) return keyCandidate;
  return null;
}
