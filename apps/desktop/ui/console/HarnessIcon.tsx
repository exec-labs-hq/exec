/** Official, local browser-icon assets for every selectable harness. */
import { Icon } from '@astryxdesign/core/Icon';
import { HarnessGlyph } from '../shared/icons.js';
// The development server intentionally serves these assets as immutable. Bump
// this revision whenever an existing vendor asset is replaced so an open
// desktop window does not continue rendering its previously cached icon.
const ASSET_REVISION = '20260802-2';

const ICONS: Record<string, string> = {
  codex: 'codex.png',
  claude_code: 'claude-code.ico',
  pi: 'pi.svg',
  opencode: 'opencode.ico',
  kimi_code: 'kimi-code.ico',
  grok_build: 'grok-build.svg',
  antigravity_cli: 'antigravity-cli.png',
  command_code: 'command-code.ico',
  hermes: 'hermes.ico',
  cursor: 'cursor.ico',
  cloud_code: 'cloud-code.ico',
};

export function HarnessIcon({ harnessId, label, size = 'sm' }: { harnessId: string; label: string; size?: 'sm' | 'md' }): React.JSX.Element {
  const asset = ICONS[harnessId];
  const dimension = size === 'md' ? 'size-4' : 'size-3.5';

  if (!asset) {
    return (
      <span
        aria-label={label || undefined}
        aria-hidden={label ? undefined : true}
        className={`${dimension} flex shrink-0 items-center justify-center text-muted-foreground`}
      >
        <Icon icon={HarnessGlyph} size={size === 'md' ? 'sm' : 'xsm'} color="inherit" />
      </span>
    );
  }

  return (
    <img
      alt={label}
      aria-hidden={label ? undefined : true}
      className={`${dimension} shrink-0 object-contain`}
      src={`/harness-assets/${asset}?v=${ASSET_REVISION}`}
    />
  );
}
