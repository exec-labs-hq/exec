import { describe, expect, test } from 'vitest';
import { validateCommandResponse } from '../dto-validators.js';
import { validateEventPayload } from '../event-map.js';
import { PlaywrightTauriHost } from '../../host/tauri-host.js';

const VALID_JPEG = '/9j/2Q==';
const OVERSIZED_JPEG = `${Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff]),
  Buffer.alloc(48_010, 0x41),
  Buffer.from([0xff, 0xd9]),
]).toString('base64')}`;

describe('Voice onboarding, permissions, settings, and event contracts', () => {
  test('permission_status includes inputMonitoring and validator rejects incomplete snapshots', async () => {
    const host = new PlaywrightTauriHost();
    try {
      const snapshot = await host.invoke('console', 'permission_status');
      expect(snapshot).toEqual({
        platform: 'macos',
        accessibility: 'granted',
        screenRecording: 'granted',
        microphone: 'granted',
        inputMonitoring: 'granted',
      });
    } finally {
      await host.dispose();
    }
    expect(() => validateCommandResponse('permission_status', {
      platform: 'macos',
      accessibility: 'granted',
      screenRecording: 'granted',
      microphone: 'granted',
    })).toThrow(/inputMonitoring/);
  });

  test('voice_settings_get defaults screenTool to pencil and voice_settings_set validates preferences', async () => {
    const host = new PlaywrightTauriHost();
    try {
      const initial = await host.invoke('console', 'voice_settings_get') as {
        preferences: Record<string, unknown>;
        active: boolean;
      };
      expect(initial.preferences.screenTool).toBe('pencil');
      expect(initial.active).toBe(true);

      const updated = await host.invoke('console', 'voice_settings_set', {
        preferences: { ...initial.preferences, screenTool: 'area', dictationLanguage: 'pt-BR' },
      }) as { preferences: Record<string, unknown> };
      expect(updated.preferences.screenTool).toBe('area');
      const reloaded = await host.invoke('console', 'voice_settings_get') as { preferences: Record<string, unknown> };
      expect(reloaded.preferences.screenTool).toBe('area');

      await expect(host.invoke('console', 'voice_settings_set', {
        preferences: { ...initial.preferences, voice: 'UnknownVoice' },
      })).rejects.toMatchObject({ code: 'invalid_arguments' });
      await expect(host.invoke('console', 'voice_settings_set', {
        preferences: { ...initial.preferences, dictationLanguage: 'not_bcp47!' },
      })).rejects.toMatchObject({ code: 'invalid_arguments' });
      await expect(host.invoke('console', 'voice_settings_set', {
        preferences: { ...initial.preferences, screenTool: 'lasso' },
      })).rejects.toMatchObject({ code: 'invalid_arguments' });
      await expect(host.invoke('console', 'voice_settings_set', {
        preferences: { ...initial.preferences, talkKeys: 'left_control', dictateKey: 'left_control' },
      })).rejects.toMatchObject({ code: 'invalid_arguments' });
    } finally {
      await host.dispose();
    }

    expect(() => validateCommandResponse('voice_settings_get', {
      preferences: {
        enabled: true, talkKeys: 'left_option', screenTool: 'lasso', voice: null,
        spokenReplies: true, wakeWord: false, dictation: true, dictateKey: 'left_control',
        dictationLanguage: null, dictationSounds: true,
      },
      active: true,
      voices: ['Puck'],
      wakeStatus: 'off',
    })).toThrow(/screenTool/);
  });

  test('onboarding gestures enforce voiceKeysPause.paused and exact OnboardingGestureResult shapes', async () => {
    const host = new PlaywrightTauriHost();
    try {
      await host.invoke('console', 'voice_keys_pause', { paused: false, lease: 1 });
      expect(await host.invoke('console', 'onboarding_dictation_gesture', { gesture: 'down' })).toEqual({
        accepted: false,
        reason: 'not_onboarding',
      });
      expect(await host.invoke('console', 'onboarding_voice_gesture', { gesture: 'ptt_down' })).toEqual({
        accepted: false,
        reason: 'not_onboarding',
      });
      expect(await host.invoke('console', 'onboarding_voice_gesture', {
        gesture: 'screen_context',
        screen_image: VALID_JPEG,
      })).toEqual({
        accepted: false,
        reason: 'not_onboarding',
      });
    } finally {
      await host.dispose();
    }

    expect(() => validateCommandResponse('onboarding_voice_gesture', {
      accepted: true,
      screenContextShared: false,
    })).toThrow(/screenContextShared/);
    expect(() => validateCommandResponse('onboarding_dictation_gesture', {
      accepted: false,
    })).toThrow(/reason/);
  });

  test('onboarding_voice_gesture mirrors Rust state transitions, JPEG bounds, and mode: null on PTT replies', async () => {
    const host = new PlaywrightTauriHost({ onboardingCompleted: false });
    const events: Array<{ event: string; payload: unknown }> = [];
    const origEmit = host.emit.bind(host);
    host.emit = async (event: string, payload: unknown) => {
      events.push({ event, payload });
      return origEmit(event, payload);
    };

    try {
      expect(OVERSIZED_JPEG.length).toBeGreaterThan(64_000);
      expect(await host.invoke('console', 'onboarding_voice_gesture', {
        gesture: 'screen_context',
        screen_image: VALID_JPEG,
      })).toEqual({ accepted: false, reason: 'unavailable' });

      expect(await host.invoke('console', 'onboarding_voice_gesture', { gesture: 'ptt_down' })).toEqual({ accepted: true });
      expect(await host.invoke('console', 'onboarding_voice_gesture', {
        gesture: 'screen_context',
        screen_image: VALID_JPEG,
      })).toEqual({ accepted: false, reason: 'unavailable' });

      events.length = 0;
      const pttReply = await host.invoke('console', 'onboarding_voice_gesture', { gesture: 'ptt_up' });
      expect(pttReply).toEqual({ accepted: true });
      expect(Object.hasOwn(pttReply as object, 'screenContextShared')).toBe(false);

      const pttStates = events.filter((e) => e.event === 'state:changed').map((e) => e.payload);
      expect(pttStates).toEqual([
        { state: 'speaking', mode: null, session_id: 'onboarding-voice' },
        { state: 'on_call', mode: null, session_id: 'onboarding-voice' },
      ]);

      expect(await host.invoke('console', 'onboarding_voice_gesture', { gesture: 'ptt_down' })).toEqual({ accepted: true });
      expect(await host.invoke('console', 'onboarding_voice_gesture', {
        gesture: 'ptt_up',
        screen_image: OVERSIZED_JPEG,
      })).toEqual({ accepted: false, reason: 'unavailable' });

      expect(await host.invoke('console', 'onboarding_voice_gesture', { gesture: 'ptt_down' })).toEqual({ accepted: true });
      expect(await host.invoke('console', 'onboarding_voice_gesture', {
        gesture: 'ptt_up',
        screen_image: VALID_JPEG,
      })).toEqual({ accepted: true, screenContextShared: true });

      events.length = 0;
      expect(await host.invoke('console', 'onboarding_voice_gesture', { gesture: 'handsfree_lock' })).toEqual({
        accepted: true,
      });
      expect(events).toEqual([
        {
          event: 'state:changed',
          payload: { state: 'handsfree_locked', mode: 'hands_free', session_id: 'onboarding-voice' },
        },
      ]);

      for (const bad of ['not a jpeg', '/9j/', OVERSIZED_JPEG]) {
        expect(await host.invoke('console', 'onboarding_voice_gesture', {
          gesture: 'screen_context',
          screen_image: bad,
        })).toEqual({ accepted: false, reason: 'unavailable' });
      }
      expect(await host.invoke('console', 'onboarding_voice_gesture', {
        gesture: 'screen_context',
        screen_image: VALID_JPEG,
      })).toEqual({ accepted: true, screenContextShared: true });
    } finally {
      await host.dispose();
    }
  });

  test('state:changed rejects push_to_talk on speaking/on_call and voice:transcript validates drawing', () => {
    expect(() => validateEventPayload('state:changed', {
      state: 'ptt_arming', mode: 'push_to_talk', session_id: 's1',
    })).not.toThrow();
    expect(() => validateEventPayload('state:changed', {
      state: 'speaking', mode: null, session_id: 's1',
    })).not.toThrow();
    expect(() => validateEventPayload('state:changed', {
      state: 'speaking', mode: 'hands_free', session_id: 's1',
    })).not.toThrow();
    expect(() => validateEventPayload('state:changed', {
      state: 'speaking', mode: 'push_to_talk', session_id: 's1',
    })).toThrow(/mode/);
    expect(() => validateEventPayload('state:changed', {
      state: 'on_call', mode: 'push_to_talk', session_id: 's1',
    })).toThrow(/mode/);

    const baseTranscript = { messageId: 'm1', text: 'Explain this metric', createdAt: 100 };
    expect(() => validateEventPayload('voice:transcript', {
      ...baseTranscript,
      drawing: null,
    })).not.toThrow();
    expect(() => validateEventPayload('voice:transcript', {
      ...baseTranscript,
      conversationId: 'c1',
      delegationId: 'd1',
      drawing: {
        path: '/workspace/overlay-drawings/drawing-1.jpg',
        app: 'Exec',
        window: 'Checkout performance',
        display: 'display 1 of 1',
        tool: 'area',
      },
    })).not.toThrow();
    expect(() => validateEventPayload('voice:transcript', {
      ...baseTranscript,
      drawing: {
        path: '/workspace/overlay-drawings/drawing-1.jpg',
        app: 'Exec',
        window: 'Checkout performance',
        display: 'display 1 of 1',
        tool: 'lasso',
      },
    })).toThrow(/tool/);
  });
});
