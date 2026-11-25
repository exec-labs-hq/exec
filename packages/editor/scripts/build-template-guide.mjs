#!/usr/bin/env node

/** Writes the agent skill page for the templates from the library, so the page cannot drift from it. */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT, runTscBuild, VIDEO_ROOT } from './capture-block-helper.mjs';

export const GUIDE_PATH = join(
  REPO_ROOT,
  'apps/desktop/src-tauri/crates/exec-domain/src/orchestration/skills/video_guide/templates.md',
);

runTscBuild();
const pkg = await import(`${pathToFileURL(join(VIDEO_ROOT, 'dist', 'index.js')).href}?t=${Date.now()}`);
writeFileSync(GUIDE_PATH, pkg.renderTemplateGuide());
console.log(`[guide] wrote ${GUIDE_PATH}`);
