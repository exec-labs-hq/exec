import { useEffect, useState } from 'react';
import { isEditorSurface } from '../../../../entities/workspace-tab/model/canvas-tabs.js';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import {
  studioGenerateAudio,
  studioGenerationChips,
  type StudioAudioRequest,
} from '../../../../platform/tauri/studio/generation.js';
import type {
  AudioGenerationKind,
  MediaCatalogKind,
  StudioMediaCatalog,
  StudioMediaModel,
} from '../../../../platform/tauri/studio/media-models.js';
import {
  clearTimelineAudioTarget,
  peekTimelineAudioTarget,
  subscribeTimelineAudioTarget,
  type TimelineAudioTarget,
} from '../model/audio-target.js';
import {
  paramsForMediaModel,
  readMediaSettings,
  type ChipSetting,
  type MediaParamValue,
  type MediaSettings,
  type PersonChipMap,
} from '../model/media-settings.js';
import { useCanvasComposerSession } from './useCanvasComposerSession.js';
import { useMediaModelCatalog } from './useMediaModelCatalog.js';

const NOTHING: MediaSettings = { model: null, params: {} };

type KindChipsTable = Partial<Record<MediaCatalogKind, Record<string, ChipSetting | undefined>>>;

export interface MediaComposerState {
  audioCatalogs: Record<AudioGenerationKind, StudioMediaCatalog | null>;
  audioCatalogRetries?: Partial<Record<AudioGenerationKind, () => void>>;
  audioCatalogUnconfigured?: Partial<Record<AudioGenerationKind, boolean>>;
  selectedAudioModels: Record<AudioGenerationKind, string | null>;
  savedAudio: Record<AudioGenerationKind, MediaSettings>;
  imageChips: PersonChipMap;
  audioChips: Record<AudioGenerationKind, PersonChipMap>;
  audioTarget?: TimelineAudioTarget | null;
  clearAudioTarget?: () => void;
  enableAudioCatalogs: () => void;
  setImageChip: (key: string, value: ChipSetting) => void;
  pickAudioModel: (kind: AudioGenerationKind, ref: string) => void;
  setAudioChip: (kind: AudioGenerationKind, key: string, value: ChipSetting) => void;
  setAudioDefault: (kind: AudioGenerationKind, model: StudioMediaModel) => Promise<boolean>;
  generateAudio: (request: StudioAudioRequest) => Promise<boolean>;
}

function summarizeChipPayload(chips: PersonChipMap): {
  params: Record<string, MediaParamValue>;
  setByPerson: string[];
} {
  const params: Record<string, MediaParamValue> = {};
  const setByPerson: string[] = [];
  for (const [key, value] of Object.entries(chips)) {
    if (value !== undefined && value !== 'auto') {
      params[key] = value;
      setByPerson.push(key);
    }
  }
  return { params, setByPerson };
}

const MAX_SCOPED_ENTRIES = 24;
function putBounded<V>(prev: Record<string, V>, key: string, value: V): Record<string, V> {
  const entries = Object.entries(prev).filter(([k]) => k !== key);
  entries.push([key, value]);
  return Object.fromEntries(entries.slice(-MAX_SCOPED_ENTRIES));
}

