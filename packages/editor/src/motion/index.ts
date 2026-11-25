export {
  buildExecKitSource,
  EXEC_KIT_FILENAME,
  EXEC_KIT_VENDOR_PATH,
} from './kit/index.js';
export {
  extractExecKitParamCalls,
  humanizeParamLabel,
  inferParamDefs,
  validateMotionParams,
  type ExtractedParamCall,
} from './params.js';
export { sanitizeMotionHtml } from './sanitize.js';
export {
  lineAtOffset,
  MAX_MOTION_DOM_DEPTH,
  MAX_MOTION_HTML_BYTES,
  utf8ByteLength,
  type MotionFinding,
  type MotionFindingLevel,
  type MotionParamsValidation,
  type SanitizeResult,
} from './types.js';
