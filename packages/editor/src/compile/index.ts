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
  decimateVolumePoints,
  DEFAULT_DECIMATE_TOLERANCE_DB,
  DEFAULT_DUCK_ATTACK_MS,
  DEFAULT_DUCK_DB,
  DEFAULT_DUCK_HOLD_MS,
  DEFAULT_DUCK_MERGE_GAP_MS,
  DEFAULT_DUCK_RELEASE_MS,
  DEFAULT_MIN_SILENCE_MS,
  DEFAULT_SILENCE_THRESHOLD,
  evaluateDuckFactorAtMs,
  extractVoiceSpeechSpans,
  type DuckingOptions,
  type PeaksBytes,
  type PeaksLookup,
  type SpeechSpan,
} from './audio-ducking.js';
export {
  buildAudioMixPlan,
  buildAudioMixPlanStub,
  buildFullClipEnvelope,
  capVolumePoints,
  clampLinearGain,
  dbToLinear,
  evaluateEnvelopeAtMs,
  evaluateMixClipAtTimelineMs,
  getPreviewParityPoints,
  MAX_AUTOMATION_POINTS,
  sliceEnvelopeToWindow,
  toVolumeAutomationPayload,
  type AudioMixClip,
  type AudioMixPlan,
  type AutomationPoint,
  type BuildAudioMixPlanOptions,
  type VolumeAutomationPayload,
  type VolumePoint,
} from './audio-plan.js';
export { buildBrandStyles, type BrandStyleOutput } from './brand.js';
export { buildCompositionCsp, buildCompositionCspMetaTag, type CompositionCspOptions } from './csp.js';
export {
  buildCaptionStylesCss,
  renderCaptionClip,
  renderCaptionStub,
  resolveCaptionColorCssVar,
  type RenderCaptionParams,
  type RenderedCaptionClip,
} from './caption.js';
export {
  deleteCaptionWord,
  groupCaptionWords,
  mergeCaptionWords,
  nudgeCaptionWord,
  splitCaptionWord,
  updateCaptionWord,
  type CaptionGroupOptions,
  type CaptionLineGroup,
  type IndexedCaptionWord,
} from './caption-words.js';
export {
  buildVariablesByCompScript,
  escapeInlineScriptSource,
  jsonScriptLiteral,
  renderMotionClip,
  scopeCssToComposition,
  type RenderedMotionClip,
} from './scoping.js';
export {
  escapeJsonScriptContent,
  renderMotion3DClip,
  serializeMotion3DSpec,
  type CompiledMotion3DClipEntry,
  type RenderedMotion3DClip,
  type RenderMotion3DClipParams,
} from './render-motion3d.js';
export {
  decodeCssIdentifierAt,
  escapeCssAttributeValue,
  escapeCssIdentifier,
  replaceSelectorIdTokens,
} from './selector-id-tokens.js';
export { buildStillMotionTween, buildTransitionTweens } from './transitions.js';
