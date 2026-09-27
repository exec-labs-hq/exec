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
    case 'antigravity':
    case 'antigravity_cli':
      return {
        bg: 'bg-chart-antigravity',
        text: 'text-chart-antigravity',
        border: 'border-chart-antigravity',
        dot: 'bg-chart-antigravity',
        badge: 'bg-chart-antigravity/10 text-chart-antigravity border-chart-antigravity/20',
      };
    case 'copilot':
      return {
        bg: 'bg-chart-copilot',
        text: 'text-chart-copilot',
        border: 'border-chart-copilot',
        dot: 'bg-chart-copilot',
        badge: 'bg-chart-copilot/10 text-chart-copilot border-chart-copilot/20',
      };
    case 'hermes':
      return {
        bg: 'bg-chart-hermes',
        text: 'text-chart-hermes',
        border: 'border-chart-hermes',
        dot: 'bg-chart-hermes',
        badge: 'bg-chart-hermes/10 text-chart-hermes border-chart-hermes/20',
      };
    case 'command_code':
    case 'command-code':
      return {
        bg: 'bg-chart-commandcode',
        text: 'text-chart-commandcode',
        border: 'border-chart-commandcode',
        dot: 'bg-chart-commandcode',
        badge: 'bg-chart-commandcode/10 text-chart-commandcode border-chart-commandcode/20',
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
