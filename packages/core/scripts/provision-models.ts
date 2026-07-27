/**
 * Provision the perception models into ~/.exec/models from the command line.
 *
 * Exists for CI and fresh dev machines: the engine's model-dependent tests
 * skip when the ONNX files are absent, so run this first for full coverage
 * (`exec` itself provisions the same way on its first voice run).
 * Data flow: `npx tsx scripts/provision-models.ts → ensureModels() →
 * download-if-missing → ~/.exec/models → paths printed`.
 */

import { ensureModels } from '../src/audio/models.js';

const paths = await ensureModels();
process.stdout.write(`silero vad:    ${paths.sileroModel}\n`);
process.stdout.write(`smart turn v3: ${paths.smartTurnModel}\n`);
