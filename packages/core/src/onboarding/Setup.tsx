/**
 * Setup — first-run preference wizard: models → voice → persist. Exec account
 * authentication is owned by the native host; provider keys are server-only.
 */

import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import type { VoxConfig } from '../config.js';
import { saveConfig } from '../config.js';
import type { ModelInfo } from '../providers/Provider.js';
import { listCatalogModels } from '../inference/hostedCompletionProvider.js';
import { ModelPicker } from './ModelPicker.js';
import { VoiceSetup } from './VoiceSetup.js';
import { COLOR, GLYPH } from '../cli/shared/theme.js';

export type SetupStep = 'models' | 'voice' | 'saving' | 'done';
export function nextSetupStep(step: 'models' | 'voice'): SetupStep {
  return step === 'models' ? 'voice' : 'saving';
}

export function Setup({
  cfg,
  onComplete,
}: {
  cfg: VoxConfig;
  onComplete: (cfg: VoxConfig) => void;
}) {
  const [step, setStep] = useState<SetupStep>('models');
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [draft] = useState<VoxConfig>({ ...cfg });

  useEffect(() => {
    setModels(listCatalogModels('anthropic'));
  }, []);

  async function finish(): Promise<void> {
    setStep(nextSetupStep('voice'));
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
            setStep(nextSetupStep('models'));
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
