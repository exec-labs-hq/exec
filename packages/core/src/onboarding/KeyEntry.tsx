/**
 * KeyEntry — masked Anthropic API key entry with a live 1-token validation
 * (impl guide §10 step 2). The key is set into the environment so the provider
 * can probe it; persistence to the keychain happens in Setup on success. Never
 * logged or echoed in clear text.
 */

import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { COLOR, GLYPH } from '../cli/shared/theme.js';

export function KeyEntry({ onDone }: { onDone: (key: string) => void }) {
  const [key, setKey] = useState('');
  const [status, setStatus] = useState<'edit' | 'verifying' | 'error'>('edit');

  useInput(async (input, k) => {
    if (status === 'verifying') return;
    if (k.return) {
      if (!key.trim()) return;
      setStatus('verifying');
      process.env.ANTHROPIC_API_KEY = key.trim();
      const { AnthropicProvider } = await import('../providers/anthropic.js');
      const ok = await new AnthropicProvider().validateKey();
      if (ok) onDone(key.trim());
      else {
        setStatus('error');
        setKey('');
      }
      return;
    }
    if (k.backspace || k.delete) {
      setKey((s) => s.slice(0, -1));
      return;
    }
    if (input && !k.ctrl && !k.meta) setKey((s) => s + input);
  });

  return (
    <Box flexDirection="column">
      <Text color={COLOR.accent} bold>
        VOX setup · connect Anthropic
      </Text>
      <Box marginTop={1}>
        <Text>API key </Text>
        <Text color={COLOR.primary}>{'•'.repeat(Math.min(key.length, 40))}</Text>
      </Box>
      {status === 'verifying' && <Text color={COLOR.dim}>verifying key...</Text>}
      {status === 'error' && (
        <Text color={COLOR.warn}>{GLYPH.error} key rejected - check API access</Text>
      )}
      <Text color={COLOR.dim}>stored in your OS keychain · enter verify · esc back</Text>
    </Box>
  );
}
