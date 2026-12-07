import { copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

import tauriConfig from '../../apps/desktop/src-tauri/tauri.conf.json' with { type: 'json' };

function intelOrtDirectory(environment, target) {
  if (target !== 'x86_64-apple-darwin' || !environment.EXEC_INTEL_ORT_LIB_DIR) return undefined;
  const directory = environment.EXEC_INTEL_ORT_LIB_DIR;
  if (!path.isAbsolute(directory)) throw new Error('EXEC_INTEL_ORT_LIB_DIR must be absolute.');
  return directory;
}

export function audioEngineEnvironment(environment = process.env, target) {
  const { CARGO_TARGET_DIR, ...engineEnvironment } = environment;
  const configuredTargetDir = environment.EXEC_ENGINE_CARGO_TARGET_DIR;
  if (typeof configuredTargetDir === 'string' && configuredTargetDir.trim() && CARGO_TARGET_DIR !== undefined) {
    engineEnvironment.CARGO_TARGET_DIR = CARGO_TARGET_DIR;
  }
  const directory = intelOrtDirectory(environment, target);
  if (directory) {
    engineEnvironment.ORT_LIB_PATH = directory;
    engineEnvironment.ORT_PREFER_DYNAMIC_LINK = '0';
    engineEnvironment.MACOSX_DEPLOYMENT_TARGET = tauriConfig.bundle.macOS.minimumSystemVersion;
  }
  return engineEnvironment;
}

export async function stageAudioEngineNotices(runtime, environment, target) {
  const directory = intelOrtDirectory(environment, target);
  if (!directory) return;
  const destination = path.join(runtime, 'engine', 'onnxruntime-notices');
  await mkdir(destination, { recursive: true });
  await Promise.all(['LICENSE', 'ThirdPartyNotices.txt'].map((file) =>
    copyFile(path.join(directory, file), path.join(destination, file))));
}
