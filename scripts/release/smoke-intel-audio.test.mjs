import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const smoke = fileURLToPath(new URL('./smoke-oss-dmg.mjs', import.meta.url));
const root = '/tmp/exec-release-test';
const app = path.join(root, 'Applications/Exec.app');
const model = path.join(root, 'silero_vad.onnx');
const events = ['speech_start', 'speech_end', 'turn_end'];

test('the installed DMG smoke requires an absolute Intel Silero model path', () => {
  const { status, stderr } = spawnSync(process.execPath, [
    smoke, 'Exec.dmg', '--intel-silero', 'silero_vad.onnx',
  ], { encoding: 'utf8', timeout: 5_000 });
  assert.equal(status, 1);
  assert.match(stderr, /an absolute Silero model path/);
});

function fakeRun({ translated = '', arch = 'x86_64', minOS = '12.3', dylib, detected = events, engineError = false } = {}) {
  const calls = [];
  const run = async (binary, args) => {
    calls.push([binary, args]);
    if (binary.endsWith('/sysctl')) return { stdout: translated };
    if (binary.endsWith('/lipo')) return { stdout: arch };
    if (binary.endsWith('/otool') && args[0] === '-l') {
      return { stdout: `Load command 1\n    cmd LC_BUILD_VERSION\n  minos ${minOS}\n` };
    }
    if (binary.endsWith('/otool') && args[0] === '-L') {
      return { stdout: `${args[1]}:\n    ${dylib ?? '/usr/lib/libc++.1.dylib'} (compatibility version 1.0.0)\n` };
    }
    assert.equal(binary, '/usr/bin/env');
    const messages = detected.map((kind) => ({ t: 'event', kind }));
    if (engineError) messages.push({ t: 'error' });
    return { stdout: messages.map((message) => JSON.stringify(message)).join('\n') };
  };
  return { calls, run };
}

test('Intel smoke replays speech through the installed audio engine with an isolated home', async () => {
  const { verifyIntelAudio } = await import('./smoke-intel-audio.mjs');
  const { calls, run } = fakeRun();
  await verifyIntelAudio({ app, root, model, minimumSystemVersion: '12.3' }, run);
  assert.deepEqual(calls.filter(([exe]) => exe.endsWith('/lipo')).map(([, args]) => args[1]), [
    path.join(app, 'Contents/MacOS/app-native'),
    path.join(app, 'Contents/MacOS/Exec'),
    path.join(app, 'Contents/Resources/exec-harness/engine/target/release/exec-audiod'),
  ]);
  const [, [home, tmp, telemetry, modelAssignment, engine, mode, fixture]] = calls.at(-1);
  assert.equal(home, `HOME=${root}/home`);
  assert.equal(tmp, `TMPDIR=${root}/tmp`);
  assert.equal(telemetry, 'DO_NOT_TRACK=1');
  assert.equal(modelAssignment, `EXEC_SILERO_MODEL=${model}`);
  assert.ok(engine.startsWith(app));
  assert.equal(mode, '--replay');
  assert.ok(fixture.endsWith('/speech_burst.wav'));
});

test('Intel smoke fails for Rosetta, the wrong architecture, a higher OS floor, external dylibs, or absent inference', async () => {
  const { verifyIntelAudio } = await import('./smoke-intel-audio.mjs');
  const input = { app, root, model, minimumSystemVersion: '12.3' };
  const cases = [
    [{ translated: '1' }, /native Intel/],
    [{ arch: 'arm64' }, /expected x86_64/],
    [{ minOS: '13.4' }, /requires macOS 13.4/],
    [{ dylib: '@rpath/libonnxruntime.dylib' }, /link ONNX Runtime statically/],
    [{ dylib: '/usr/lib/libonnxruntime.dylib' }, /link ONNX Runtime statically/],
    [{ dylib: '/usr/local/lib/libother.dylib' }, /non-system library/],
    [{ detected: [] }, /did not produce the expected Silero events/],
    [{ engineError: true }, /reported an engine error/],
  ];
  for (const [overrides, error] of cases) {
    await assert.rejects(verifyIntelAudio(input, fakeRun(overrides).run), error);
  }
});
