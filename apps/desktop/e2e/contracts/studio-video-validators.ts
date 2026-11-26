import { parseMediaCatalog } from '../../ui/platform/tauri/studio/media-models.js';
import {
  array, boolean, count, decoded, dictionary, id, integer, invalid, nullable, number,
  object, oneOf, record, text, type Validator,
} from './schema.js';

const hex64: Validator = (v, p) => {
  text(v, p);
  if (!/^[0-9a-f]{64}$/.test(v as string)) invalid(p, '64-char lowercase hex digest');
};

const sha1: Validator = (v, p) => {
  text(v, p);
  if (!/^[0-9a-f]{40}$/.test(v as string)) invalid(p, '40-char lowercase sha1 hash');
};

const exportJobId: Validator = (v, p) => {
  text(v, p);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(v as string)) invalid(p, 'export job id ([A-Za-z0-9_-]{1,128})');
};

const exportState = oneOf(
  'idle', 'preparing', 'capturing', 'encoding', 'verifying',
  'saving', 'done', 'cancelling', 'cancelled', 'failed',
);

const exportError = object(
  { code: id, message: text },
  { stderrTail: text },
);

const exportOutput = object(
  {
    handle: hex64,
    projectId: id,
    fileName: id,
    bytes: count,
    durationMs: count,
    planHash: hex64,
  },
  { loudness: number },
);

const deriveState = oneOf('missing', 'queued', 'ready', 'failed');
const deriveEventState = oneOf('queued', 'ready', 'failed');
const deriveRecipe = oneOf('poster-v1', 'sprite-v1', 'peaks-v1', 'proxy-v1');
const audioKind = oneOf('music', 'voice', 'sfx');

export const validateStudioTimelineEditResult: Validator = (v, p) => {
  const rec = record(v, p);
  if (Object.hasOwn(rec, 'error')) {
    object({
      error: object({ code: id, op_index: count, message: text }),
    })(v, p);
    return;
  }
  object({
    applied: count,
    created: array(id),
    changed: array(id),
    durationF: count,
    warnings: array(text),
  })(v, p);
};

export const validateStudioExportEstimate = object({
  estSeconds: number,
  estPeakMb: number,
  motionSeconds: number,
  bytes: count,
});

export const validateStudioExportStart = object({ jobId: exportJobId });

export const validateStudioExportStatus = object(
  { state: exportState, pct: number },
  { error: exportError, output: exportOutput },
);

export const validateStudioExportEvent = object(
  { jobId: exportJobId, state: exportState, pct: number },
  { projectId: id, error: exportError, output: exportOutput },
);

export const validateStudioGenerateAudioStart: Validator = (v, p) => {
  object({ generationId: id, placeholders: array(text), clip: id })(v, p);
  if (((v as { placeholders: unknown[] }).placeholders).length !== 0) {
    invalid(`${p}.placeholders`, 'empty placeholder list for timeline audio');
  }
};

export const validateStudioGeneratedAudioList = object({
  items: array(object({
    id,
    kind: audioKind,
    durationMs: count,
    createdAt: integer,
  })),
  nextCursor: nullable(text),
});

export const validateStudioGeneratedAudioImport = object({
  hash: sha1,
  ext: id,
  durationMs: count,
});

export const validateStudioMediaTranscribe = object({ generationId: id });

export const validateStudioMediaModels: Validator = decoded(
  object({ updated_at: text, models: array(dictionary((_v) => {})) }, { default: text }),
  parseMediaCatalog,
);

export const validateStudioMediaDefault = object({ model: nullable(text) });

export const validateStudioMediaDeriveStatus: Validator = (v, p) => {
  const map = record(v, p);
  if (Object.keys(map).length > 64) invalid(p, 'at most 64 hashes');
  for (const [hash, entry] of Object.entries(map)) {
    sha1(hash, `${p}.<key>`);
    object({
      poster: deriveState,
      sprite: deriveState,
      peaks: deriveState,
      proxy: deriveState,
    })(entry, `${p}.${hash}`);
  }
};

export const validateStudioMediaLease = object({
  token: hex64,
  expiresInMs: count,
});

export const validateStudioSceneStill = object({
  hash: sha1,
  ext: oneOf('png'),
  atF: (v, p) => { count(v, p); if ((v as number) > 216_000) invalid(p, 'frame up to 216000'); },
  revision: (v, p) => {
    text(v, p);
    if (!/^sr2:[0-9a-f]{16}$/.test(v as string)) invalid(p, 'rendered scene revision');
  },
});

export const validateStudioDerivedEvent = object({
  projectId: id,
  hash: sha1,
  recipe: deriveRecipe,
  state: deriveEventState,
});

export const validateStudioPlayerPlayheadEvent = object(
  {
    projectId: id,
    frame: count,
    playing: boolean,
    source: oneOf('console', 'popout'),
  },
  { muted: boolean, request: boolean },
);

const motionGuideStage = object({
  start: number,
  end: number,
  label: text,
  status: id,
});

const motionGuideDemo = object({
  id,
  src: text,
  duration: number,
  status: id,
});

const motionGuideAsset = object({ path: text });

const motionGuide = object({
  markdown: text,
  width: count,
  height: count,
  durationSeconds: number,
  stages: array(motionGuideStage),
  demos: array(motionGuideDemo),
  assets: array(motionGuideAsset),
});

export const validateStudioMotionImportResult: Validator = (v, p) => {
  const rec = record(v, p);
  if (rec.kind === 'project') {
    object({
      kind: oneOf('project'),
      projectId: id,
      slug: id,
      title: text,
    })(v, p);
    return;
  }
  if (rec.kind === 'guide') {
    object({
      kind: oneOf('guide'),
      guide: motionGuide,
    })(v, p);
    return;
  }
  invalid(`${p}.kind`, 'motion import result kind ("project" | "guide")');
};
