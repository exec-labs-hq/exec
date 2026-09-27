import { execFile as execFileCallback, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);

function terminateProcessTree(child) {
  try {
    if (process.platform !== 'win32' && child.pid !== undefined) {
      process.kill(-child.pid, 'SIGKILL');
      return;
    }
    child.kill('SIGKILL');
  } catch {
    // The child may have exited while verification was settling.
  }
}

async function stagedVoiceProtocolVersion(pathname) {
  const module = await import(pathToFileURL(pathname).href);
  if (!Number.isSafeInteger(module.VOICE_INPUT_PROTOCOL_VERSION)) {
    throw new Error(`Staged Voice Input protocol marker is invalid: ${pathname}`);
  }
  return module.VOICE_INPUT_PROTOCOL_VERSION;
}

export async function verifyStagedVoiceInputRuntime(paths, startTimeoutMs) {
  const protocolVersion = await stagedVoiceProtocolVersion(paths.voiceInputProtocol);
  const child = spawn(paths.node, [paths.voiceInputEntrypoint], {
    cwd: paths.harnessCore,
    env: { ...process.env, EXEC_ENGINE_PATH: paths.engine },
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr = `${stderr}${chunk}`.slice(-4_000);
  });
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
  await new Promise((resolve, reject) => {
    let settled = false;
    let ready = false;
    let shutdown = false;
    const timer = setTimeout(() => fail('did not become ready before the startup deadline'), startTimeoutMs);
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      output.close();
      callback(value);
    };
    const fail = (message) => {
      terminateProcessTree(child);
      const diagnostics = stderr.trim();
      finish(reject, new Error(`Staged Voice Input runtime ${message}${diagnostics ? `\n${diagnostics}` : ''}`));
    };
    child.on('error', (error) => fail(`could not start: ${error.message}`));
    child.stdin.on('error', (error) => fail(`stdin failed: ${error.message}`));
    child.on('exit', (code, signal) => {
      if (settled) return;
      if (!ready) {
        fail(`exited before ready (code ${String(code)}, signal ${String(signal)})`);
      } else if (!shutdown || code !== 0 || signal !== null) {
        fail(`did not stop cleanly (code ${String(code)}, signal ${String(signal)})`);
      } else {
        finish(resolve);
      }
    });
    output.on('line', (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        fail(`emitted invalid JSON: ${line.slice(0, 200)}`);
        return;
      }
      if (message.t === 'fatal') {
        fail(`reported fatal error: ${String(message.message)}`);
      } else if (message.t === 'ready') {
        if (ready || message.v !== protocolVersion) {
          fail(`reported unexpected protocol v${String(message.v)}`);
          return;
        }
        ready = true;
        shutdown = true;
        child.stdin.write('{"t":"shutdown"}\n');
      }
    });
    child.stdin.write(`{"t":"hello","v":${protocolVersion}}\n`);
  });
}

export async function verifyStagedCoreEngineHandshake(paths, startTimeoutMs, exitTimeoutMs) {
  const engineClient = pathToFileURL(paths.engineClient).href;
  const engineProtocol = pathToFileURL(paths.engineProtocol).href;
  const runner = [
    `const [{ EngineClient }, { PROTOCOL_VERSION }] = await Promise.all([import(${JSON.stringify(engineClient)}), import(${JSON.stringify(engineProtocol)})]);`,
    'if (PROTOCOL_VERSION !== 3) throw new Error(`expected Core engine protocol v3, got v${PROTOCOL_VERSION}`);',
    `const engine = new EngineClient({ binaryPath: ${JSON.stringify(paths.engine)}, args: ['--loopback'], handshakeTimeoutMs: ${startTimeoutMs} });`,
    'try {',
    '  await engine.start();',
    '} finally {',
    '  await engine.stop();',
    '}',
  ].join('\n');
  await execFile(paths.node, ['--input-type=module', '--eval', runner], {
    cwd: paths.harnessCore,
    env: { ...process.env, EXEC_ENGINE_PATH: paths.engine },
    timeout: startTimeoutMs + exitTimeoutMs,
    maxBuffer: 1024 * 1024,
  });
}
