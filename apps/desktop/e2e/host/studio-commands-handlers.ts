import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { registerStudioCanvasAgentHandlers } from './studio-canvas-agent-handlers.js';
import type { PlaywrightTauriHost } from './tauri-host.js';
import { registerStudioProjectHandlers } from './studio-project-commands.js';
import { registerStudioVideoHandlers } from './studio-video-handlers.js';
import { normalizePersonOrigin } from './studio-person-origin.js';

const SAMPLE_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const SAMPLE_PNG_HASH = createHash('sha1').update(SAMPLE_PNG_BYTES).digest('hex');

const IMAGE_MODELS_CATALOG = {
  updated_at: '2026-10-16T00:00:00Z', default: 'google/gemini-2.5-flash-image',
  models: [{
    ref: 'google/gemini-2.5-flash-image', name: 'Gemini 2.5 Flash Image', maker: 'Google',
    featured: true, rank: 1, blurb: 'Fast, high-fidelity image generation for product canvases.',
    modes: ['create', 'edit'], max_refs: 4,
    params: { aspect_ratio: { type: 'enum', values: ['1:1', '16:9', '9:16'], default: '1:1' }, resolution: { type: 'enum', values: ['1K', '2K'], default: '1K' } },
    price: { estimate: 'exact', by_resolution: { '1K': '0.04', '2K': '0.08' } },
  }],
};

