import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { BotSetupForm } from '../components/BotSetupForm.js';
import type { IdentityDraft } from '../model/identity-editor.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const initial: IdentityDraft = { title: 'Research partner', description: 'Compare engineering options.', appearance: 'teal' };

test('setup exposes name, description and a keyboard-selectable shape and color with no reset action', async () => {
  const changed = vi.fn();
  function Probe() {
    const [draft, setDraft] = useState(initial);
    return <BotSetupForm draft={draft} previewPreset={draft.appearance === 'default' ? 'teal' : draft.appearance}
      engineField={<div data-testid="engine-field">Model and effort</div>}
      onChange={next => { setDraft(next); changed(next); }} />;
  }
  await act(async () => root.render(<Probe />));
  const name = host.querySelector('input')!;
  const description = host.querySelector('textarea')!;
  expect(host.querySelector(`label[for="${name.id}"]`)?.textContent).toBe('Name');
  expect(host.querySelector(`label[for="${description.id}"]`)?.textContent).toBe('Instructions');
  expect(description.value).toBe(initial.description);
  expect(host.textContent).not.toContain('Reset appearance');
  const descriptionHelp = host.querySelector('[id$="-description-help"]');
  expect(descriptionHelp?.textContent).toBe('Shared with the coding agent you choose, on every request.');
  expect(descriptionHelp?.textContent).not.toContain('AGENTS.md');
  const icons = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Bot shape"] [role="radio"]')];
  expect(icons).toHaveLength(18);
  expect(host.querySelectorAll('[aria-label="Bot color"] [role="radio"]')).toHaveLength(12);
  const engine = host.querySelector('[data-testid=engine-field]')!;
  expect(description.compareDocumentPosition(engine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(engine.compareDocumentPosition(icons[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(icons.filter(icon => icon.tabIndex === 0)).toHaveLength(1);
  await act(async () => icons[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
  expect(document.activeElement).toBe(icons[17]);
  expect(icons[17]!.getAttribute('aria-checked')).toBe('true');
  expect(changed).toHaveBeenLastCalledWith({ ...initial, appearance: 'snip-teal' });
});

test('busy setup prevents edits and links validation problems to their controls', async () => {
  await act(async () => root.render(<BotSetupForm draft={initial} previewPreset="teal" disabled
    titleError="Choose a shorter name." descriptionError="Choose a shorter description." onChange={vi.fn()} />));
  for (const field of [...host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')]) {
    expect(field.disabled).toBe(true);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    const descriptions = field.getAttribute('aria-describedby')!.split(' ').map(id => document.getElementById(id)?.textContent);
    expect(descriptions.some(text => text?.includes('shorter'))).toBe(true);
  }
  expect([...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].every(button => button.disabled)).toBe(true);
});
