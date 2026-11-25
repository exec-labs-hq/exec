/**
 * Design-system and copy guard for the call surfaces: the pill, the destination picker and what the voice says.
 *
 * The repo rules are: tokens only (no raw colors, shadows, radii, durations or font sizes),
 * no em dash, and none of the forbidden jargon in anything a person reads. Nothing else enforces
 * them for UI source, so a regression here would only be caught by an eye. Add a file to SURFACES
 * when it becomes part of the call UI.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const VOICE = join(dirname(fileURLToPath(import.meta.url)), '..');
const SURFACES = [
  'components/VoiceCallPill.tsx',
  'components/VoiceLauncherPill.tsx',
  'components/VoiceLauncherFace.tsx',
  'components/VoicePillOpenButton.tsx',
  'components/VoiceDestinationMenu.tsx',
  'components/VoiceMenuSlot.tsx',
  'components/VoiceModelTrigger.tsx',
  'components/VoicePickerPanels.tsx',
  'components/VoiceAgentIcons.tsx',
  'components/VoiceCallPillContainer.tsx',
  'components/VoiceHuddleDock.tsx',
  'components/VoiceWaveform.tsx',
  'components/VoiceStatusMark.tsx',
  'components/VoiceBars.tsx',
  'model',
  'runtime/useVoiceEngineChange.ts',
  'runtime/voice-admission.ts',
  'runtime/useVoiceAdmission.ts',
  'runtime/useVoiceDestination.ts',
  'runtime/useCompanionPill.ts',
  'runtime/useVoiceDockMode.ts',
  'runtime/useCompanionMenu.ts',
  'runtime/useCompanionCorner.ts',
  'runtime/useCompanionDrag.ts',
  'runtime/useHarnessModels.ts',
  'runtime/useLingering.ts',
  'runtime/usePillModels.ts',
  '../../companion',
];

function sourcesUnder(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path).flatMap((name) => {
    if (name === '__tests__') return [];
    return sourcesUnder(join(path, name));
  });
}

/** Source with comments removed, so the rules apply to code and copy, not to prose about them. */
function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const files = SURFACES.flatMap((surface) => sourcesUnder(join(VOICE, surface)))
  .filter((file) => /\.(ts|tsx)$/.test(file))
  .map((file) => ({ name: relative(VOICE, file), code: withoutComments(readFileSync(file, 'utf8')) }));

const RAW_VALUES: [string, RegExp][] = [
  ['raw hex color', /#[0-9a-fA-F]{3,8}\b(?![\w-])/],
  ['raw rgb/hsl color', /\b(?:rgba?|hsla?|oklch)\(/],
  ['arbitrary size, radius, shadow, duration or type', /\b(?:[whpm]|size|min-[wh]|max-[wh]|top|right|bottom|left|inset|gap|rounded|shadow|duration|text|font|leading|tracking)-\[/],
];
const FORBIDDEN_COPY = /\b(?:sidecar|local service|handshake|transport|rejected|bridge|IPC)\b/i;

describe('call surfaces', () => {
  it('covers real files', () => {
    expect(files.length).toBeGreaterThanOrEqual(25);
  });

  for (const [rule, pattern] of RAW_VALUES) {
    it(`use tokens only: no ${rule}`, () => {
      expect(files.filter((f) => pattern.test(f.code)).map((f) => f.name)).toEqual([]);
    });
  }

  it('contain no em dash', () => {
    expect(files.filter((f) => f.code.includes('\u2014')).map((f) => f.name)).toEqual([]);
  });

  it('use no forbidden jargon in anything a person can read', () => {
    expect(files.filter((f) => FORBIDDEN_COPY.test(f.code)).map((f) => f.name)).toEqual([]);
  });
});
