import { useEffect, useState } from 'react';
import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { readLastChatAgent, useReadyHarnesses } from '../../agents/public.js';
import { planBoardList, type PlanBoardItem } from '../../plans/public.js';
import { getRepositoryHarnessModels } from '../../../platform/tauri/harness/catalog.js';
import { defaultLoopSettings } from '../model/contracts.js';
import type { LoopDraft } from '../model/loop-configuration.js';

export function useLoopConfigurationOptions(draft: LoopDraft, editing: boolean, onUpdate: (patch: Partial<LoopDraft>) => void) {
  const inventory = useReadyHarnesses();
  const eligible = inventory.items.filter((item) => item.supportsLoops === true);
  const settings = draft.settings ?? defaultLoopSettings();
  const [modelAttempt, retryModels] = useState(0);
  const [planAttempt, retryPlans] = useState(0);
  const [models, setModels] = useState<HarnessModel[]>([]);
  const [modelLoading, setModelLoading] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const [plans, setPlans] = useState<PlanBoardItem[]>([]);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  useEffect(() => {
    if (editing || settings.harnessId || eligible.length === 0) return;
    const previous = readLastChatAgent();
    const selected = eligible.find((item) => item.harnessId === previous?.harnessId) ?? eligible[0]!;
    onUpdate({ settings: { ...settings, harnessId: selected.harnessId, modelId: selected.harnessId === previous?.harnessId ? previous.modelId : null } });
  }, [editing, eligible, onUpdate, settings]);
  useEffect(() => {
    let active = true;
    setModels([]); setModelError(null); setModelLoading(false);
    if (!draft.projectId || !settings.harnessId) return;
    setModelLoading(true);
    void getRepositoryHarnessModels(draft.projectId, settings.harnessId).then((result) => {
      if (active) {setModels(result.models); setModelLoading(false);}
    }).catch(() => {if (active) {setModelLoading(false); setModelError("Couldn't load models.");}});
    return () => {active = false;};
  }, [draft.projectId, settings.harnessId, modelAttempt]);
  useEffect(() => {
    let active = true;
    setPlans([]); setPlanError(null); setPlanLoading(false);
    if (!draft.projectId) return;
    setPlanLoading(true);
    void planBoardList(draft.projectId).then((board) => {
      if (active) {setPlans(board.items.filter((item) => item.invalidReason === null).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.folder.localeCompare(right.folder))); setPlanLoading(false);}
    }).catch(() => {if (active) {setPlanLoading(false); setPlanError("Couldn't load plans.");}});
    return () => {active = false;};
  }, [draft.projectId, planAttempt]);
  return {retryModels: () => retryModels((value) => value + 1), retryPlans: () => retryPlans((value) => value + 1), eligible, inventoryStatus: inventory.status, models, modelLoading, modelError, plans, planLoading, planError};
}
