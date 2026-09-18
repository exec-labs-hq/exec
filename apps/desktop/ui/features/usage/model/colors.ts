export interface HarnessColorTokens {
  bg: string;
  text: string;
  border: string;
  dot: string;
  badge: string;
}

export function harnessColorTokens(harnessId: string): HarnessColorTokens {
  switch (harnessId.toLowerCase()) {
    case 'claude_code':
    case 'claude':
      return {
        bg: 'bg-chart-claude',
        text: 'text-chart-claude',
        border: 'border-chart-claude',
        dot: 'bg-chart-claude',
        badge: 'bg-chart-claude/10 text-chart-claude border-chart-claude/20',
      };
    case 'codex':
      return {
        bg: 'bg-chart-codex',
        text: 'text-chart-codex',
        border: 'border-chart-codex',
        dot: 'bg-chart-codex',
        badge: 'bg-chart-codex/10 text-chart-codex border-chart-codex/20',
      };
    case 'pi':
      return {
        bg: 'bg-chart-pi',
        text: 'text-chart-pi',
        border: 'border-chart-pi',
        dot: 'bg-chart-pi',
        badge: 'bg-chart-pi/10 text-chart-pi border-chart-pi/20',
      };
    case 'opencode':
      return {
        bg: 'bg-chart-opencode',
        text: 'text-chart-opencode',
        border: 'border-chart-opencode',
        dot: 'bg-chart-opencode',
        badge: 'bg-chart-opencode/10 text-chart-opencode border-chart-opencode/20',
      };
    case 'acp':
      return {
        bg: 'bg-chart-acp',
        text: 'text-chart-acp',
        border: 'border-chart-acp',
        dot: 'bg-chart-acp',
        badge: 'bg-chart-acp/10 text-chart-acp border-chart-acp/20',
      };
    default:
      return {
        bg: 'bg-chart-fallback',
        text: 'text-chart-fallback',
        border: 'border-chart-fallback',
        dot: 'bg-chart-fallback',
        badge: 'bg-chart-fallback/10 text-chart-fallback border-chart-fallback/20',
      };
  }
}
