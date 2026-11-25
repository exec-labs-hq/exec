import { useState } from 'react';

import { ErrorNotice } from '../../../../../components/ErrorNotice.js';
import { errorMessage } from '../../../../../platform/tauri/operations.js';
import { useExpandableComposer } from '../../../../conversations/composer/expandable/public.js';
import { useHarnessSelection } from '../../../../conversations/composer/selection/public.js';
import { showsPromptDestinationPicker } from '../../../../conversations/public.js';
import { DocumentComposerHeader } from './components/DocumentComposerHeader.js';
import { DocumentComposerInput } from './components/DocumentComposerInput.js';
import { DocumentComposerRecovery } from './components/DocumentComposerRecovery.js';
import { useElapsed } from './hooks/useElapsed.js';
import type {
  DocumentComposerPickerKind,
  MarkdownDocumentComposerProps,
} from './model/contracts.js';

export type { MarkdownDocumentComposerProps } from './model/contracts.js';

/** Final document-targeted prompt surface. Its caller retains document and turn ownership. */
export function MarkdownDocumentComposer({
  threadId,
  documentTitle,
  destination,
  phase,
  activity,
  startedAt,
  busyElsewhere,
  recovery,
  notice,
  canRevert,
  onSubmit,
  onStop,
  onOpenBusyDocument,
  onRevert,
  onDismissNotice,
  onOpenAgentSettings,
  onSubmitToTerminalTab,
}: MarkdownDocumentComposerProps): React.JSX.Element {
  const [text, setText] = useState('');
  const [picker, setPicker] = useState<DocumentComposerPickerKind | null>(null);
  const [terminalSending, setTerminalSending] = useState(false);
  const [terminalSendError, setTerminalSendError] = useState<string | null>(null);
  const pickerDestination = showsPromptDestinationPicker(destination) ? destination : null;
  const terminalDestination = pickerDestination?.terminalTabs.find(
    (terminal) => terminal.tabId === pickerDestination.selectedTerminalTabId,
  ) ?? null;
  const selection = useHarnessSelection(threadId);
  const working = phase !== null;
  const { composerRef, textareaRef, controlsExpanded, expand, onBlur } = useExpandableComposer({
    value: text,
    forceExpanded: working,
  });
  const agentLabel = selection.items.find((item) => item.harnessId === selection.harnessId)?.displayName
    ?? 'The agent';
  const canStop = phase === 'running' && terminalDestination === null;
  const elapsed = useElapsed(phase === 'running' ? startedAt : null);
  const canSubmit = !terminalSending && text.trim().length > 0 && (terminalDestination
    ? !!onSubmitToTerminalTab
    : !working && !busyElsewhere && selection.ready);
  const showNotice = !working && !busyElsewhere && !!notice;

  const submit = (): void => {
    if (!canSubmit) return;
    if (terminalDestination) {
      if (!onSubmitToTerminalTab) return;
      setTerminalSending(true);
      setTerminalSendError(null);
      void onSubmitToTerminalTab(terminalDestination, text.trim())
        .then(() => setText(''))
        .catch((reason) => setTerminalSendError(errorMessage(reason, `Couldn't send that message to ${terminalDestination.agentName}.`)))
        .finally(() => setTerminalSending(false));
      return;
    }
    onSubmit({
      instruction: text.trim(),
      harnessId: selection.harnessId,
      modelId: selection.modelId,
      agentLabel,
    });
    setText('');
  };

  return (
    <div className="w-full">
      {recovery && <DocumentComposerRecovery recovery={recovery} />}
      {terminalSendError && <ErrorNotice title={terminalSendError} onDismiss={() => setTerminalSendError(null)} />}
      <form
        ref={composerRef}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        onFocusCapture={expand}
        onBlur={onBlur}
        aria-label={`Ask an agent to edit ${documentTitle}`}
        className={
          'relative flex w-full min-w-0 flex-col overflow-visible rounded-t-dock border border-b-0 border-border-strong bg-card/90 shadow-inset-hairline backdrop-blur-xl ' +
          'transition-[border-color,padding] duration-(--duration-medium) ease-emphasized focus-within:border-border-strong ' +
          (controlsExpanded ? '' : 'pb-4')
        }
      >
        <DocumentComposerHeader
          activity={activity}
          agentLabel={agentLabel}
          busyElsewhere={busyElsewhere}
          canRevert={canRevert}
          elapsed={elapsed}
          notice={notice}
          onDismissNotice={onDismissNotice}
          onOpenAgentSettings={onOpenAgentSettings}
          onOpenBusyDocument={onOpenBusyDocument}
          onRevert={onRevert}
          phase={phase}
          picker={picker}
          pickerDestination={pickerDestination}
          recovery={recovery}
          selection={selection}
          setPicker={setPicker}
          showNotice={showNotice}
        />
        <DocumentComposerInput
          canStop={canStop && !recovery}
          canSubmit={canSubmit}
          controlsExpanded={controlsExpanded}
          documentTitle={documentTitle}
          inputDisabled={terminalSending || (!terminalDestination && (working || busyElsewhere))}
          onStop={onStop}
          onSubmit={submit}
          onTextChange={setText}
          placeholder={terminalDestination ? `Message ${terminalDestination.title}` : 'Ask an agent to edit this document...'}
          text={text}
          textareaRef={textareaRef}
        />
      </form>
    </div>
  );
}
