import path from 'node:path';

/** Only a nonsecret boolean reaches the UI; build paths remain in Node. */
export function canvasQaBuildOptions(environment: Record<string, string | undefined>, command: 'serve' | 'build') {
  const releaseQa = environment.EXEC_ISOLATED_RELEASE_QA_BUILD === '1';
  if (releaseQa) {
    const output = environment.EXEC_CANVAS_QA_FRONTEND_OUT_DIR;
    if (command !== 'build' || environment.TAURI_ENV_DEBUG || !output || !path.isAbsolute(output))
      throw new Error('Optimized Canvas QA requires a release build and an exclusive absolute frontend directory.');
    return { enabled: true, frontendOutDir: output };
  }
  if (environment.EXEC_CANVAS_QA_FRONTEND_OUT_DIR)
    throw new Error('A Canvas QA output directory requires the explicit optimized QA build flag.');
  return { enabled: command === 'serve' && environment.EXEC_CANVAS_PERFORMANCE_QA === '1', frontendOutDir: undefined };
}
