import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { mock } from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const attachmentModule = await import('../ui/features/conversations/composer/attachments/public.js');
const attachmentInputSource = readFileSync(
  new URL('../ui/features/conversations/composer/hooks/useComposerAttachmentInput.ts', import.meta.url),
  'utf8',
);
const chipsSource = readFileSync(
  new URL('../ui/features/conversations/composer/attachments/components/PromptAttachmentChips.tsx', import.meta.url),
  'utf8',
);

const browser = new Window();
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  HTMLElement: browser.HTMLElement,
  Node: browser.Node,
  MutationObserver: browser.MutationObserver,
  ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  DOMRect: browser.DOMRect,
  requestAnimationFrame: (callback: (time: number) => void) => browser.setTimeout(() => callback(0), 0),
  cancelAnimationFrame: (handle: unknown) => browser.clearTimeout(handle as never),
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const READY_AGENT = {
  harnessId: 'codex',
  displayName: 'Codex',
  readiness: 'ready',
  enabled: true,
  capabilities: { commandDiscovery: 'none', executableCommands: false },
  models: [{ id: 'gpt-5', displayName: 'GPT-5' }],
};

const catalogApi = await import('../ui/platform/tauri/harness/catalog.js');
mock.module('../ui/platform/tauri/harness/catalog.js', {
  exports: {
    ...catalogApi,
    getHarnessInventory: async () => ({ op: 'inventory.refresh', items: [READY_AGENT] }),
  },
} as Parameters<typeof mock.module>[1]);

const conversationApi = await import('../ui/platform/tauri/harness/conversations.js');
mock.module('../ui/platform/tauri/harness/conversations.js', {
  exports: {
    ...conversationApi,
    listHarnessConversationPage: async () => ({ items: [], nextCursor: null }),
  },
} as Parameters<typeof mock.module>[1]);

const { HarnessComposer } = await import('../ui/features/conversations/composer/components/HarnessComposer.js');
const { resetReadyHarnesses } = await import('../ui/features/agents/public.js');

interface ComposerView {
  root: Root;
  container: HTMLElement;
  sent: Array<{
    text: string;
    pastedText: readonly { text: string }[];
    displayText: string;
  }>;
  textarea: () => HTMLTextAreaElement;
  paste: (text: string) => Promise<boolean>;
  submit: () => Promise<void>;
}

async function mountComposer(layout: 'home' | 'docked'): Promise<ComposerView> {
  const container = browser.document.createElement('div') as unknown as HTMLElement;
  browser.document.body.appendChild(container as never);
  const sent: ComposerView['sent'] = [];
  resetReadyHarnesses();
  const root = createRoot(container);

  await act(async () => {
    root.render(createElement(HarnessComposer as never, {
      layout,
      activeHarnessId: 'codex',
      activeModelId: 'gpt-5',
      activeConversationId: 'conv_1',
      isWorking: false,
      isUnavailable: false,
      onLoadModels: async () => READY_AGENT.models,
      onEnsureSession: async () => ({
        binding: { sessionId: 'conv_1' },
        commands: [],
        models: READY_AGENT.models,
      }),
      onSubmitText: async (
        text: string,
        pastedText: readonly { text: string }[],
        displayText: string,
      ) => { sent.push({ text, pastedText: pastedText.map(({ text: body }) => ({ text: body })), displayText }); },
      onInvokeCommand: async () => undefined,
      onInterrupt: async () => undefined,
      onOpenAgentSettings: () => undefined,
    }));
    await new Promise((resolve) => browser.setTimeout(resolve, 0));
  });

  const textarea = (): HTMLTextAreaElement =>
    container.querySelector('textarea') as unknown as HTMLTextAreaElement;

  return {
    root,
    container,
    sent,
    textarea,
    paste: async (text: string): Promise<boolean> => {
      const event = new browser.Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', {
        value: { getData: (type: string) => type === 'text/plain' ? text : '' },
      });
      await act(async () => {
        textarea().dispatchEvent(event as unknown as Event);
        await new Promise((resolve) => browser.setTimeout(resolve, 0));
      });
      return event.defaultPrevented;
    },
    submit: async (): Promise<void> => {
      await act(async () => {
        const event = new browser.Event('submit', { bubbles: true, cancelable: true });
        const form = container.querySelector('form');
        assert.ok(form, 'the composer has a form');
        form.dispatchEvent(event as unknown as Event);
        await new Promise((resolve) => browser.setTimeout(resolve, 0));
      });
    },
  };
}