export function useMediaModelChoice(tab: CanvasWorkspaceTab | null): MediaComposerState {
  const { lifetimeKey, session, view } = useCanvasComposerSession(tab);
  const projectId = tab && isEditorSurface(tab) ? tab.projectId : '';
  const [audioEnabledLifetime, setAudioEnabledLifetime] = useState('');
  const audioOpened = projectId !== '' && audioEnabledLifetime === lifetimeKey;
  const [audioTarget, setAudioTarget] = useState<TimelineAudioTarget | null>(() =>
    projectId ? peekTimelineAudioTarget(projectId) : null,
  );

  useEffect(() => {
    if (!projectId) {
      setAudioTarget(null);
      return;
    }
    const initial = peekTimelineAudioTarget(projectId);
    setAudioTarget(initial);
    if (initial) setAudioEnabledLifetime(lifetimeKey);
    return subscribeTimelineAudioTarget(projectId, (next) => {
      setAudioTarget(next);
      if (next) setAudioEnabledLifetime(lifetimeKey);
    });
  }, [projectId, lifetimeKey]);

  const musicCat = useMediaModelCatalog('music', lifetimeKey, audioOpened);
  const voiceCat = useMediaModelCatalog('voice', lifetimeKey, audioOpened);
  const sfxCat = useMediaModelCatalog('sfx', lifetimeKey, audioOpened);

  const [audioModelsByScope, setAudioModelsByScope] = useState<
    Record<string, Partial<Record<AudioGenerationKind, string>>>
  >({});
  const [chipsByScope, setChipsByScope] = useState<Record<string, KindChipsTable>>({});

  const scopeKey = tab ? `${lifetimeKey}:${tab.projectId || tab.id}` : '';
  const tabAudioModels = (scopeKey && audioModelsByScope[scopeKey]) || {};
  const tabChips = (scopeKey && chipsByScope[scopeKey]) || {};

  const savedAudio: Record<AudioGenerationKind, MediaSettings> = view?.project
    ? {
        music: readMediaSettings(view.project, 'music'),
        voice: readMediaSettings(view.project, 'voice'),
        sfx: readMediaSettings(view.project, 'sfx'),
      }
    : { music: NOTHING, voice: NOTHING, sfx: NOTHING };

  const syncChipsToHost = (kind: MediaCatalogKind, nextChips: PersonChipMap, nextModel?: string | null) => {
    if (!tab || !view?.clientId) return;
    const { params, setByPerson } = summarizeChipPayload(nextChips);
    void studioGenerationChips({
      project_id: tab.projectId, client_id: view.clientId, kind, model: nextModel ?? null, params, set_by_person: setByPerson,
    }).catch(() => {});
  };

  useEffect(() => {
    if (!tab || !view?.clientId || !scopeKey) return;
    const models = audioModelsByScope[scopeKey];
    const chips = chipsByScope[scopeKey];
    if (!models && !chips) return;
    for (const kind of ['image', 'music', 'voice', 'sfx'] as const) {
      const kindChips = chips?.[kind] ?? {};
      const activeModel = kind === 'image' ? null : (models?.[kind] ?? null);
      if (activeModel || Object.keys(kindChips).length > 0) {
        const { params, setByPerson } = summarizeChipPayload(kindChips);
        void studioGenerationChips({
          project_id: tab.projectId, client_id: view.clientId, kind, model: activeModel, params, set_by_person: setByPerson,
        }).catch(() => {});
      }
    }
  }, [tab?.projectId, view?.clientId, scopeKey]);

  const updateChip = (kind: MediaCatalogKind, key: string, value: ChipSetting) => {
    if (!scopeKey) return;
    const nextKind = { ...(tabChips[kind] ?? {}), [key]: value };
    setChipsByScope((prev) => putBounded(prev, scopeKey, { ...prev[scopeKey], [kind]: nextKind }));
    const activeModel = kind === 'music' || kind === 'voice' || kind === 'sfx' ? (tabAudioModels[kind] ?? null) : null;
    syncChipsToHost(kind, nextKind, activeModel);
  };

  return {
    audioCatalogs: { music: musicCat.catalog, voice: voiceCat.catalog, sfx: sfxCat.catalog },
    audioCatalogRetries: {
      ...(musicCat.status === 'error' ? { music: musicCat.retry } : {}),
      ...(voiceCat.status === 'error' ? { voice: voiceCat.retry } : {}),
      ...(sfxCat.status === 'error' ? { sfx: sfxCat.retry } : {}),
    },
    audioCatalogUnconfigured: {
      ...(musicCat.unconfigured ? { music: true } : {}),
      ...(voiceCat.unconfigured ? { voice: true } : {}),
      ...(sfxCat.unconfigured ? { sfx: true } : {}),
    },
    selectedAudioModels: { music: tabAudioModels.music ?? null, voice: tabAudioModels.voice ?? null, sfx: tabAudioModels.sfx ?? null },
    savedAudio,
    imageChips: tabChips.image ?? {},
    audioChips: { music: tabChips.music ?? {}, voice: tabChips.voice ?? {}, sfx: tabChips.sfx ?? {} },
    audioTarget: audioTarget?.projectId === projectId ? audioTarget : null,
    clearAudioTarget: () => { if (projectId) clearTimelineAudioTarget(projectId); setAudioTarget(null); },
    enableAudioCatalogs: () => { if (projectId) setAudioEnabledLifetime(lifetimeKey); },
    setImageChip: (key, value) => updateChip('image', key, value),
    pickAudioModel: (kind, ref) => {
      if (!scopeKey) return;
      const catalog = kind === 'music' ? musicCat.catalog : kind === 'voice' ? voiceCat.catalog : sfxCat.catalog;
      const picked = catalog?.models.find((m) => m.ref === ref);
      const curChips = tabChips[kind] ?? {};
      const prunedChips: Record<string, ChipSetting | undefined> = {};
      if (picked) {
        const concreteOnly: Record<string, MediaParamValue | undefined> = {};
        for (const [k, v] of Object.entries(curChips)) {
          if (v === 'auto' && picked.params[k]) prunedChips[k] = 'auto';
          else if (v !== undefined && v !== 'auto') concreteOnly[k] = v;
        }
        for (const [k, v] of Object.entries(paramsForMediaModel(concreteOnly, picked))) prunedChips[k] = v;
      }
      setAudioModelsByScope((prev) => putBounded(prev, scopeKey, { ...prev[scopeKey], [kind]: ref }));
      setChipsByScope((prev) => putBounded(prev, scopeKey, { ...prev[scopeKey], [kind]: prunedChips }));
      syncChipsToHost(kind, prunedChips, ref);
    },
    setAudioChip: (kind, key, value) => updateChip(kind, key, value),
    setAudioDefault: async (kind, model) => {
      if (!session) return false;
      const cleanParams = paramsForMediaModel(savedAudio[kind].params, model);
      try { return await session.edit({ kind: 'media_settings', mediaKind: kind, model: model.ref, params: cleanParams }); }
      catch { return false; }
    },
    generateAudio: async (request) => {
      if (!projectId || !view?.clientId) return false;
      try { await studioGenerateAudio({ project_id: projectId, client_id: view.clientId, request }); return true; }
      catch { return false; }
    },
  };
}
