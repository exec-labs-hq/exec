export const EXEC_VIDEO_PACKAGE = 'exec-video' as const;
export const EXEC_VIDEO_VERSION = '0.0.1' as const;

export * from './model/index.js';
export * from './compile/index.js';
export * from './export/index.js';
export * from './motion/index.js';
export * from './blocks/index.js';
export * from './templates/index.js';
export * from './scene3d/index.js';
export {
  lintMotionFragment,
  MOTION_LINT_CODES,
  type LintMotionContext,
  type MotionLintCode,
} from './lint/index.js';