test('a pasted text attachment starts above the large-paste boundary and preserves its contents', () => {
  const {
    LARGE_PASTE_CHARACTER_THRESHOLD,
    createPastedTextAttachment,
    formatAttachmentDisplayForSubmit,
    formatPathAttachmentsForSubmit,
    pastedTextAttachments,
  } = attachmentModule;
  const shortPaste = 'a'.repeat(LARGE_PASTE_CHARACTER_THRESHOLD);
  const largePaste = `first line\n${'b'.repeat(LARGE_PASTE_CHARACTER_THRESHOLD - 10)}`;

  assert.equal(
    createPastedTextAttachment(shortPaste),
    null,
    'a paste at or below the boundary stays in the textarea',
  );

  const attachment = createPastedTextAttachment(largePaste);
  assert.ok(attachment, 'a paste above the boundary becomes an attachment');
  assert.equal(attachment.kind, 'pasted-text');
  assert.equal(attachment.name, 'Pasted text.txt');
  assert.equal(attachment.text, largePaste, 'native storage receives the complete pasted text');
  assert.deepEqual(pastedTextAttachments([attachment]), [attachment]);
  assert.equal(
    formatPathAttachmentsForSubmit([attachment], 'Summarize this.'),
    'Summarize this.',
    'the harness text does not inline pasted text',
  );
  assert.equal(
    formatAttachmentDisplayForSubmit([attachment], 'Summarize this.'),
    'Attached 1 file:\nPasted text.txt\n\nSummarize this.',
    'the transcript retains only the clean chip label',
  );
});

test('pasted text shares the attachment cap and can be removed before send', () => {
  const {
    MAX_ATTACHMENTS,
    LARGE_PASTE_CHARACTER_THRESHOLD,
    createPastedTextAttachment,
    mergeAttachments,
    mergePastedTextAttachment,
    removeAttachment,
    formatAttachmentsForSubmit,
  } = attachmentModule;
  const paths = Array.from(
    { length: MAX_ATTACHMENTS - 1 },
    (_, index) => `/repo/file-${index}.ts`,
  );
  const files = mergeAttachments([], paths);
  const pasted = createPastedTextAttachment('x'.repeat(LARGE_PASTE_CHARACTER_THRESHOLD + 1));
  assert.ok(pasted);

  const withPaste = mergePastedTextAttachment(files, pasted);
  assert.equal(withPaste.length, MAX_ATTACHMENTS, 'the pasted text occupies one normal attachment slot');
  assert.equal(withPaste.at(-1)?.kind, 'pasted-text');
  assert.deepEqual(
    mergePastedTextAttachment(withPaste, pasted),
    withPaste,
    'the cap prevents additional pasted-text chips',
  );

  const withoutPaste = removeAttachment(withPaste, pasted.id);
  assert.equal(withoutPaste.length, MAX_ATTACHMENTS - 1);
  assert.doesNotMatch(
    formatAttachmentsForSubmit(withoutPaste, 'Summarize this.'),
    /Pasted text\.txt|x{20}/,
    'removing the chip removes its text from the outgoing task',
  );
});

test('the composer preserves path paste priority and never exposes pasted text in chip metadata', () => {
  assert.match(attachmentInputSource, /createPastedTextAttachment/);
  assert.match(attachmentInputSource, /if \(valid\.length > 0\) \{[\s\S]*?return;[\s\S]*?\}\s*const pastedTextAttachment = createPastedTextAttachment\(plain\)/);
  assert.match(attachmentInputSource, /event\.preventDefault\(\);[\s\S]*?mergePastedTextAttachment/);
  assert.match(chipsSource, /attachment\.kind === 'pasted-text' \? attachment\.name : attachment\.path/);
  assert.doesNotMatch(chipsSource, /title=\{attachment\.text\}/);
});

