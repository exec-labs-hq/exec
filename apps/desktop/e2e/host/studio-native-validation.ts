const EDIT_FIELDS: Record<string, readonly string[]> = {
  title: ['kind', 'title'],
  page_create: ['kind', 'name'],
  page_rename: ['kind', 'id', 'name'],
  page_delete: ['kind', 'id'],
  page_order: ['kind', 'ids'],
  image_settings: ['kind', 'model', 'params'],
  media_settings: ['kind', 'mediaKind', 'model', 'params'],
};
const IMAGE_PARAM_KEYS: Record<string, true> = {
  resolution: true, aspect_ratio: true, quality: true, seed: true,
};
const MEDIA_KINDS: Record<string, true> = {
  image: true, music: true, voice: true, sfx: true, transcribe: true,
};
const EXPORT_QUALITY: Record<string, true> = { standard: true, draft: true };
const EXPORT_SIZE_PRESETS: Record<string, true> = {
  project: true, '1080p': true, '4k': true, '720p': true,
};
const EXPORT_ALLOWED_KEYS: Record<string, true> = {
  project_id: true, client_id: true, size: true, fps: true, quality: true, name: true, folder: true,
};

function invalidStudioArgs(): { code: string; message: string; retryable: boolean } {
  return { code: 'invalid_arguments', message: 'Canvas input is invalid.', retryable: false };
}

function plainObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidStudioArgs();
  return value as Record<string, unknown>;
}

/** Mirrors Rust `scene_still::decode_scene_still_args`. */
export function assertValidStudioSceneStill(args: Record<string, unknown>): void {
  const { project_id, client_id, scene_id, expected_revision, at_f } = args;
  const validId = (id: unknown) => typeof id === 'string' && id.length > 0 && Buffer.byteLength(id, 'utf8') <= 128;
  if (Object.keys(args).length !== 5 || !validId(client_id) || !validId(scene_id)
    || typeof project_id !== 'string' || !/^cp_[0-9a-f-]{1,125}$/.test(project_id)
    || typeof expected_revision !== 'string' || !/^sr2:[0-9a-f]{16}$/.test(expected_revision)
    || typeof at_f !== 'number' || !Number.isInteger(at_f) || at_f < 0 || at_f > 216_000) {
    throw invalidStudioArgs();
  }
}

function boundedText(value: unknown, limit: number): void {
  if (typeof value !== 'string') throw invalidStudioArgs();
  const count = [...value].length;
  if (count === 0 || count > limit) throw invalidStudioArgs();
}

/** Mirrors Rust `src-tauri/src/studio/commands/projects/edits.rs::validate`. */
export function assertValidStudioProjectEdit(edit: unknown): void {
  const obj = plainObject(edit);
  const kind = typeof obj.kind === 'string' ? obj.kind : '';
  const fields = EDIT_FIELDS[kind];
  if (!fields) throw invalidStudioArgs();
  const keys = Object.keys(obj);
  if (keys.length !== fields.length || fields.some((field) => !Object.hasOwn(obj, field))) {
    throw invalidStudioArgs();
  }
  for (const key of ['title', 'name', 'model']) {
    if (Object.hasOwn(obj, key)) boundedText(obj[key], 256);
  }
  if (Object.hasOwn(obj, 'id')) boundedText(obj.id, 128);
  if (kind === 'page_order') {
    if (!Array.isArray(obj.ids) || obj.ids.length === 0 || obj.ids.length > 1_000) throw invalidStudioArgs();
    for (const id of obj.ids) boundedText(id, 128);
  }
  if (kind === 'image_settings') {
    const params = plainObject(obj.params);
    for (const [key, value] of Object.entries(params)) {
      if (!Object.hasOwn(IMAGE_PARAM_KEYS, key)) throw invalidStudioArgs();
      if (key === 'seed') {
        if (typeof value !== 'number' || !Number.isFinite(value) || Math.trunc(value) !== value) throw invalidStudioArgs();
      } else {
        boundedText(value, 256);
      }
    }
  }
  if (kind === 'media_settings') {
    if (typeof obj.mediaKind !== 'string' || !Object.hasOwn(MEDIA_KINDS, obj.mediaKind)) throw invalidStudioArgs();
    const params = plainObject(obj.params);
    const entries = Object.entries(params);
    if (entries.length > 32) throw invalidStudioArgs();
    for (const [key, value] of entries) {
      if (Buffer.byteLength(key, 'utf8') > 64 || !/^[a-z0-9_]+$/.test(key)) throw invalidStudioArgs();
      if (typeof value === 'boolean') continue;
      if (typeof value === 'number' && Number.isFinite(value)) continue;
      if (typeof value === 'string') { boundedText(value, 500); continue; }
      throw invalidStudioArgs();
    }
  }
}

function validExportSize(size: unknown): boolean {
  if (typeof size === 'string') return Object.hasOwn(EXPORT_SIZE_PRESETS, size);
  if (!size || typeof size !== 'object' || Array.isArray(size)) return false;
  const dims = size as Record<string, unknown>;
  if (Object.keys(dims).some((k) => k !== 'width' && k !== 'height')) return false;
  return [dims.width, dims.height].every(
    (v) => typeof v === 'number' && Number.isInteger(v) && v >= 240 && v <= 3840,
  );
}

/** Mirrors Rust `export_types::decode_start_args` + `dialog::is_picked_folder_granted`. */
export function assertValidStudioExportStart(
  args: Record<string, unknown>,
  isPickedFolderGranted: (folder: string) => boolean,
): void {
  if (Object.keys(args).some((k) => !Object.hasOwn(EXPORT_ALLOWED_KEYS, k))) throw invalidStudioArgs();
  if (typeof args.project_id !== 'string' || !args.project_id || Buffer.byteLength(args.project_id, 'utf8') > 128) {
    throw invalidStudioArgs();
  }
  if (typeof args.client_id !== 'string' || !args.client_id || Buffer.byteLength(args.client_id, 'utf8') > 128) {
    throw invalidStudioArgs();
  }
  if (!validExportSize(args.size)) throw invalidStudioArgs();
  if (typeof args.fps !== 'number' || ![24, 25, 30, 60].includes(args.fps)) throw invalidStudioArgs();
  if (typeof args.quality !== 'string' || !Object.hasOwn(EXPORT_QUALITY, args.quality)) throw invalidStudioArgs();
  if (args.name !== undefined && args.name !== null) {
    if (
      typeof args.name !== 'string'
      || args.name.trim().length === 0
      || [...args.name].length > 256
      || args.name.includes('/')
      || args.name.includes('\\')
      || args.name.includes('\0')
      || args.name.includes('..')
    ) {
      throw invalidStudioArgs();
    }
  }
  if (args.folder !== undefined && args.folder !== null) {
    if (
      typeof args.folder !== 'string'
      || !args.folder.startsWith('/')
      || Buffer.byteLength(args.folder, 'utf8') > 4096
      || args.folder.includes('\0')
      || args.folder.split('/').includes('..')
      || !isPickedFolderGranted(args.folder)
    ) {
      throw invalidStudioArgs();
    }
  }
}
