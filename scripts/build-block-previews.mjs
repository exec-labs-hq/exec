#!/usr/bin/env node

import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildBlockPreviews } from '../packages/video/scripts/build-block-previews.mjs';

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  await buildBlockPreviews();
}

export { buildBlockPreviews };
