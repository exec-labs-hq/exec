/** Official, local browser-icon assets for every selectable harness. */
import { Icon } from '@astryxdesign/core/Icon';
import { HarnessGlyph } from '../../components/icons/index.js';
// The development server intentionally serves these assets as immutable. Bump
// this revision whenever an existing vendor asset is replaced so an open
// desktop window does not continue rendering its previously cached icon.
const ASSET_REVISION = '20261115-1';

type HarnessIconAsset = string | { light: string; dark: string };

const ICONS: Record<string, HarnessIconAsset> = {
  codex: { light: 'codex.png', dark: 'codex-dark.png' },
  claude_code: 'claude-code.ico',
  pi: 'pi.svg',
  opencode: 'opencode.ico',
  copilot: { light: 'copilot.png', dark: 'copilot-dark.png' },
  kimi_code: 'kimi-code.ico',
  grok_build: { light: 'grok-build.svg', dark: 'grok-build-dark.svg' },
  antigravity: 'antigravity-cli.png',
  antigravity_cli: 'antigravity-cli.png',
  hermes: 'hermes.ico',
  muse_code: 'muse-code.png',
  qwen_code: 'qwen-code.png',
  prime_agent: 'prime-agent.ico',
  mistral_vibe: 'mistral-vibe.png',
  cursor: 'cursor.ico',
  cloud_code: 'cloud-code.ico',
  omp: 'omp.svg',
  droid: 'droid.svg', // https://factory.com/favicon.svg
};

export interface HarnessIconProps {
  harnessId: string | null;
  label: string;
  size?: 'sm' | 'md' | 'lg';
}

/**
 * Resolve the durable worker identifier to the vendor key used by the icon
 * catalog. Worker IDs remain untouched everywhere else - this is strictly a
 * presentation concern, which keeps terminal routing and asset selection
 * independent.
 */
export function harnessIconKey(harnessId: string | null): string {
  if (!harnessId) return '';
  const curatedPrefix = 'terminal:curated:';
  return harnessId.startsWith(curatedPrefix)
    ? harnessId.slice(curatedPrefix.length)
    : harnessId;
}

export function HarnessIcon({ harnessId, label, size = 'sm' }: HarnessIconProps): React.JSX.Element {
  const asset = ICONS[harnessIconKey(harnessId)];
  const dimension = size === 'lg' ? 'size-6' : size === 'md' ? 'size-4' : 'size-3.5';

  if (!asset) {
    return (
      <span
        aria-label={label || undefined}
        aria-hidden={label ? undefined : true}
        className={`${dimension} flex shrink-0 items-center justify-center text-icon-muted`}
      >
        <Icon icon={HarnessGlyph} size={size === 'lg' ? 'md' : 'sm'} color="inherit" />
      </span>
    );
  }

  const image = (file: string, className: string): React.JSX.Element => (
    <img
      alt={label}
      aria-hidden={label ? undefined : true}
      className={`${dimension} shrink-0 object-contain ${className}`}
      src={`/harness-assets/${file}?v=${ASSET_REVISION}`}
    />
  );

  if (typeof asset !== 'string') {
    return (
      <>
        {image(asset.light, 'dark:hidden')}
        {image(asset.dark, 'hidden dark:block')}
      </>
    );
  }

  return image(asset, '');
}
