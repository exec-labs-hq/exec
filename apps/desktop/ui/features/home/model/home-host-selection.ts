import { useSyncExternalStore } from 'react';

import {
  LOCAL_HOST_ID,
  extractHostIdFromId,
  isRemoteHostId,
} from '../../../entities/ssh-host/public.js';

let currentHomeHostId: string = LOCAL_HOST_ID;
const listeners = new Set<() => void>();

export function getSharedHomeHostId(): string {
  return currentHomeHostId;
}

export function setSharedHomeHostId(hostId: string): void {
  const normalized = isRemoteHostId(hostId) ? hostId : LOCAL_HOST_ID;
  if (normalized === currentHomeHostId) return;
  currentHomeHostId = normalized;
  for (const listener of listeners) listener();
}

export function resetSharedHomeHostId(): void {
  setSharedHomeHostId(LOCAL_HOST_ID);
}

function subscribeHomeHostId(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSharedHomeHostId(): string {
  return useSyncExternalStore(subscribeHomeHostId, getSharedHomeHostId, getSharedHomeHostId);
}

export function repositoryHostId(repository: { id: string; path?: string }): string {
  const fromId = extractHostIdFromId(repository.id);
  if (fromId !== LOCAL_HOST_ID) return fromId;
  return repository.path ? extractHostIdFromId(repository.path) : LOCAL_HOST_ID;
}

export function filterRepositoriesByHost<T extends { id: string; path?: string }>(
  repositories: readonly T[],
  hostId: string,
): T[] {
  const target = isRemoteHostId(hostId) ? hostId : LOCAL_HOST_ID;
  return repositories.filter((repository) => repositoryHostId(repository) === target);
}

export function resolveSelectedRepositoryForHost(
  selectedRepositoryId: string | null,
  repositories: readonly { id: string; path?: string }[],
  hostId: string,
): string | null {
  if (!selectedRepositoryId) return null;
  const target = isRemoteHostId(hostId) ? hostId : LOCAL_HOST_ID;
  const match = repositories.find((repository) => repository.id === selectedRepositoryId);
  if (!match) return null;
  return repositoryHostId(match) === target ? selectedRepositoryId : null;
}
