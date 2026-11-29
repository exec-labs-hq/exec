import { useEffect, useState } from 'react';
import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { readLastChatAgent, useReadyHarnesses } from '../../agents/public.js';
import { planBoardList, type PlanBoardItem } from '../../plans/public.js';
import { getRepositoryHarnessModels } from '../../../platform/tauri/harness/catalog.js';
import { extractHostIdFromId, LOCAL_HOST_ID } from '../../../platform/tauri/hosts.js';
import { defaultLoopSettings } from '../model/contracts.js';
import type { LoopDraft } from '../model/loop-configuration.js';

export function useLoopConfigurationOptions(
  draft: LoopDraft,
  editing: boolean,
  onUpdate: (patch: Partial<LoopDraft>) => void,
  hostOffline = false,
  hostId = draft.hostId ?? extractHostIdFromId(draft.projectId),
) {
  const inventory = useReadyHarnesses(hostId, !hostOffline);
  const eligible = inventory.items.filter((item) => item.supportsLoops === true);
  const settings = draft.settings ?? defaultLoopSettings();
  const [modelAttempt, retryModels] = useState(0);
  const [planAttempt, retryPlans] = useState(0);
  const [modelResult, setModelResult] = useState<{ key: string; models: HarnessModel[]; error: string | null } | null>(null);
  const harnessReady = eligible.some((item) => item.harnessId === settings.harnessId);
  const modelKey = draft.projectId && settings.harnessId && !hostOffline && (hostId === LOCAL_HOST_ID || harnessReady)
    ? JSON.stringify([hostId, draft.projectId, settings.harnessId, modelAttempt])
    : null;
  const currentModels = modelResult?.key === modelKey ? modelResult : null;
  const [plans, setPlans] = useState<PlanBoardItem[]>([]);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  useEffect(() => {
    if (editing || settings.harnessId || eligible.length === 0) return;
    const previous = hostId === LOCAL_HOST_ID ? readLastChatAgent() : null;
    const selected = eligible.find((item) => item.harnessId === previous?.harnessId) ?? eligible[0]!;
    onUpdate({ settings: { ...settings, harnessId: selected.harnessId, modelId: selected.harnessId === previous?.harnessId ? previous.modelId : null } });
  }, [editing, eligible, hostId, onUpdate, settings]);
  useEffect(() => {
    setModelResult(null);
    if (!modelKey || !settings.harnessId) return;
    let active = true;
    void getRepositoryHarnessModels(draft.projectId, settings.harnessId, hostId).then((result) => {
      if (active) setModelResult({ key: modelKey, models: result.models, error: null });
    }).catch(() => {
      if (active) setModelResult({ key: modelKey, models: [], error: "Couldn't load models." });
    });
    return () => { active = false; };
  }, [draft.projectId, hostId, modelKey, settings.harnessId]);
  useEffect(() => {
    let active = true;
    setPlans([]); setPlanError(null); setPlanLoading(false);
    if (!draft.projectId || hostOffline) return;
    setPlanLoading(true);
    void planBoardList(draft.projectId).then((board) => {
      if (active) {setPlans(board.items.filter((item) => item.invalidReason === null).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.folder.localeCompare(right.folder))); setPlanLoading(false);}
    }).catch(() => {if (active) {setPlanLoading(false); setPlanError("Couldn't load plans.");}});
    return () => {active = false;};
  }, [draft.projectId, hostOffline, planAttempt]);
  return {
    retryModels: () => retryModels((value) => value + 1),
    retryPlans: () => retryPlans((value) => value + 1),
    eligible,
    inventoryStatus: inventory.status,
    models: currentModels?.models ?? [],
    modelLoading: modelKey !== null && currentModels === null,
    modelError: currentModels?.error ?? null,
    plans,
    planLoading,
    planError,
  };
}
