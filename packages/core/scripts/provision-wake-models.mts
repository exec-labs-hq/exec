/**
 * Downloads and verifies the wake word models into `$HOME/.exec/models/wake`, where the engine's
 * fixture replay tests look for them. CI runs this before `cargo test`; developers never need it
 * (the app provisions the same files when Wake word is turned on).
 *
 * Why a file and not `tsx --eval`: eval runs as CommonJS, which forbids top-level await.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';

import { ensureWakeModels } from '../src/audio/wakeModels.ts';

const dir = await ensureWakeModels({ modelsDir: join(homedir(), '.exec', 'models'), env: {} });
console.log(`wake models ready in ${dir}`);