export function registerStudioCommandHandlers(host: PlaywrightTauriHost): void {
  const studio = host.studio;
  const fileOps = new Map<string, Record<string, unknown>>();
  let exportedFigB64: string | null = null, failNextGeneration = false;
  const ensureSampleMediaFile = async (projectId: string): Promise<string> => {
    const record = studio.projectsById.get(projectId);
    if (!record) throw new Error(`Unknown studio project ${projectId}`);
    const mediaSubdir = join(record.projectDir, 'media', SAMPLE_PNG_HASH.slice(0, 2));
    await mkdir(mediaSubdir, { recursive: true });
    await writeFile(join(mediaSubdir, `${SAMPLE_PNG_HASH}.png`), SAMPLE_PNG_BYTES);
    await studio.call('media.register', { projectId, hash: SAMPLE_PNG_HASH, ext: 'png', mime: 'image/png', bytes: SAMPLE_PNG_BYTES.byteLength, width: 240, height: 160, source: 'imported' });
    return SAMPLE_PNG_HASH;
  };
  registerStudioProjectHandlers(host);
  registerStudioVideoHandlers(host);
  host.registerHandler('studio_project_resolve_conflict', async (args) =>
    studio.call('files.resolve', { projectId: String(args.project_id), choice: String(args.choice) }),
  );
  host.registerHandler('studio_sync_push', async (args) => {
    const origin = normalizePersonOrigin(`person:${host.state.fapi.userId}`, String(args.client_id), args.origin);
    return studio.call('sync.push', {
      projectId: String(args.project_id), clientId: String(args.client_id), update: String(args.update),
      origin,
    });
  });
  host.registerHandler('studio_undo', async (args) =>
    studio.call('undo.person', { projectId: String(args.project_id), clientId: String(args.client_id), ...(typeof args.state_vector === 'string' ? { stateVector: args.state_vector } : {}) }),
  );
  host.registerHandler('studio_redo', async (args) =>
    studio.call('redo.person', { projectId: String(args.project_id), clientId: String(args.client_id), ...(typeof args.state_vector === 'string' ? { stateVector: args.state_vector } : {}) }),
  );
  host.registerHandler('studio_viewport_report', async (args) => {
    await studio.call('viewport.report', {
      projectId: String(args.project_id), clientId: String(args.client_id), pageId: String(args.page_id),
      rect: args.rect as Record<string, unknown>, ...(Array.isArray(args.obstacles) ? { obstacles: args.obstacles } : {}),
    });
    return {};
  });
  host.registerHandler('studio_selection_report', async (args) => {
    await studio.call('selection.report', { projectId: String(args.project_id), clientId: String(args.client_id), nodeIds: Array.isArray(args.node_ids) ? args.node_ids : [] });
    return {};
  });
  host.registerHandler('studio_clipboard_copy', async (args) => {
    const res = await studio.call('clipboard.copy', { projectId: String(args.project_id), clientId: String(args.client_id), nodeIds: Array.isArray(args.node_ids) ? args.node_ids : [] });
    studio.clipboardHtml = String(res.html ?? '');
    return {};
  });
  host.registerHandler('studio_clipboard_paste', async (args) => {
    if (!studio.clipboardHtml) return { kind: 'none' };
    const projectId = String(args.project_id), clientId = String(args.client_id);
    const prepared = await studio.call('clipboard.prepare', { projectId, clientId, html: studio.clipboardHtml, ...(args.at ? { at: args.at } : {}) });
    const committed = await studio.call('clipboard.commit', {
      projectId, clientId, actor: `person:${host.state.fapi.userId}`, update: String(prepared.update), nodeIds: prepared.nodeIds as string[],
      ...(typeof args.state_vector === 'string' ? { stateVector: args.state_vector } : {}),
    });
    return { kind: 'scene', nodeIds: prepared.nodeIds, update: committed.update, history: committed.history };
  });
  host.registerHandler('studio_export_code', async (args) =>
    studio.call('export.code', { projectId: String(args.project_id), nodeIds: Array.isArray(args.node_ids) ? args.node_ids : [], format: args.format === 'tailwind' ? 'tailwind' : 'jsx' }),
  );
  host.registerHandler('studio_export_png', async (args) => {
    const target = typeof args.page_id === 'string' ? { pageId: args.page_id } : { nodeId: String(args.node_id) };
    await studio.call('export.png', { projectId: String(args.project_id), ...target, scale: Number(args.scale ?? 1) });
    return { state: 'completed', result: { kind: 'export_png', savedPathLabel: 'Downloads/canvas.png' } };
  });
  host.registerHandler('studio_export_fig', async (args) => {
    const res = await studio.call('export.fig', { projectId: String(args.project_id), nodeIds: Array.isArray(args.node_ids) ? args.node_ids : [] });
    exportedFigB64 = String(res.fig ?? '');
    return { state: 'completed', result: { kind: 'export_fig', savedPathLabel: 'Downloads/canvas.fig' } };
  });
  host.registerHandler('studio_import_fig', async (args) => {
    const projectId = String(args.project_id);
    if (exportedFigB64) {
      const imported = await studio.call('import.fig', { projectId, fig: exportedFigB64 });
      return { state: 'completed', result: { kind: 'import', hashes: [], nodeIds: (imported.nodeIds as string[]) ?? [] } };
    }
    const created = await studio.call('tool.call', {
      projectId, tool: 'create_canvas_frame', args: { name: 'Imported Figma Frame', x: 80, y: 80, width: 320, height: 200 }, actor: 'agent:figma-import',
    });
    return { state: 'completed', result: { kind: 'import', hashes: [], nodeIds: [String((created as any).nodeId ?? (created as any).id ?? '0:2')] } };
  });
  host.registerHandler('studio_media_import', async (args) => {
    const projectId = String(args.project_id), clientId = String(args.client_id);
    const hash = await ensureSampleMediaFile(projectId);
    if (args.destination === 'timeline') {
      return { state: 'completed', result: { kind: 'import', hashes: [hash], nodeIds: [], assets: [{ hash, ext: 'png', kind: 'image' }] } };
    }
    if (args.replace && typeof args.replace === 'object') {
      const rep = args.replace as { nodeId: string; fillIndex: number; expectedHash: string };
      await studio.call('media.replace', { projectId, clientId, actor: `person:${host.state.fapi.userId}`, nodeId: rep.nodeId, fillIndex: rep.fillIndex, expectedHash: rep.expectedHash, hash });
      return { state: 'completed', result: { kind: 'import', hashes: [hash], nodeIds: [rep.nodeId] } };
    }
    const placed = await studio.call('media.place', { projectId, clientId, actor: `person:${host.state.fapi.userId}`, hashes: [hash], ...(args.at ? { at: args.at } : {}) });
    return { state: 'completed', result: { kind: 'import', hashes: [hash], nodeIds: (placed.nodeIds as string[]) ?? [] } };
  });
  host.registerHandler('studio_project_duplicate', async (args) => {
    const created = (await host.invoke('console', 'studio_project_create', { thread_id: args.thread_id ?? 'wt-main', title: String(args.title ?? 'Canvas Copy'), draft: false })) as { projectId: string; slug: string; dirLabel: string };
    return { state: 'completed', result: { kind: 'duplicate_canvas', ...created } };
  });
  host.registerHandler('studio_project_reveal', async () => ({}));
  host.registerHandler('studio_project_copy_path', async () => ({}));
  host.registerHandler('studio_file_operation_result', async (args) => fileOps.get(String(args.operation_token)) ?? { state: 'completed', result: { kind: 'export_png', savedPathLabel: 'Downloads/canvas.png' } });
  host.registerHandler('studio_file_operation_cancel', async (args) => { fileOps.set(String(args.operation_token), { state: 'cancelled' }); return {}; });
  host.registerHandler('studio_fonts_list', async () => ({ families: [] }));
  host.registerHandler('studio_font_bytes', async () => ({ bytes: '' }));
  host.registerHandler('studio_image_models', async () => IMAGE_MODELS_CATALOG);
  host.registerHandler('studio_image_default', async () => ({ model: studio.defaultImageModel }));
  host.registerHandler('studio_image_default_set', async (args) => { studio.defaultImageModel = (args.model ?? null) as string | null; return { model: studio.defaultImageModel }; });
  host.registerHandler('studio_generate_image', async (args) => {
    const projectId = String(args.project_id), clientId = String(args.client_id);
    const generationId = `gen_${randomUUID().slice(0, 8)}`, retryOf = typeof args.retry_of === 'string' ? args.retry_of : undefined;
    const started = await studio.call('generation.begin', {
      projectId, generationId, actor: `person:${host.state.fapi.userId}`, clientId, ...(retryOf ? { retryOf } : { request: args.request }),
    });
    const generation = studio.generationToken;
    if (failNextGeneration && !retryOf) {
      failNextGeneration = false;
      host.scheduleTask(30, () => studio.callAtGeneration(generation, 'generation.fail', { projectId, generationId, code: 'provider_error', message: 'Image generation failed. Try again.' }));
    } else {
      const hash = await ensureSampleMediaFile(projectId);
      host.scheduleTask(30, () => studio.callAtGeneration(generation, 'generation.complete', { projectId, generationId, outputs: [{ hash, ext: 'png', width: 240, height: 160 }], costUsd: '0.04' }));
    }
    return { generationId, placeholders: started.placeholders };
  });
  host.registerHandler('studio_popout_open', async () => undefined);
  host.registerHandler('studio_popout_request_return', async (args) => { await host.emit('studio://popout-returned', { tabId: String(args.tabId) }); });
  host.registerHandler('studio_popout_return', async () => undefined);
  registerStudioCanvasAgentHandlers(host);
  (host as any).setFailNextStudioGeneration = (fail: boolean) => { failNextGeneration = fail; };
}
