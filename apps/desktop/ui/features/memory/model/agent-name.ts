/** Display-only names for known coding agents; durable IDs are never rewritten. */
const AGENT_NAMES: Record<string, string> = {
  antigravity: 'Antigravity',
  antigravity_cli: 'Antigravity',
  claude_code: 'Claude Code',
  cloud_code: 'Cloud Code',
  codex: 'Codex',
  copilot: 'GitHub Copilot',
  cursor: 'Cursor',
  droid: 'Droid',
  grok_build: 'Grok Build',
  hermes: 'Hermes',
  kimi_code: 'Kimi Code',
  mistral_vibe: 'Mistral Vibe',
  muse_code: 'Muse Code',
  opencode: 'OpenCode',
  omp: 'OMP',
  pi: 'Pi',
  prime_agent: 'Prime Agent',
  qwen_code: 'Qwen Code',
};

export function formatMemoryAgentName(harnessId: string | null | undefined): string {
  const id = harnessId?.trim().replace(/^terminal:curated:/i, '') ?? '';
  if (!id) return 'an agent';
  return AGENT_NAMES[id.toLowerCase()]
    ?? id.replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}
