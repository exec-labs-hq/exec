/**
 * Setup — first-run onboarding wizard (impl guide §10): key → models → voice →
 * persist. Secrets go to the keychain (secrets.ts); prefs to ~/.vox/config.json
 * (config.ts). Calls onComplete with the finalized config when done.
 */

import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import type { VoxConfig } from '../config.js';
import { saveConfig } from '../config.js';
import { setSecret, SECRET } from '../secrets.js';
import type { ModelInfo } from '../providers/Provider.js';
import { KeyEntry } from './KeyEntry.js';
import { ModelPicker } from './ModelPicker.js';
import { VoiceSetup } from './VoiceSetup.js';
import { COLOR, GLYPH } from '../cli/shared/theme.js';

type Step = 'models' | 'key' | 'voice' | 'saving' | 'done';

export function Setup({
  cfg,
  onComplete,
}: {
  cfg: VoxConfig;
  onComplete: (cfg: VoxConfig) => void;
}) {
  const [step, setStep] = useState<Step>('models');
  const [key, setKey] = useState('');
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [draft] = useState<VoxConfig>({ ...cfg });

  useEffect(() => {
    void (async () => {
      const { AnthropicProvider } = await import('../providers/anthropic.js');
      setModels(await new AnthropicProvider().listModels());
    })();
  }, []);

  async function finish(): Promise<void> {
    setStep('saving');
    await setSecret(SECRET.anthropic, key);
    saveConfig(draft);
    setStep('done');
    onComplete(draft);
  }

  if (step === 'models')
    return (
      <Frame>
        <ModelPicker
          models={models}
          onDone={(sel) => {
            draft.brainModel = sel.brainModel;
            draft.narrationModel = sel.narrationModel;
            setStep('key');
          }}
        />
      </Frame>
    );

  if (step === 'key')
    return (
      <Frame>
        <KeyEntry
          onDone={(k) => {
            setKey(k);
            setStep('voice');
          }}
        />
      </Frame>
    );

  if (step === 'voice')
    return (
      <Frame>
        <VoiceSetup
          stt={draft.stt}
          tts={draft.tts}
          onDone={(sel) => {
            draft.voice = sel.voice;
            void finish();
          }}
        />
      </Frame>
    );

  return (
    <Frame>
      <Text color={COLOR.accent} bold>
        {GLYPH.brand} {step === 'saving' ? 'saving…' : 'ready — tap [space] to talk'}
      </Text>
    </Frame>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <Box flexDirection="column" paddingX={1} borderStyle="round" borderColor={COLOR.border}>
      {children}
    </Box>
  );
}
