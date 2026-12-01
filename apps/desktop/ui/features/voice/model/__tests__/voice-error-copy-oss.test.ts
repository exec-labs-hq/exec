import { describe, expect, it } from 'vitest';

import { pillErrorSummary, resolvePillCallError, VOICE_NOT_CONFIGURED_MESSAGE } from '../voice-error-copy.js';

describe('the self-hosted "voice not configured" pill is chosen by typed kind only', () => {
  it('opens Settings calmly for the typed kind', () => {
    expect(pillErrorSummary('anything at all', 'voice_not_configured')).toMatchObject({
      headline: 'Voice not configured',
      actionLabel: 'Open Settings',
      opensSettings: true,
      calm: true,
    });
  });

  it.each([
    'Voice has not been configured yet. Add your Gemini API key in Settings.',
    'The Gemini API key is missing for this workspace.',
    'Your organization has not been configured for voice.',
    'GEMINI API KEY rejected',
  ])('never treats a cloud message as a setup prompt: %s', (message) => {
    for (const kind of [undefined, null, 'voice_admission_failed', 'voice_end_failed', 'microphone_permission']) {
      const summary = pillErrorSummary(message, kind);
      expect(summary.opensSettings, `${kind}`).not.toBe(true);
      expect(summary.headline).not.toBe('Voice not configured');
    }
  });

  it('keeps the other classifications for ordinary failures', () => {
    expect(pillErrorSummary('No internet connection.', null).headline).toBe('No internet');
    expect(pillErrorSummary('Microphone access is off.', 'microphone_permission').opensPermissions).toBe(true);
  });

  it('resolvePillCallError keeps the typed kind and supplies the canonical copy when the message is empty', () => {
    expect(resolvePillCallError({ kind: 'voice_not_configured', message: '  ', transient: true }, 'idle', false)).toEqual({
      kind: 'voice_not_configured',
      message: VOICE_NOT_CONFIGURED_MESSAGE,
      transient: true,
    });
    expect(resolvePillCallError({ message: 'Gemini API key is wrong' }, 'idle', false)).toBeNull();
  });
});
