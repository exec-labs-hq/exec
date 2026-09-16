import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const rootStateSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleRootState.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(new URL('../ui/features/voice/public.ts', import.meta.url), 'utf8');
const runtimeSource = readFileSync(
  new URL('../ui/features/voice/hooks/useVoiceRuntime.ts', import.meta.url),
  'utf8',
);

test('Voice runtime owns lifecycle state, typed events, and native actions', () => {
  assert.match(rootStateSource, /useVoiceRuntime/);
  assert.match(rootStateSource, /const voice = useVoiceRuntime\(/);
  assert.doesNotMatch(rootStateSource, /useCoreEvent\('(error|voice:muted|state:changed)'/);
  assert.doesNotMatch(rootStateSource, /getState\(\)|setSessState|setLiveSessionId|setErr\(/);
  assert.match(publicPortSource, /useVoiceRuntime.*hooks\/useVoiceRuntime/);
  assert.match(runtimeSource, /from '\.\.\/\.\.\/\.\.\/platform\/tauri\/state\.js';/);
  assert.match(runtimeSource, /useCoreEvent\('error', setError\)/);
  assert.match(runtimeSource, /useCoreEvent\('voice:muted', \(\{ muted: nextMuted \}\) => setMutedState\(nextMuted\)\)/);
  assert.match(runtimeSource, /useCoreEvent\('state:changed', \(payload\) => \{/);
  assert.match(runtimeSource, /current === 'idle' \? state\.state : current/);
  assert.match(runtimeSource, /if \(payload\.state === 'idle'\) setError\(null\)/);
  assert.match(runtimeSource, /sessionState === 'error' && unavailable[\s\S]*?retry\(\)[\s\S]*?sessionState === 'idle'[\s\S]*?wake\('hands_free'\)[\s\S]*?: cancel\(\)/);
  assert.match(runtimeSource, /const release = useCallback\(\(\) => releaseVoiceInput\(\), \[\]\)/);
  assert.doesNotMatch(runtimeSource, /shared\/ipc/);
});
