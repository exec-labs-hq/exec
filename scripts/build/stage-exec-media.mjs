import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, parseArguments, root } from './build-exec-media.mjs';

export function stageOptions(args, environment = process.env) {
  if (args.some((argument) => argument !== '--release')) throw new Error('Use --release or no arguments.');
  const identity = environment.EXEC_MEDIA_SIGNING_IDENTITY || environment.APPLE_SIGNING_IDENTITY;
  const release = args.includes('--release') || environment.EXEC_REQUIRE_SIGNING === '1';
  const output = path.join(root, 'apps/desktop/src-tauri/resources/exec-media.app');
  return parseArguments([
    '--output', output,
    ...(identity ? ['--identity', identity] : []),
    ...(!release && !identity ? ['--development'] : []),
  ]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await build(stageOptions(process.argv.slice(2))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
