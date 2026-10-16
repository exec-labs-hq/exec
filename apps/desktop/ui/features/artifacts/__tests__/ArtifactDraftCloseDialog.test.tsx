import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ArtifactDraftCloseDialog } from '../components/ArtifactDraftCloseDialog.js';
import { artifactDraftClose } from '../runtime/draft-close-prompt.js';

let host: HTMLDivElement;
let root: Root;

const pressed = (label: string) =>
  [...document.body.querySelectorAll('button')].find((el) => el.textContent?.includes(label));

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<ArtifactDraftCloseDialog />));
});

afterEach(async () => {
  artifactDraftClose.answer('cancel');
  await act(async () => root.unmount());
  host.remove();
});

test('nothing is shown until a close is requested', () => {
  expect(document.body.querySelector('dialog[open]')).toBeNull();
});

test('an artifact with content offers Save and Keep as draft, and each button answers the close', async () => {
  for (const [label, choice] of [['Save', 'save'], ['Keep as draft', 'keep'], ['Cancel', 'cancel']] as const) {
    let answer!: Promise<string>;
    await act(async () => { answer = artifactDraftClose.ask({ tabId: 't', title: 'Auth flow', empty: false }); });
    expect(document.body.querySelector('dialog[open]')).not.toBeNull();
    expect(document.body.textContent).toContain('Save this artifact?');
    expect(document.body.textContent).toContain('"Auth flow" is not saved yet');
    expect(pressed('Close')).toBeUndefined();
    await act(async () => pressed(label)!.click());
    expect(await answer).toBe(choice);
  }
});

test('an empty artifact only offers Close, which discards it', async () => {
  let answer!: Promise<string>;
  await act(async () => { answer = artifactDraftClose.ask({ tabId: 't', title: 'Blank', empty: true }); });
  expect(document.body.textContent).toContain('Close this artifact?');
  expect(pressed('Save')).toBeUndefined();
  expect(pressed('Keep as draft')).toBeUndefined();
  await act(async () => pressed('Close')!.click());
  expect(await answer).toBe('discard');
});
