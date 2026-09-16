import { useState } from 'react';
import { useUser } from '@clerk/react';

import type { PlanDetail } from '../../model/contracts.js';
import { usePlanAgentCatalog } from './usePlanAgentCatalog.js';
import { usePlanAgentProposal } from './usePlanAgentProposal.js';
import { usePlanAgentReviewRefresh } from './usePlanAgentReviewRefresh.js';
import type { AIActivity, AIProposal, PlanAgent } from '../model/plan-agent.js';
import type { CanvasApi } from '../../../workspace/documents/canvas/public.js';
import type { PlanWorktreeBinding } from '../../model/runtime.js';
import type { PlanDocument } from './usePlanDocument.js';
import type { PlanStatusSlot } from '../model/plan-status.js';

export type { AIActivity, AIProposal, PlanAgent } from '../model/plan-agent.js';

/** Composes the plan agent's durable review refresh, catalog, and mediated proposal lifecycle. */
export function usePlanAgent({
  binding,
  detail,
  document,
  editorRef,
  organizationId: _organizationId,
  reload,
  setDetail: _setDetail,
  status,
}: {
  organizationId: string | null;
  detail: PlanDetail | null;
  setDetail: (next: PlanDetail) => void;
  binding: PlanWorktreeBinding | null;
  document: PlanDocument;
  status: PlanStatusSlot;
  reload: () => Promise<void>;
  editorRef: React.RefObject<CanvasApi | null>;
}): PlanAgent {
  const { user } = useUser();
  const isOwner = !!detail && detail.plan.ownerUserId === user?.id;
  usePlanAgentReviewRefresh({ detail, isOwner, reload });
  const catalog = usePlanAgentCatalog({ binding, detail, isOwner });
  const [activity, setActivity] = useState<AIActivity>('idle');
  const [proposal, setProposal] = useState<AIProposal | null>(null);
  const { setPublish, reportError } = status;
  const proposalActions = usePlanAgentProposal({
    agents: catalog.agents,
    binding,
    detail,
    document,
    editorRef,
    proposal,
    reportError,
    selectedAgent: catalog.selectedAgent,
    selectedModel: catalog.selectedModel,
    setActivity,
    setProposal,
    setPublish,
  });
  return {
    ...catalog,
    activity,
    busy: activity !== 'idle',
    proposal,
    presentProposal: (body, baseDigest) =>
      setProposal({ body, baseDigest, harnessId: catalog.selectedAgent, modelId: catalog.selectedModel }),
    discardProposal: () => setProposal(null),
    ...proposalActions,
  };
}
