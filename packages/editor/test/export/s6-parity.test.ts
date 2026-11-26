import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildAudioMixPlan,
  buildTimelinePlan,
  evaluateEnvelopeAtMs,
  getPreviewParityPoints,
  planExport,
} from '../../src/index.js';

const REPO_ROOT = fileURLToPath(new URL('../../../..', import.meta.url));
const EXEC_MEDIA_BIN = join(
  REPO_ROOT,
  'apps/desktop/src-tauri/resources/exec-media.app/Contents/MacOS/exec-media',
);
const HASH_MUSIC = '1111111111111111111111111111111111111111';
const HASH_VOICE = '2222222222222222222222222222222222222222';

function writeStereoSineWav(filePath: string, durationSec: number, freqHz: number, amp: number): void {
  const sampleRate = 48_000;
  const channels = 2;
  const numFrames = Math.round(durationSec * sampleRate);
  const dataBytes = numFrames * channels * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < numFrames; i++) {
    const sample = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amp;
    const pcm = Math.max(-32767, Math.min(32767, Math.round(sample * 32767)));
    buf.writeInt16LE(pcm, 44 + i * 4);
    buf.writeInt16LE(pcm, 44 + i * 4 + 2);
  }
  writeFileSync(filePath, buf);
}

function parseMono16BitWavSamples(wavPath: string): { sampleRate: number; samples: Float64Array } {
  const buf = readFileSync(wavPath);
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buf.toString('ascii', 8, 12), 'WAVE');
  let offset = 12;
  let sampleRate = 16_000;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      sampleRate = buf.readUInt32LE(body + 4);
    } else if (id === 'data') {
      const count = Math.floor(Math.min(size, buf.length - body) / 2);
      const samples = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        samples[i] = buf.readInt16LE(body + i * 2) / 32768;
      }
      return { sampleRate, samples };
    }
    offset = body + size + (size % 2);
  }
  throw new Error('WAV missing data chunk');
}

function runExecMedia(mode: string, jobDir: string, tag: string, payload: Record<string, unknown>): Record<string, unknown> {
  const reqPath = join(jobDir, `req-${tag}.json`);
  const resPath = join(jobDir, `res-${tag}.json`);
  writeFileSync(reqPath, JSON.stringify(payload), { mode: 0o600 });
  execFileSync(EXEC_MEDIA_BIN, [mode, '--request', reqPath, '--result', resPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
  });
  return JSON.parse(readFileSync(resPath, 'utf8')) as Record<string, unknown>;
}

