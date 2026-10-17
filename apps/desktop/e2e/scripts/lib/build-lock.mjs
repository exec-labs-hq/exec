import process from 'node:process';
import { setTimeout, clearTimeout } from 'node:timers';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

// Node 22's macOS/Linux lanes use the OS lock, never PID-based stale-file deletion.
// Keep the lock inode permanently: unlinking it would let two builders lock different inodes.
const HOLD = `process.stdout.on('error',()=>process.exit(1));
process.stdout.write('locked\\n');
process.stdin.resume();
process.stdin.once('end',()=>process.exit(0));`;

export async function withBuildLock(path, work) {
  await mkdir(dirname(path), { recursive: true });
  const lock = `${path}.kernel`;
  let command;
  let args;
  if (process.platform === 'darwin') {
    command = '/usr/bin/lockf';
    args = ['-k', '-t', '180', lock, process.execPath, '-e', HOLD];
  } else if (process.platform === 'linux') {
    command = 'flock';
    args = ['-w', '180', lock, process.execPath, '-e', HOLD];
  } else throw new Error('E2E builds require macOS lockf or Linux flock.');

  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.on('error', () => {}); // A failed lock command can close before the final EOF.
  let errors = '';
  child.stderr.on('data', (chunk) => { errors = (errors + String(chunk)).slice(-4096); });
  const closed = new Promise((resolve) => {
    child.once('close', resolve);
    child.once('error', resolve);
  });
  const ready = new Promise((resolve, reject) => {
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += String(chunk);
      if (output.includes('locked\n')) resolve();
    });
    child.once('error', (error) => reject(new Error(`E2E build lock unavailable: ${error.message}`)));
    child.once('close', (code) => reject(new Error(`E2E build lock failed (${code}): ${errors}`)));
  });
  const deadline = setTimeout(() => child.kill('SIGKILL'), 185_000);
  try {
    await ready;
    clearTimeout(deadline);
    return await work();
  } finally {
    clearTimeout(deadline);
    // Parent cancellation closes this pipe too, so the holder exits and the kernel releases its lock.
    child.stdin.end();
    const fallback = setTimeout(() => child.kill('SIGKILL'), 1000);
    try { await closed; } finally { clearTimeout(fallback); }
  }
}

/** Concrete writer processes retain the OS lock through their own child-process settlement. */
export async function spawnLocked(path, executable, arguments_, options) {
  await mkdir(dirname(path), { recursive: true });
  if (process.platform === 'darwin') return spawn('/usr/bin/lockf', ['-k', '-t', '180', `${path}.kernel`, executable, ...arguments_], options);
  if (process.platform === 'linux') return spawn('flock', ['-w', '180', `${path}.kernel`, executable, ...arguments_], options);
  throw new Error('E2E builds require macOS lockf or Linux flock.');
}
