export {
  compile,
  CompileError,
  type CompileMode,
  type CompileOptions,
  type CompileRange,
  type CompileResult,
  type CompileTarget,
  type MediaUse,
  type VendorAssetName,
} from './compile.js';
export {
  buildAudioMixPlanStub,
  buildFullClipEnvelope,
  capVolumePoints,
  clampLinearGain,
  dbToLinear,
  MAX_AUTOMATION_POINTS,
  sliceEnvelopeToWindow,
  toVolumeAutomationPayload,
  type AudioMixClip,
  type AudioMixPlan,
  type AutomationPoint,
  type VolumeAutomationPayload,
  type VolumePoint,
} from './audio-plan-stub.js';
export { buildBrandStyles, type BrandStyleOutput } from './brand.js';
export { buildCompositionCsp, buildCompositionCspMetaTag } from './csp.js';
export { renderCaptionStub } from './caption-stub.js';
export {
  buildVariablesByCompScript,
  escapeInlineScriptSource,
  jsonScriptLiteral,
  renderMotionClip,
  scopeCssToComposition,
  type RenderedMotionClip,
} from './scoping.js';
export {
  decodeCssIdentifierAt,
  escapeCssAttributeValue,
  escapeCssIdentifier,
  replaceSelectorIdTokens,
} from './selector-id-tokens.js';
export { buildStillMotionTween, buildTransitionTweens } from './transitions.js';
