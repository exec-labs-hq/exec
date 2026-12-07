import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { verifyMachODeploymentTarget } from '../build/oss-postgres-compat.mjs';
import { run } from './smoke-oss-process.mjs';

const speechFixture = fileURLToPath(new URL(
  '../../packages/engine/execd/tests/fixtures/speech_burst.wav', import.meta.url,
));

export async function verifyIntelAudio({ app, root, model, minimumSystemVersion }, runCommand = run) {
  const { stdout: translated } = await runCommand('/usr/sbin/sysctl', ['-in', 'sysctl.proc_translated']);
  assert.ok(['', '0'].includes(translated.trim()), 'Intel audio smoke requires a native Intel runner.');

  const engine = 'Contents/Resources/exec-harness/engine/target/release/exec-audiod';
  for (const relative of ['Contents/MacOS/app-native', 'Contents/MacOS/Exec', engine]) {
    const binary = path.join(app, relative);
    const { stdout: arch } = await runCommand('/usr/bin/lipo', ['-archs', binary]);
    assert.equal(arch.trim(), 'x86_64', `${relative}: expected x86_64`);
    const { stdout: loadCommands } = await runCommand('/usr/bin/otool', ['-l', binary]);
    verifyMachODeploymentTarget(loadCommands, minimumSystemVersion, relative);
  }

  const executable = path.join(app, engine);
  const { stdout: linkedLibraries } = await runCommand('/usr/bin/otool', ['-L', executable]);
  const dependencies = linkedLibraries.trimEnd().split('\n').slice(1).map((line) => line.trim());
  assert.ok(!dependencies.some((line) => line.includes('/libonnxruntime')),
    'Packaged audio engine must link ONNX Runtime statically.');
  assert.ok(dependencies.length > 0 && dependencies.every((line) => /^\/(?:usr\/lib|System\/Library)\//.test(line)),
    'Packaged audio engine links to a non-system library.');

  const { stdout } = await runCommand('/usr/bin/env', [
    `HOME=${path.join(root, 'home')}`,
    `TMPDIR=${path.join(root, 'tmp')}`,
    'DO_NOT_TRACK=1',
    `EXEC_SILERO_MODEL=${model}`,
    executable, '--replay', speechFixture,
  ]);
  const messages = stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.ok(!messages.some(({ t }) => t === 'error'), 'Packaged audio replay reported an engine error.');
  const events = messages.filter(({ t }) => t === 'event').map(({ kind }) => kind);
  assert.deepEqual(events, ['speech_start', 'speech_end', 'turn_end'],
    'Packaged audio replay did not produce the expected Silero events.');
}
