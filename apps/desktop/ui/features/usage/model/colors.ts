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
      return colorTokens('chart-claude');
    case 'codex':
      return colorTokens('chart-codex');
    case 'pi':
      return colorTokens('chart-pi');
    case 'opencode':
      return colorTokens('chart-opencode');
    case 'acp':
      return colorTokens('chart-acp');
    default:
      return colorTokens('chart-fallback');
  }
}

function colorTokens(chart: string): HarnessColorTokens {
  return {
    bg: `bg-${chart}`,
    text: `text-${chart}`,
    border: `border-${chart}`,
    dot: `bg-${chart}`,
    badge: `bg-${chart}/10 text-${chart} border-${chart}/20`,
  };
}
