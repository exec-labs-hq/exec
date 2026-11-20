import { createOrigin, createProjectDoc } from '@exec-studio/sync';
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import type { StudioMediaModel } from '../../../platform/tauri/studio/media-models.js';
import { canvasChatContext } from '../composer/model/chat-context.js';
import {
  paramsForMediaModel,
  readMediaSettings,
  resolveEffectiveParams,
} from '../composer/model/media-settings.js';

const LYRIA_PRO: StudioMediaModel = {
  ref: 'openrouter:google/lyria-3-pro-preview',
  name: 'Lyria 3 Pro',
  maker: 'google',
  kind: 'music',
  featured: true,
  rank: 1,
  blurb: 'Full-length music tracks',
  modes: [],
  maxRefs: 0,
  params: {
    length_s: { type: 'range', values: [], default: '60', min: 5, max: 180 },
    instrumental: { type: 'boolean', values: [], default: 'true' },
  },
  priceByResolution: {},
  priceEstimate: 'estimated',
  rateUsd: '0.08',
  rateUnit: 'request',
};

const LYRIA_CLIP: StudioMediaModel = {
  ...LYRIA_PRO,
  ref: 'openrouter:google/lyria-3-clip-preview',
  name: 'Lyria 3 Clip',
  params: {
    length_s: { type: 'range', values: [], default: '30', min: 30, max: 30 },
    instrumental: { type: 'boolean', values: [], default: 'true' },
  },
};

const VOICE_A: StudioMediaModel = {
  ref: 'openrouter:google/gemini-3.8-flash-tts',
  name: 'Gemini Flash TTS',
  maker: 'google',
  kind: 'voice',
  featured: true,
  rank: 1,
  blurb: 'Expressive speech',
  modes: [],
  maxRefs: 3,
  params: {
    voice: { type: 'enum', values: ['Kore', 'Puck', 'Aoede'], default: 'Kore' },
    speed: { type: 'range', values: [], default: '1', min: 0.5, max: 2 },
    instructions: { type: 'text', values: [], default: null },
  },
  priceByResolution: {},
  priceEstimate: 'estimated',
};

const VOICE_B: StudioMediaModel = {
  ...VOICE_A,
  ref: 'openrouter:openai/gpt-audio-mini',
  name: 'GPT Audio Mini',
  maker: 'openai',
  params: {
    voice: { type: 'enum', values: ['alloy', 'verse'], default: 'alloy' },
    speed: { type: 'range', values: [], default: '1', min: 0.5, max: 2 },
  },
};

describe('per-kind media settings and 4-level option precedence (SL10)', () => {
  it('enforces the 4-level precedence table across person and agent runs including Auto', () => {
    // 1. Person chip set to concrete value beats agent, saved, and default for both actors.
    const pinnedByPerson = resolveEffectiveParams({
      model: LYRIA_PRO,
      personChips: { length_s: 45, instrumental: false },
      agentParams: { length_s: 90, instrumental: true },
      savedParams: { length_s: 120, instrumental: true },
      actor: 'agent',
    });
    expect(pinnedByPerson.params).toEqual({ length_s: 45, instrumental: false });
    expect(pinnedByPerson.setByPerson).toEqual(['length_s', 'instrumental']);

    // 2. Person chip set to 'auto': agent run uses agent value -> saved -> default; person run uses model default.
    const autoForAgent = resolveEffectiveParams({
      model: LYRIA_PRO,
      personChips: { length_s: 'auto', instrumental: 'auto' },
      agentParams: { length_s: 30 },
      savedParams: { length_s: 90, instrumental: false },
      actor: 'agent',
    });
    expect(autoForAgent.params).toEqual({ length_s: 30, instrumental: false });
    expect(autoForAgent.setByPerson).toEqual([]);

    const autoForPerson = resolveEffectiveParams({
      model: LYRIA_PRO,
      personChips: { length_s: 'auto', instrumental: 'auto' },
      savedParams: { length_s: 90, instrumental: false },
      actor: 'person',
    });
    expect(autoForPerson.params).toEqual({ length_s: 60, instrumental: true });
    expect(autoForPerson.setByPerson).toEqual([]);

    // 3. Untouched chip (undefined): falls through agent -> saved -> model default.
    const untouchedPerson = resolveEffectiveParams({
      model: VOICE_A,
      personChips: {},
      savedParams: { voice: 'Aoede' },
      actor: 'person',
    });
    expect(untouchedPerson.params).toEqual({ voice: 'Aoede', speed: 1 });
  });

  it('drops unsupported parameter values when switching models without inventing substitutes', () => {
    expect(paramsForMediaModel({ length_s: 90, instrumental: false }, LYRIA_CLIP)).toEqual({
      instrumental: false,
    });
    expect(paramsForMediaModel({ length_s: 30, instrumental: false }, LYRIA_CLIP)).toEqual({
      length_s: 30,
      instrumental: false,
    });
    expect(
      paramsForMediaModel({ voice: 'Kore', speed: 1.25, instructions: 'Calm' }, VOICE_B),
    ).toEqual({
      speed: 1.25,
    });
  });

  it('reads legacy flat image-only project settings as models.image without mutating the Y.Doc', () => {
    const project = createProjectDoc({ id: 'cp_legacy', title: 'Legacy Canvas' });
    project.doc.transact(() => {
      project.settings.delete('models');
      project.settings.set('model', 'openrouter:legacy/image-model');
      project.settings.set('params', { resolution: '2K', aspect_ratio: '16:9' });
    }, createOrigin({ actor: 'system:test', label: 'legacy' }));
    const before = Buffer.from(Y.encodeStateAsUpdate(project.doc)).toString('base64');

    expect(readMediaSettings(project, 'image')).toEqual({
      model: 'openrouter:legacy/image-model',
      params: { resolution: '2K', aspect_ratio: '16:9' },
    });
    expect(readMediaSettings(project, 'music')).toEqual({ model: null, params: {} });
    expect(Buffer.from(Y.encodeStateAsUpdate(project.doc)).toString('base64')).toBe(before);
  });

  it('includes per-kind set chips vs Auto in canvasChatContext', () => {
    const item = canvasChatContext({
      title: 'Launch Reel',
      projectId: 'cp_reel',
      draft: false,
      snapshot: null,
      generateModel: 'openrouter:google/gemini-3-pro-image',
      generateModelLabel: 'Gemini 3 Pro Image',
      audioModels: {
        music: {
          ref: LYRIA_PRO.ref,
          label: LYRIA_PRO.name,
          setChips: { instrumental: true },
          autoKeys: ['length_s'],
        },
        voice: {
          ref: VOICE_A.ref,
          label: VOICE_A.name,
          setChips: { voice: 'Kore' },
          autoKeys: ['speed'],
        },
      },
    });
    expect(item.text).toContain('Lyria 3 Pro');
    expect(item.text).toContain('instrumental=true');
    expect(item.text).toContain('Gemini Flash TTS');
    expect(item.text).toContain('voice=Kore');
  });
});
