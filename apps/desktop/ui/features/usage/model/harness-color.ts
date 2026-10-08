/**
 * One literal class per harness so Tailwind can see them. An unknown harness
 * gets the neutral color and still renders.
 */
const HARNESS_COLORS: Readonly<Record<string, { bg: string; fill: string }>> = {
  claude_code: { bg: 'bg-chart-claude', fill: 'fill-chart-claude' },
  codex: { bg: 'bg-chart-codex', fill: 'fill-chart-codex' },
  pi: { bg: 'bg-chart-pi', fill: 'fill-chart-pi' },
  opencode: { bg: 'bg-chart-opencode', fill: 'fill-chart-opencode' },
  acp: { bg: 'bg-chart-acp', fill: 'fill-chart-acp' },
  antigravity: { bg: 'bg-chart-antigravity', fill: 'fill-chart-antigravity' },
  copilot: { bg: 'bg-chart-copilot', fill: 'fill-chart-copilot' },
  hermes: { bg: 'bg-chart-hermes', fill: 'fill-chart-hermes' },
  command_code: { bg: 'bg-chart-commandcode', fill: 'fill-chart-commandcode' },
};

const FALLBACK = { bg: 'bg-chart-fallback', fill: 'fill-chart-fallback' };

export function harnessColor(harnessId: string): { bg: string; fill: string } {
  return HARNESS_COLORS[harnessId] ?? FALLBACK;
}
