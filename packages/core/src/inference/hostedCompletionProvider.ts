import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { ChatRequest, ModelInfo, Provider, ProviderEvent } from '../providers/Provider.js';
import { HostedInferenceClient } from './client.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export function listCatalogModels(id: 'anthropic' | 'openai'): ModelInfo[] {
  try {
    const catalog = JSON.parse(readFileSync(join(HERE, '../providers/models.json'), 'utf8'));
    return (catalog.providers?.[id]?.models ?? []) as ModelInfo[];
  } catch {
    return [];
  }
}
export class HostedCompletionProvider implements Provider {
  constructor(
    readonly id: 'anthropic' | 'openai',
    private readonly client: HostedInferenceClient,
  ) {}
  async listModels(): Promise<ModelInfo[]> {
    return listCatalogModels(this.id);
  }
  validateKey(): Promise<boolean> {
    return this.client.validate();
  }
  stream(req: ChatRequest): AsyncIterable<ProviderEvent> {
    return this.client.completion(this.id, req);
  }
}
