import { readFileSync, statSync } from 'node:fs';

import { checkExecUi } from '../../exec-ui/check.js';

const MAX_INPUT_BYTES = 256 * 1024;

function readInputFile(argv: readonly string[]): string {
  const flagIndex = argv.indexOf('--file');
  const filePath = flagIndex >= 0 ? argv[flagIndex + 1] : undefined;
  if (!filePath || argv.length !== 4) {
    throw new Error('Usage: checkExecUiCli --file <path>');
  }
  const stats = statSync(filePath);
  if (!stats.isFile() || stats.size > MAX_INPUT_BYTES) {
    throw new Error('Input exceeds maximum allowed size.');
  }
  return readFileSync(filePath, 'utf8');
}

try {
  const source = readInputFile(process.argv);
  const result = checkExecUi(source);
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  const message = error instanceof Error ? error.message : 'Could not check exec-ui source.';
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}
