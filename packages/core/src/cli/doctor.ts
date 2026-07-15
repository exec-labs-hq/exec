/**
 * vox doctor — environment health check (PLAN.md Phase 7).
 *
 * Answers "why doesn't voice work?" in one command: verifies the API keys
 * the current config needs, the voxd engine binary (spawn + hello/ready
 * handshake, reported AEC backend, opened audio devices), the perception
 * model cache, and the Node version. Read-only — it changes nothing.
 * Data flow: `index.tsx doctor → runDoctor(cfg) → checks → print lines →
 * exit code (0 healthy / 1 problems)`.
 */

import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { VoxConfig } from '../config.js';
import { EngineClient, type EngineDevices } from '../audio/engineClient.js';
import { SILERO_FILENAME, SMART_TURN_FILENAME } from '../audio/models.js';

// --- result model -----------------------------------------------------------

/** One printed line: pass ✓, warn !, or fail ✗. Only fails make doctor exit 1. */
interface Line {
  level: 'pass' | 'warn' | 'fail';
  text: string;
}

const MARK: Record<Line['level'], string> = { pass: '✓', warn: '!', fail: '✗' };

/**
 * Run every health check and print a human-readable report through `print`
 * (one call per line). Returns true when nothing failed — warnings (like a
 * not-yet-downloaded model cache) don't count as failures because the app
 * heals them on its own.
 */
export async function runDoctor(cfg: VoxConfig, print: (line: string) => void): Promise<boolean> {
  print('vox doctor');
  const sections: Array<{ title: string; lines: Line[] }> = [
    { title: 'node', lines: checkNode() },
    { title: 'api keys', lines: checkKeys(cfg) },
    { title: 'audio engine (voxd)', lines: await checkEngine() },
    { title: 'perception models', lines: checkModels() },
  ];

  let healthy = true;
  for (const s of sections) {
    print('');
    print(`  ${s.title}`);
    for (const l of s.lines) {
      if (l.level === 'fail') healthy = false;
      print(`    ${MARK[l.level]} ${l.text}`);
    }
  }
  print('');
  print(healthy ? '✓ everything vox needs is in place' : '✗ problems found — see ✗ lines above');
  return healthy;
}

// --- node -------------------------------------------------------------------

/** Node >= 20 (package.json `engines`) — older majors lack stable fetch/test APIs we rely on. */
function checkNode(): Line[] {
  const version = process.versions.node;
  const major = Number(version.split('.')[0]);
  return major >= 20
    ? [{ level: 'pass', text: `node v${version} (>= 20 required)` }]
    : [{ level: 'fail', text: `node v${version} is too old — vox needs >= 20` }];
}

// --- api keys ----------------------------------------------------------------

/**
 * Report the four provider keys. Which ones are REQUIRED depends on the
 * active config (brain, narration provider, STT, TTS); a missing key that
 * nothing selected is informational, not a failure.
 */
function checkKeys(cfg: VoxConfig): Line[] {
  // key → the roles the current config assigns it (empty = unused).
  const roles: Record<string, string[]> = {
    ANTHROPIC_API_KEY: [],
    OPENAI_API_KEY: [],
    DEEPGRAM_API_KEY: [],
    CARTESIA_API_KEY: [],
    ELEVENLABS_API_KEY: [],
  };
  roles[cfg.brain === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'].push(
    `brain (${cfg.brain})`,
  );
  roles[cfg.narrationProvider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'].push(
    'narration',
  );
  roles[cfg.stt === 'deepgram' ? 'DEEPGRAM_API_KEY' : 'OPENAI_API_KEY'].push(`stt (${cfg.stt})`);
  roles[cfg.tts === 'cartesia' ? 'CARTESIA_API_KEY' : 'ELEVENLABS_API_KEY'].push(
    `tts (${cfg.tts})`,
  );

  const lines: Line[] = [];
  for (const [key, uses] of Object.entries(roles)) {
    const present = Boolean(process.env[key]);
    if (present) {
      lines.push({
        level: 'pass',
        text: `${key} present${uses.length ? ` — ${uses.join(', ')}` : ''}`,
      });
    } else if (uses.length > 0) {
      lines.push({
        level: 'fail',
        text: `${key} missing — needed for ${uses.join(', ')} (run \`vox setup\` or set it in .env)`,
      });
    } else {
      lines.push({ level: 'warn', text: `${key} not set (unused by current config)` });
    }
  }
  return lines;
}

