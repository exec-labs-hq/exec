import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

export type GeneratedAudioKind = 'music' | 'voice' | 'sfx';

export interface GeneratedAudioEntry {
  readonly id: string;
  readonly kind: GeneratedAudioKind;
  readonly durationMs: number;
  readonly createdAt: number;
}

interface GeneratedAudioPage {
  readonly items: readonly GeneratedAudioEntry[];
  readonly nextCursor: string | null;
}

interface GeneratedAudioProject {
  readonly project_id: string;
  readonly client_id: string;
}

export interface ImportedGeneratedAudio {
  readonly hash: string;
  readonly ext: string;
  readonly durationMs: number;
}

export function studioGeneratedAudioPreviewSource(projectId: string, assetId: string): string | null {
  if (!/^cp_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(projectId)
    || !/^[0-9]{13}-[a-f0-9]{32}$/.test(assetId)) return null;
  return `exec-studio://${projectId}/generated-audio/${assetId}`;
}

export function studioGeneratedAudioList(project: GeneratedAudioProject, cursor?: string): Promise<GeneratedAudioPage> {
  if (isBrowserPreview) return Promise.resolve({ items: [], nextCursor: null });
  return invokeFinite<GeneratedAudioPage>('studio_generated_audio_list', { ...project, cursor });
}

export function studioGeneratedAudioImport(project: GeneratedAudioProject, assetId: string): Promise<ImportedGeneratedAudio> {
  if (isBrowserPreview) return Promise.reject(new Error('Generated audio is available in Exec.'));
  return invokeFinite<ImportedGeneratedAudio>('studio_generated_audio_import', { ...project, asset_id: assetId });
}
