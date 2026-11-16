/* Shared module-mock factories; each test file calls vi.mock with these. */
import { createElement } from 'react';
import { surfaceBottomInset } from '../../conversations/transcript/model/composer-clearance.js';
import { harnessErrorMessage } from '../../conversations/transcript/model/harness-transcript/public.js';
import { ports } from './personal-chat-ports.js';

export const transcriptMock = async () => ({
  parseMessageAttachments: (await import('../../conversations/composer/attachments/model/attachment-format.js')).parseMessageAttachments,
  useHarnessThreadView: ports.view,
  assistantMessageKey: (await import('../../conversations/transcript/model/stream.js')).assistantMessageKey,
  liveTailMessageKey: (await import('../../conversations/transcript/model/stream.js')).liveTailMessageKey,
  surfaceBottomInset,
  harnessErrorMessage,
  ThreadErrorCard: ({ message }: { message: string }) => createElement('div', { role: 'alert', 'data-thread-error': '' }, message),
  AssistantMessageFooter: ({ content }: { content: string }) => createElement('div', { 'data-footer': '' }, `footer:${content.length}`),
  UserMessageCopy: ({ children }: { children: unknown }) => createElement('div', null, children as never),
  ThreadAssistantMessage: ({ content }: { content: string }) => createElement('div', { 'data-assistant': '' }, content),
  AttachmentCard: ({ name, onClick }: { name: string; onClick: () => void }) => createElement('button', { type: 'button', onClick }, `Attachment ${name}`),
  ThreadDecisionReceipt: ({ prompt, answer }: { prompt: string; answer: string }) => createElement('div', { 'aria-label': 'Answered decision' }, `${prompt} ${answer}`),
  ThreadApprovalRequest: ({ title, onSubmit }: { title: string; onSubmit: (ids: string[]) => void }) =>
    createElement('button', { type: 'button', onClick: () => onSubmit(['allow']) }, `Approve ${title}`),
  ThreadQuestionRequest: ({ prompt, onSubmit }: { prompt: string; onSubmit: (a: string) => void }) =>
    createElement('button', { type: 'button', onClick: () => onSubmit('Blue') }, `Answer ${prompt}`),
  TranscriptViewport: ({ transcriptContent, liveTailContent }: { transcriptContent: React.ReactNode; liveTailContent: React.ReactNode }) =>
    createElement('div', null, transcriptContent, liveTailContent),
  useOutputCopy: (sources: unknown) => { ports.copySources(sources); return { copy: ports.copy, state: 'idle', error: null }; },
});

export const orchestrationMock = async () => ({
  ...(await import('../../orchestration/components/AgentQuestions.js')),
  ...(await import('../../orchestration/components/StopConfirmationDialog.js')),
  ...(await import('../../orchestration/runtime/useOpenQuestions.js')),
  useRunForParent: () => ports.run(),
  useOptionalOrchestration: () => ({ refresh: ports.refreshRuns }),
  orchestrationStopPreview: ports.preview,
  orchestrationStopScope: ports.scope,
});
