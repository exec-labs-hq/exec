import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (pathname: string): string => readFileSync(new URL(pathname, import.meta.url), 'utf8');

const recovery = read('../ui/app/console/shell/ExecRecovery.tsx');
const rootState = read('../ui/app/console/composition/runtime/useConsoleRootState.ts');
const overlayRegion = read('../ui/app/console/composition/ConsoleOverlayRegion.tsx');
const mainRegion = read('../ui/app/console/composition/ConsoleMainRegion.tsx');
const events = read('../ui/platform/tauri/event-contract.ts');
const coreOverlay = read('../ui/app/console/shell/CoreRecoveryOverlay.tsx');
const systemStatusBanners = read('../ui/app/console/shell/SystemStatusBanners.tsx');
const voiceErrorGate = read('../ui/features/voice/components/VoiceErrorGate.tsx');

test('a protocol mismatch offers only the approved full-app restart recovery', () => {
  assert.match(events, /'incompatible'/);
  assert.match(recovery, /state: 'recovering' \| 'unavailable' \| 'incompatible'/);
  assert.match(recovery, /'Update Exec to continue'/);
  assert.match(recovery, /label="Restart Exec"/);
  assert.match(
    recovery,
    /incompatible \? <Button label="Restart Exec" variant="primary" clickAction=\{onRestart\} \/> : !recovering &&/,
  );
  assert.match(rootState, /const coreIncompatible = health\.core\?\.state === 'incompatible'/);
  assert.match(overlayRegion, /onRestart=\{restartExec\}/);
});

test('core recovery and Voice recovery remain independently stacked gates', () => {
  assert.match(overlayRegion, /import \{ CoreRecoveryOverlay \} from '\.\.\/shell\/CoreRecoveryOverlay\.js';/);
  assert.match(overlayRegion, /<CoreRecoveryOverlay[\s\S]*?onQuit=\{shell\.confirmQuit\}/);
  assert.match(coreOverlay, /className="absolute inset-0 z-40/);
  assert.match(overlayRegion, /<VoiceErrorGate[\s\S]*?sessionState=\{voice\.status\.sessionState\}[\s\S]*?error=\{voice\.status\.error\}/);
  assert.match(voiceErrorGate, /sessionState !== 'error' \|\| !error/);
  assert.match(voiceErrorGate, /bottom-\[104px\] z-30/);
  assert.match(voiceErrorGate, /voiceUnavailable && \([\s\S]*?Try again/);
  assert.match(voiceErrorGate, /error\.fix_deeplink/);
});

test('storage blocks new tasks while audio recovery leaves text work usable', () => {
  assert.match(mainRegion, /import \{ SystemStatusBanners \} from '\.\.\/shell\/SystemStatusBanners\.js';/);
  assert.match(mainRegion, /<SystemStatusBanners[\s\S]*?storageHealth=\{ports\.root\.storageHealth\}[\s\S]*?audioHealth=\{ports\.root\.health\.audio\}[\s\S]*?coreHealth=\{ports\.root\.health\.core\}[\s\S]*?onRetryAudio=\{ports\.root\.restartedCore\}/);
  assert.match(systemStatusBanners, /storageHealth !== 'healthy'/);
  assert.match(systemStatusBanners, /storageHealth === 'stalled'[\s\S]*?New tasks will be available after local saving resumes\./);
  assert.match(systemStatusBanners, /audioHealth\?\.state === 'unavailable' && coreHealth\?\.state === 'healthy'/);
  assert.match(systemStatusBanners, /You can continue using text while voice is unavailable\./);
  assert.match(systemStatusBanners, /label="Try again"[\s\S]*?clickAction=\{onRetryAudio\}/);
  assert.doesNotMatch(systemStatusBanners, /VoiceErrorGate/);
});
