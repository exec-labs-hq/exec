import { PlanComposer } from '../composer/PlanComposer.js';
import { PlanContentsMenu } from './PlanContentsMenu.js';
import { PlanDocument } from './PlanDocument.js';
import { PlanHeader } from './PlanHeader.js';
import { PlanProposal } from './PlanProposal.js';
import type { PlanEditorController } from '../hooks/usePlanEditorController.js';

export function PlanEditorCanvas({
  controller,
}: {
  controller: PlanEditorController;
}): React.JSX.Element | null {
  const { detail } = controller;
  if (!detail) return null;

  return (
    <>
      <PlanHeader
        plan={detail.plan}
        publish={controller.status.publish}
        draft={controller.document.state}
        hasBinding={!!controller.binding}
        hasOrganization={!!controller.organizationId}
        contentDrift={controller.document.contentDrift}
        planKey={controller.planKey}
        onConfirm={() => void controller.publish.confirm()}
        onRetryIndex={() => void controller.publish.retryIndex()}
        documentMode={controller.documentMode}
        onDocumentModeChange={controller.setDocumentMode}
        canvas={controller.editorRef}
        formattingDisabled={controller.isReadOnly}
        contents={(
          <PlanContentsMenu
            headings={controller.outline.structure.headings}
            activeHeading={controller.outline.activeHeading}
            onSelectHeading={controller.outline.selectHeading}
          />
        )}
        canRun={controller.run.canRun}
        runTooltip={controller.run.runUnavailableReason ?? 'Run this plan'}
        isRunSubmitting={controller.run.isSubmitting}
        onRun={controller.run.show}
      />
      {controller.agent.proposal ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
          <PlanProposal
            current={controller.document.draft}
            proposed={controller.agent.proposal.body}
            isBusy={controller.agent.busy}
            onApply={() => void controller.agent.applyProposal()}
            onDiscard={controller.agent.discardProposal}
          />
        </div>
      ) : (
        <PlanDocument
          planId={controller.planId}
          value={controller.document.draft}
          onChange={controller.document.setDraft}
          onSelectionChange={controller.setAnchor}
          isReadOnly={controller.isReadOnly}
          mode={controller.documentMode}
          editorRef={controller.editorRef}
          previewRef={controller.previewRef}
          onStructureChange={controller.outline.onStructureChange}
          onActiveHeadingChange={controller.outline.onActiveHeadingChange}
          composer={(
            <PlanComposer
              mode={controller.mode}
              onModeChange={controller.changeMode}
              value={controller.composerText}
              onValueChange={(next) => {
                controller.setComposerText(next);
                controller.brainstorm.clearNotice();
              }}
              attachments={controller.composerAttachments}
              onAddAttachments={controller.addAttachments}
              onRemoveAttachment={controller.removePlanAttachment}
              anchor={controller.anchor}
              onClearAnchor={() => controller.setAnchor(null)}
              agents={controller.agent.agents}
              agentSelectionAvailable={!!controller.binding}
              agentSelectionPreparing={false}
              agentSelectionError={controller.repositoryBindingError}
              onRetryAgentSelection={controller.bindRepository}
              selectedAgent={controller.agent.selectedAgent}
              onAgentChange={controller.chooseChatAgent}
              models={controller.agent.models}
              modelsLoading={controller.agent.modelsLoading}
              modelsLoadFailed={controller.agent.modelsLoadFailed}
              onRetryModels={controller.agent.retryModels}
              selectedModel={controller.agent.selectedModel}
              onModelChange={controller.agent.setSelectedModel}
              terminalAgents={controller.terminalAgents}
              terminalAgent={controller.terminal.agent}
              onTerminalAgentChange={controller.terminal.choose}
              isAgentWorking={controller.brainstorm.isWorking}
              recovery={controller.brainstorm.recovery}
              notice={controller.mode === 'brainstorm'
                ? (controller.terminal.error ?? controller.brainstorm.notice)
                : controller.composerText.trim() && !controller.canComment
                  ? controller.commentBlocked
                  : null}
              canSubmit={
                (controller.composerText.trim().length > 0 || controller.composerAttachments.length > 0)
                && !controller.isAgentBusy
                && !controller.run.isSubmitting
                && (controller.mode === 'comment' ? controller.canComment : controller.canBrainstorm)
              }
              submitTooltip={controller.submitTooltip}
              onSubmit={controller.submitComposer}
              onStop={() => void controller.brainstorm.stop()}
              onOpenAgentSettings={() => controller.onNavigate('settings:agents')}
            />
          )}
        />
      )}
    </>
  );
}
