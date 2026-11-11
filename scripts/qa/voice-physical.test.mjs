import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';

const here = fileURLToPath(new URL('.', import.meta.url));
let directory;
let helper;
before(() => {
  directory = mkdtempSync(join(tmpdir(), 'exec-voice-capture-test-'));
  helper = join(directory, 'capture');
  if (process.platform !== 'darwin') return;
  execFileSync('clang', ['-fobjc-arc', '-std=gnu11', '-O2', '-Wall', '-Wextra', '-Werror',
    '-mmacosx-version-min=14.2', join(here, 'voice_capture.m'),
    '-framework', 'CoreAudio', '-framework', 'Foundation',
    `-Wl,-sectcreate,__TEXT,__info_plist,${join(here, 'voice_capture.plist')}`, '-o', helper],
  { timeout: 30_000, stdio: 'pipe' });
});
after(() => { if (directory) rmSync(directory, { recursive: true, force: true }); });

test('native capture handles planar/interleaved input, bounds and format refusal without devices',
  { skip: process.platform !== 'darwin' }, () => {
    const report = JSON.parse(execFileSync(helper, ['--self-test'], { encoding: 'utf8', timeout: 5000 }));
    assert.equal(report.selfTest, 'passed');
    assert.equal(report.cases, 4);
  });

test('invalid capture arguments fail before creating audio resources',
  { skip: process.platform !== 'darwin' }, () => {
    for (const args of [[], ['1', '10', '/tmp/never.wav'], ['42', '46', '/tmp/never.wav'],
      ['42x', '10', '/tmp/never.wav'], ['42', '10', 'relative.wav']]) {
      assert.throws(() => execFileSync(helper, args, { stdio: 'pipe', timeout: 5000 }),
        error => error.status === 2);
    }
  });

test('physical QA diagnostics and content checks reject empty evidence and duplicated sentences', () => {
  execFileSync('python3', ['-W', 'error', '-m', 'unittest', 'discover', '-s', here,
    '-p', 'test_voice_audio_analysis.py'],
  { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, timeout: 30_000, stdio: 'pipe' });
  execFileSync('python3', ['-W', 'error', '-m', 'unittest', 'discover', '-s', here,
    '-p', 'test_voice_physical.py'],
  { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, timeout: 30_000, stdio: 'pipe' });
  execFileSync('python3', ['-W', 'error', '-m', 'unittest', 'discover', '-s', here,
    '-p', 'test_voice_room.py'],
  { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, timeout: 30_000, stdio: 'pipe' });
});
