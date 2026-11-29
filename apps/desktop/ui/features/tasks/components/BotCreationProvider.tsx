import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import type { PersonalBotIdentity } from '../../../platform/tauri/harness/personal-identity.js';
import { useBotFallbackAgent } from '../runtime/useBotFallbackAgent.js';
import { usePersonalBotCreation, type BotCreationOrigin, type BotCreationAgent, type BotCreationEffort } from '../runtime/usePersonalBotCreation.js';
import { CreateBotDialog } from './CreateBotDialog.js';
import { BotCreationEnginePicker } from './BotCreationEnginePicker.js';

type OpenCreation = (origin?: BotCreationOrigin, selection?: { agent: BotCreationAgent | null }) => void;
const BotCreationContext = createContext<OpenCreation | null>(null);

/** One account-scoped setup flow, shared by the sidebar, prompt box and Voice. */
export function BotCreationProvider({ accountId, agent, onCreated, children }: {
  accountId: string | null;
  agent: { harnessId: string; modelId: string | null } | null;
  onCreated: (identity: PersonalBotIdentity, origin: BotCreationOrigin) => void;
  children: ReactNode;
}): React.JSX.Element {
  const { items, fallback } = useBotFallbackAgent();
  const creation = usePersonalBotCreation({ accountId, agent: agent ?? fallback, onCreated });
  const engineKey = JSON.stringify([accountId, creation.setupId, creation.agent]);
  const [engineStatus, setEngineStatus] = useState<{ key: string; ready: boolean; preference: BotCreationEffort | null } | null>(null);
  const onEngineReady = useCallback((ready: boolean, preference: BotCreationEffort | null) => {
    setEngineStatus({ key: engineKey, ready, preference });
  }, [engineKey]);
  const currentEngine = engineStatus?.key === engineKey ? engineStatus : null;
  const open = useCallback<OpenCreation>((origin, selection) => {
    if (creation.open(origin, selection)) setEngineStatus(null);
  }, [creation.open]);
  return (
    <BotCreationContext.Provider value={open}>
      {children}
      {creation.draft && <CreateBotDialog key={creation.setupId} open draft={creation.draft} saving={creation.saving}
        canCreate={Boolean(creation.agent && currentEngine?.ready)}
        engineField={<BotCreationEnginePicker accountId={accountId} inventory={items}
          value={creation.agent} disabled={creation.saving} onChange={creation.setAgent} onReadyChange={onEngineReady} />}
        error={creation.error} onChange={creation.setDraft}
        onCreate={() => { if (currentEngine?.ready) void creation.create(currentEngine.preference); }} onClose={creation.close} />}
    </BotCreationContext.Provider>
  );
}

export function useBotCreation(): OpenCreation | null { return useContext(BotCreationContext); }
