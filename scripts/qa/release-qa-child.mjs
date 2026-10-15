import { spawn as nodeSpawn } from 'node:child_process';

/** Owns one detached command at a time; elapsed grace never proves process exit. */
export function createQaChildOwner(ports = {}) {
  const { spawn = nodeSpawn, kill = process.kill.bind(process), setTimer = setTimeout, clearTimer = clearTimeout } = ports;
  let owned = null;
  let terminating = false;
  let stopping = null;
  let interrupt = null;
  const exited = child => child.exitCode !== null || child.signalCode !== null;
  function signal(child, name) {
    if (!child.pid || exited(child)) return;
    // ESRCH is also not exit confirmation; the captured child event/fields prove it.
    try { kill(-child.pid, name); } catch { /* Retain the exact child and bounded confirmation wait. */ }
  }
  function waitForExit(child, ms) {
    if (exited(child)) return Promise.resolve(true);
    return new Promise(resolve => {
      let timer;
      const finish = value => { clearTimer(timer); child.off('exit', onExit); resolve(value); };
      const onExit = () => finish(true);
      child.once('exit', onExit);
      timer = setTimer(() => finish(exited(child)), ms);
    });
  }
  async function stopCaptured(child) {
    if (!child || exited(child)) return 'exited';
    signal(child, 'SIGTERM');
    if (await waitForExit(child, 5000)) { if (owned === child) owned = null; return 'exited'; }
    signal(child, 'SIGKILL');
    if (await waitForExit(child, 1000)) { if (owned === child) owned = null; return 'exited'; }
    return 'unconfirmed';
  }
  function stop() {
    if (stopping) return stopping;
    terminating = true;
    const child = owned;
    interrupt?.({ kind: 'stopped' });
    stopping = stopCaptured(child);
    return stopping;
  }
  async function run(command, args, options, timeoutMs) {
    if (terminating || owned) throw new Error('The previous owned QA command has not been released.');
    const child = spawn(command, args, options);
    owned = child;
    // Spawn failure has no PID; a later error with an existing PID is not exit proof.
    let timer, onError, onExit;
    try {
      const result = await new Promise(resolve => {
        interrupt = resolve;
        onError = error => resolve({ kind: 'error', error });
        onExit = code => resolve({ kind: 'exit', code });
        child.once('error', onError); child.once('exit', onExit);
        timer = setTimer(() => resolve({ kind: 'timeout' }), timeoutMs);
      });
      if (result.kind !== 'exit') {
        if (child.pid === undefined) { if (owned === child) owned = null; }
        else await stop();
        throw new Error('Owned optimized QA command did not finish successfully.');
      }
      if (owned === child) owned = null;
      if (terminating || result.code !== 0) throw new Error('Owned optimized QA command did not finish successfully.');
    } finally {
      clearTimer(timer); interrupt = null;
      child.off('error', onError); child.off('exit', onExit);
      // An unconfirmed retained child still needs an error listener until real exit.
      if (owned === child) {
        const retainError = () => {};
        const release = () => { child.off('error', retainError); if (owned === child) owned = null; };
        child.on('error', retainError); child.once('exit', release);
      }
    }
  }
  return { run, stop, hasUnconfirmedChild: () => owned !== null && !exited(owned) };
}
