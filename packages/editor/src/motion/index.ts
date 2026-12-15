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
  convertHtmlMotionCss,
  convertHtmlMotion,
  type ConvertHtmlMotionOptions,
  type HtmlMotionImport,
} from './import-html-motion.js';
export {
  filterVariableOverridesForBoundDefs,
  parseVariableOverridesJson,
  validateMotionControls,
  type BoundMotionControl,
  type ControlValidationResult,
  type MotionControlBindingKind,
  type UnboundMotionVariable,
} from './import-html-motion-controls.js';
export {
  isGsapScriptSrc,
  isIgnorableRootTimelineScript,
  parseHtmlMotionEntry,
  type HtmlMotionEntry,
} from './import-html-motion-entry.js';
export {
  analyzeMotionProject,
  DEFAULT_GRAPH_LIMITS,
  type AnalyzeMotionProjectOptions,
  type GraphDiagnostic,
  type GraphDiagnosticCode,
  type GraphLimits,
  type MotionPlacement,
  type MotionProjectAnalysis,
  type MotionSoundtrack,
  type MotionSourceDefinition,
} from './import-html-motion-graph.js';
export {
  isMotionImportError,
  MotionImportError,
  normalizeMotionLocalPath,
  RESERVED_PARAM_KEYS,
  sanitizeDisplayName,
  type MotionImportReason,
} from './import-html-motion-helpers.js';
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
