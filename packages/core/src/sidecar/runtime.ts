import type { EngineClient } from '../audio/engineClient.js';
import type { VoxConfig } from '../config.js';
import type { HostedInferenceClient } from '../inference/client.js';
import type { MemoryClient } from '../memory/MemoryClient.js';
import type { VoxmClient } from '../memory/voxmClient.js';
import type { Provider } from '../providers/Provider.js';
import type { DialogueController } from '../voice/dialogue.js';

export interface CoreRuntimeInit {
  config: VoxConfig;
  engine: EngineClient;
  voice: DialogueController;
  inference: HostedInferenceClient;
  memory?: MemoryClient;
  memoryEngine?: VoxmClient;
  providers: Provider[];
}

/** Process-wide dependencies built once and shared by all thread sessions.
 * Conversation kernels, snapshots, and history deliberately do not live here. */
export class CoreRuntime {
  readonly config: VoxConfig;
  readonly engine: EngineClient;
  readonly voice: DialogueController;
  readonly inference: HostedInferenceClient;
  readonly memory: MemoryClient | undefined;
  readonly memoryEngine: VoxmClient | undefined;
  readonly providers: Provider[];

  constructor(init: CoreRuntimeInit) {
    this.config = init.config;
    this.engine = init.engine;
    this.voice = init.voice;
    this.inference = init.inference;
    this.memory = init.memory;
    this.memoryEngine = init.memoryEngine;
    this.providers = init.providers;
  }
}
