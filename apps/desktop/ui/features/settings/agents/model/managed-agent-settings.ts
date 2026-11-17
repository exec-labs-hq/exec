import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { HarnessConnectionCheck } from '../../../../platform/tauri/harness/configuration.js';

export interface ManagedAgentSettings {
  inventory: HarnessInventoryItem[];
  selected: HarnessInventoryItem | null;
  visibleInventory: HarnessInventoryItem[];
  loading: boolean;
  error: string | null;
  filter: string;
  editingExecutable: string | null;
  executablePath: string;
  editingApiKey: string | null;
  apiKey: string;
  savingTarget: string | null;
  savingEnablement: boolean;
  verifying: boolean;
  signingInHarness: string | null;
  installingHarness: string | null;
  startingInstall: boolean;
  connectionChecks: Readonly<Record<string, HarnessConnectionCheck>>;
  setFilter: (value: string) => void;
  setExecutablePath: (value: string) => void;
  setApiKey: (value: string) => void;
  refresh: () => Promise<void>;
  selectAgent: (harnessId: string | null) => void;
  updateEnablement: (enabled: boolean) => Promise<void>;
  verifyConnection: (enableOnSuccess?: boolean) => Promise<void>;
  openConfiguration: (targetId: string) => Promise<void>;
  saveExecutable: (targetId: string, useSystemPath?: boolean) => Promise<void>;
  saveApiKey: (targetId: string, remove?: boolean) => Promise<void>;
  startSignIn: (targetId: string) => Promise<void>;
  dismissSignIn: () => void;
  installAgent: () => Promise<void>;
  recheckInstall: () => void;
  dismissInstall: () => void;
  toggleExecutable: (targetId: string) => void;
  toggleApiKey: (targetId: string) => void;
}