// --- audio engine -------------------------------------------------------------

/**
 * Spawn the real engine and complete the protocol handshake. On success the
 * report includes the AEC backend the binary was built with and the devices
 * it opened. When real devices fail, a `--loopback` retry separates "binary
 * or protocol broken" from "microphone/speaker access problem".
 */
async function checkEngine(): Promise<Line[]> {
  const probe = new EngineClient({ handshakeTimeoutMs: 7000 });
  if (!probe.available) {
    return [
      {
        level: 'fail',
        text: 'voxd binary not found — build it: make engine from the repo root (or set VOX_ENGINE_PATH)',
      },
    ];
  }

  const real = await handshake([]);
  if (real.ok) {
    const lines: Line[] = [
      { level: 'pass', text: 'voxd found, hello/ready handshake ok' },
      {
        level: real.aec === 'none' ? 'warn' : 'pass',
        text:
          real.aec === 'none'
            ? 'echo cancellation: none (built without AEC — TTS will leak into the mic)'
            : `echo cancellation: ${real.aec}`,
      },
    ];
    lines.push(
      real.devices
        ? {
            level: 'pass',
            text: `devices: mic "${real.devices.input}" → speakers "${real.devices.output}"`,
          }
        : { level: 'warn', text: 'devices: engine ready but no device report arrived' },
    );
    return lines;
  }

  // Real devices failed — is the binary itself healthy?
  const fake = await handshake(['--loopback']);
  if (fake.ok) {
    return [
      { level: 'pass', text: `voxd binary + protocol ok (loopback handshake, aec: ${fake.aec})` },
      {
        level: 'fail',
        text: `real audio devices unavailable — ${real.error} (check mic/speaker presence and OS microphone permission)`,
      },
    ];
  }
  return [{ level: 'fail', text: `voxd engine failed to start — ${real.error}` }];
}

/** One spawn → handshake → stop cycle against the resolved voxd binary. */
async function handshake(
  args: readonly string[],
): Promise<
  { ok: true; aec: string; devices: EngineDevices | null } | { ok: false; error: string }
> {
  const engine = new EngineClient({ args, handshakeTimeoutMs: 7000 });
  let devices: EngineDevices | null = null;
  const errors: string[] = [];
  engine.onError((e) => errors.push(e.message));
  engine.onDevices((d) => {
    devices = d;
  });
  try {
    const info = await engine.start();
    // The devices message follows ready on the same pipe — one beat suffices.
    await new Promise((r) => setTimeout(r, 300));
    await engine.stop();
    return { ok: true, aec: info.aec, devices };
  } catch (err) {
    await engine.stop().catch(() => {});
    // The engine's own error message (sent before it exits) names the real
    // cause; the rejection alone is just "engine exited (code 1)".
    const detail = errors.length > 0 ? ` — ${errors[errors.length - 1]}` : '';
    return { ok: false, error: `${err instanceof Error ? err.message : String(err)}${detail}` };
  }
}

// --- model cache ---------------------------------------------------------------

/** Look for the two ONNX models in ~/.vox/models. Missing is a warning, not
 * a failure: `vox` downloads them automatically on the next voice run. */
function checkModels(): Line[] {
  const dir = join(homedir(), '.vox', 'models');
  const lines: Line[] = [];
  for (const [label, file] of [
    ['silero vad', SILERO_FILENAME],
    ['smart turn v3', SMART_TURN_FILENAME],
  ] as const) {
    const path = join(dir, file);
    if (existsSync(path)) {
      const mb = (statSync(path).size / 1_000_000).toFixed(1);
      lines.push({ level: 'pass', text: `${label}: ${path} (${mb} MB)` });
    } else {
      lines.push({
        level: 'warn',
        text: `${label}: not cached (${path}) — downloads automatically on the next \`vox\` run`,
      });
    }
  }
  return lines;
}