test('SL11 AudioMixPlan envelope points match Swift setVolumeRamp bounce within <= 1.0 dB across 10 sample points (S6)', (t) => {
  if (process.platform !== 'darwin' || !existsSync(EXEC_MEDIA_BIN)) {
    t.skip('macOS staged exec-media binary required');
    return;
  }

  const rawRoot = mkdtempSync(join(tmpdir(), 'exec-s6-parity-'));
  const root = realpathSync(rawRoot);
  try {
    const mediaDir = join(root, 'media');
    const jobDir = join(root, 'job');
    const outDir = join(root, 'out');
    execFileSync('/bin/mkdir', ['-p', mediaDir, jobDir, outDir]);

    const amp = 0.5;
    const musicPath = join(mediaDir, `${HASH_MUSIC}.wav`);
    const voicePath = join(mediaDir, `${HASH_VOICE}.wav`);
    writeStereoSineWav(musicPath, 6.5, 440, amp);
    writeStereoSineWav(voicePath, 2.5, 880, amp);

    const refWav = join(outDir, 's6-ref-16k.wav');
    const refExtract = runExecMedia('audio-extract', jobDir, 'ref-extract', {
      v: 1,
      mode: 'audio-extract',
      roots: [mediaDir],
      jobDir,
      outDir,
      path: musicPath,
      out: refWav,
    });
    assert.equal(refExtract.ok, true);
    const refDecoded = parseMono16BitWavSamples(refWav);
    let refSq = 0;
    const refStart = refDecoded.sampleRate;
    const refEnd = refDecoded.sampleRate * 3;
    for (let i = refStart; i < refEnd; i++) {
      const s = refDecoded.samples[i]!;
      refSq += s * s;
    }
    const unitSineRms = Math.sqrt(refSq / (refEnd - refStart));

    const plan = buildTimelinePlan(
      {
        settings: { width: 1280, height: 720, fps: 30 },
        tracks: [
          { id: 't_mus', kind: 'music', name: 'Music', order: 0, muted: false, locked: false, gainDb: 0, duck: true, duckDb: -12 },
          { id: 't_vo', kind: 'voice', name: 'Voice', order: 1, muted: false, locked: false, gainDb: 0, duck: true },
        ],
        clips: [
          {
            id: 'c_mus',
            type: 'media',
            mediaKind: 'audio',
            track: 't_mus',
            start: 0,
            dur: 180,
            inMs: 0,
            speed: 1,
            gain: 1,
            fadeInF: 9,
            fadeOutF: 9,
            fit: 'cover',
            muteSource: false,
            src: { hash: HASH_MUSIC, ext: 'wav', durationMs: 6500, hasAudio: true },
          },
          {
            id: 'c_vo',
            type: 'media',
            mediaKind: 'audio',
            track: 't_vo',
            start: 60,
            dur: 60,
            inMs: 0,
            speed: 1,
            gain: 1,
            fadeInF: 0,
            fadeOutF: 0,
            fit: 'cover',
            muteSource: false,
            src: { hash: HASH_VOICE, ext: 'wav', durationMs: 2500, hasAudio: true },
          },
        ],
      },
      {
        media: {
          [HASH_MUSIC]: { ext: 'wav', durationMs: 6500, hasAudio: true, proxyReady: false },
          [HASH_VOICE]: { ext: 'wav', durationMs: 2500, hasAudio: true, proxyReady: false },
        },
      },
    );

    const mix = buildAudioMixPlan(plan);
    const exported = planExport(plan, {
      roots: [mediaDir],
      jobDir,
      outDir,
      name: 's6',
      audioMix: mix.audio,
      resolvePath: (src) => join(mediaDir, `${src.hash}.${src.ext}`),
    });

    const musicItem = exported.spec.audio.find((item) => item.id === 'c_mus');
    assert.ok(musicItem, 'expected music audio item in ExportSpec');
    const paritySamples = getPreviewParityPoints(mix.audio, 12)['c_mus']!.slice(1, 11);
    assert.equal(paritySamples.length, 10);

    const bouncedPath = join(outDir, 's6-music.m4a');
    const bounceRes = runExecMedia('bounce', jobDir, 'bounce', {
      v: 1,
      mode: 'bounce',
      roots: [mediaDir],
      jobDir,
      outDir,
      out: bouncedPath,
      fps: 30,
      durationF: 180,
      audioKbps: 192,
      audio: [musicItem],
    });
    assert.equal(bounceRes.ok, true);

    const extractedWav = join(outDir, 's6-music-16k.wav');
    const extractRes = runExecMedia('audio-extract', jobDir, 'extract', {
      v: 1,
      mode: 'audio-extract',
      roots: [outDir],
      jobDir,
      outDir,
      path: bouncedPath,
      out: extractedWav,
    });
    assert.equal(extractRes.ok, true);

    const { sampleRate, samples } = parseMono16BitWavSamples(extractedWav);
    const halfWinMs = 40;
    let maxErrDb = 0;

    for (const pt of paritySamples) {
      const i0 = Math.max(0, Math.round(((pt.tMs - halfWinMs) / 1000) * sampleRate));
      const i1 = Math.min(samples.length, Math.round(((pt.tMs + halfWinMs) / 1000) * sampleRate));
      let sumSq = 0;
      for (let i = i0; i < i1; i++) {
        const s = samples[i]!;
        sumSq += s * s;
      }
      const actualRms = Math.sqrt(sumSq / Math.max(1, i1 - i0));
      let expGainSq = 0;
      for (let k = 0; k < 32; k++) {
        const tMs = pt.tMs - halfWinMs + ((2 * halfWinMs) * (k + 0.5)) / 32;
        const g = evaluateEnvelopeAtMs(musicItem.points, tMs);
        expGainSq += g * g;
      }
      const expectedRms = Math.sqrt(expGainSq / 32) * unitSineRms;
      const errDb = Math.abs(20 * Math.log10(actualRms / expectedRms));
      assert.ok(
        errDb <= 1.0,
        `S6 parity at ${pt.tMs}ms (v=${pt.v}): err=${errDb.toFixed(3)} dB > 1.0 dB`,
      );
      if (errDb > maxErrDb) maxErrDb = errDb;
    }

    assert.ok(maxErrDb <= 1.0);
  } finally {
    rmSync(rawRoot, { recursive: true, force: true });
  }
});