test('home and workspace composers submit a pasted-text payload without inlining it', async () => {
  const { LARGE_PASTE_CHARACTER_THRESHOLD } = attachmentModule;
  const largePaste = `notes:\n${'x'.repeat(LARGE_PASTE_CHARACTER_THRESHOLD - 5)}`;

  for (const layout of ['home', 'docked'] as const) {
    const view = await mountComposer(layout);
    assert.equal(await view.paste(largePaste), true, `${layout} prevents text insertion`);
    assert.equal(view.textarea().value, '', `${layout} leaves the editor compact`);

    const chip = view.container.querySelector('[role="listitem"]') as HTMLElement | null;
    assert.ok(chip, `${layout} renders the existing attachment chip`);
    // The remove control names the attachment through its accessible label. Its
    // tooltip is only mounted while hovered, so the label is the stable contract.
    const chipText = chip.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    assert.ok(chipText.includes('Pasted text.txt'), `${layout} chip labels the attachment`);
    assert.ok(
      chip.querySelector('button[aria-label="Remove Pasted text.txt"]'),
      `${layout} remove control names the attachment`,
    );
    assert.doesNotMatch(chipText, /x{20}/, `${layout} keeps the clipboard body out of the chip and its tooltip`);
    assert.equal(chip.title, 'Pasted text.txt', 'clipboard text is not exposed on hover');

    await view.submit();
    assert.deepEqual(
      view.sent,
      [{
        text: '',
        pastedText: [{ text: largePaste }],
        displayText: 'Attached 1 file:\nPasted text.txt',
      }],
      `${layout} keeps the clipboard body out of the harness text and transcript label`,
    );
    act(() => { view.root.unmount(); });
  }
});

test('short text and path pastes retain their established behavior', async () => {
  const { LARGE_PASTE_CHARACTER_THRESHOLD } = attachmentModule;
  const view = await mountComposer('docked');

  assert.equal(await view.paste('A short note.'), false, 'short text falls through to normal textarea paste');
  assert.equal(view.container.querySelector('[role="listitem"]'), null, 'short text creates no attachment');

  const longPath = `/repo/${'file'.repeat(Math.ceil((LARGE_PASTE_CHARACTER_THRESHOLD - 5) / 4))}`;
  assert.ok(longPath.length > LARGE_PASTE_CHARACTER_THRESHOLD, 'the path crosses the large-paste threshold');
  assert.equal(await view.paste(longPath), true, 'a valid path keeps attachment priority');
  const pathChip = view.container.querySelector('[role="listitem"]') as HTMLElement | null;
  assert.ok(pathChip, 'the path becomes an attachment chip');
  assert.equal(pathChip.title, longPath, 'the path was not converted to a pasted-text attachment');

  act(() => { view.root.unmount(); });
});

test('a full attachment row leaves a large paste for the textarea instead of discarding it', async () => {
  const { LARGE_PASTE_CHARACTER_THRESHOLD, MAX_ATTACHMENTS } = attachmentModule;
  const view = await mountComposer('docked');

  for (let index = 0; index < MAX_ATTACHMENTS; index += 1) {
    assert.equal(await view.paste(`/repo/file-${index}.ts`), true, `path ${index + 1} attaches`);
  }

  assert.equal(
    await view.paste('x'.repeat(LARGE_PASTE_CHARACTER_THRESHOLD + 1)),
    false,
    'a full attachment row never consumes and loses a large paste',
  );
  assert.equal(
    view.container.querySelectorAll('[role="listitem"]').length,
    MAX_ATTACHMENTS,
    'the existing file attachments remain intact',
  );

  act(() => { view.root.unmount(); });
});
