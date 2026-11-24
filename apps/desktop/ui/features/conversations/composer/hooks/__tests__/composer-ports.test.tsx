import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HarnessInventoryItem } from '../../../../../../../../packages/core/src/harness-host/protocol.js';
import { ComposerSelectorRow } from '../../components/ComposerSelectorRow.js';
import type { HarnessComposerProps } from '../../model/contracts.js';
import type { ComposerMentionSource, ComposerSelectorAccessory } from '../../model/composer-ports.js';
import { useHarnessComposerController } from '../useHarnessComposerController.js';

const inventory = [{
  harnessId: 'codex', displayName: 'Codex', readiness: 'ready', enabled: true,
  supportsLoops: true,
  capabilities: { modelSelection: 'native_default_only', commandDiscovery: 'none' },
  models: [{ id: 'm', displayName: 'M', isDefault: true }],
}] as unknown as HarnessInventoryItem[];
const delegation = vi.hoisted(() => ({ enabled: true }));
vi.mock('../../../../orchestration/api/settings.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../orchestration/api/settings.js')>(),
  orchestrationGetSettings: vi.fn(async () => ({ delegationEnabled: delegation.enabled })),
}));
vi.mock('../../../../agents/public.js', () => ({
  readLastChatAgent: () => null, rememberLastChatAgent: vi.fn(),
  useReadyHarnesses: () => ({ status: 'ready', items: inventory }),
  HarnessIcon: () => null,
}));

const sendChat = vi.fn();
let root: Root; let host: HTMLDivElement;
let seen: ReturnType<typeof useHarnessComposerController>;
const options = [
  { id: 'n1', label: 'Hero', detail: 'Hero frame', glyph: 'frame' as const },
  { id: 'n2', label: 'Hero copy', detail: 'Hero copy text', glyph: 'text' as const },
];
const makeSource = (select = true): ComposerMentionSource & { search: ReturnType<typeof vi.fn>; onSelect: ReturnType<typeof vi.fn> } => ({
  search: vi.fn((query: string) => ({ options: options.filter((o) => o.label.toLowerCase().includes(query.toLowerCase())), truncated: false })),
  onSelect: vi.fn(() => select),
});
type Extra = Partial<Pick<HarnessComposerProps, 'mentionSource' | 'selectorAccessory' | 'contextItems' | 'swarm' | 'documentTarget' | 'destination'
  | 'onCapture' | 'selectedRepositoryId' | 'homeWorkMode' | 'terminalAgents'>> & { canvas?: boolean };
function Probe({ canvas = true, ...extra }: Extra) {
  seen = useHarnessComposerController({
    activeHarnessId: 'codex', activeModelId: 'm', activeConversationId: 'chat', isWorking: false, isUnavailable: false,
    onLoadModels: async () => [], onEnsureSession: async () => ({ binding: { sessionId: 'chat' }, models: [], commands: [] }) as never, onSubmitText: sendChat, onInvokeCommand: vi.fn(),
    onInterrupt: async () => undefined, onOpenAgentSettings: vi.fn(),
    canvasContextTabId: canvas ? 'c' : null, ...extra,
  } satisfies HarnessComposerProps);
  return <><textarea ref={seen.input.inputRef} /><ComposerSelectorRow {...seen.selector} /></>;
}
const key = (name: string, extra: Partial<KeyboardEvent> = {}) => {
  const event = { key: name, shiftKey: false, preventDefault: vi.fn(), nativeEvent: { isComposing: false, ...extra }, currentTarget: { form: { requestSubmit: vi.fn() } } };
  act(() => seen.input.onKeyDown(event as never));
  return event;
};
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host); vi.clearAllMocks();
  delegation.enabled = true;
  Reflect.set(inventory[0]!, 'supportsLoops', true);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const type = (text: string) => act(async () => seen.input.onTextChange(text));

test('a narrow selector row packs the pickers and the accessory closer together', async () => {
  const resizes: Array<(entries: unknown[]) => void> = [];
  vi.stubGlobal('ResizeObserver', class { constructor(callback: (entries: unknown[]) => void) { resizes.push(callback); } observe() {} disconnect() {} });
  try {
    await act(async () => root.render(<Probe selectorAccessory={() => <button type="button">Pill</button>} />));
    const row = () => host.querySelector('.h-9')!.className;
    expect(row()).toContain('gap-1.5');
    await act(async () => resizes.forEach((callback) => callback([{ contentRect: { width: 300 } }])));
    expect(row()).toContain('gap-0.5');
    expect(row()).not.toContain('gap-1.5');
  } finally { vi.unstubAllGlobals(); }
});

test('the selector row renders the accessory after the agent and model picker and shares its open state', async () => {
  const accessory: ComposerSelectorAccessory = ({ open, onOpenChange }) => (
    <button type="button" data-testid="accessory" data-open={String(open)} onClick={() => onOpenChange(!open)}>Pill</button>
  );
  await act(async () => root.render(<Probe selectorAccessory={accessory} />));
  const button = host.querySelector<HTMLButtonElement>('[data-testid="accessory"]')!;
  expect(button.dataset.open).toBe('false');
  expect(host.querySelector('[aria-label^="Selected agent"]')!.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await act(async () => button.click());
  expect(seen.selector.picker).toBe('accessory');
  expect(host.querySelector<HTMLButtonElement>('[data-testid="accessory"]')!.dataset.open).toBe('true');
  await act(async () => seen.selector.onPickerChange('harness'));
  expect(host.querySelector<HTMLButtonElement>('[data-testid="accessory"]')!.dataset.open).toBe('false');
});

test('typing @ at the start or after a space opens the palette with the source results', async () => {
  const source = makeSource();
  await act(async () => root.render(<Probe mentionSource={source} />));
  expect(seen.mentionPalette).toBeNull();
  await type('@he');
  expect(source.search).toHaveBeenCalledWith('he', 12);
  expect(seen.mentionPalette?.options.map((o) => o.id)).toEqual(['n1', 'n2']);
  await type('make it @');
  expect(seen.mentionPalette?.options).toHaveLength(2);
  await type('a@b');
  expect(seen.mentionPalette).toBeNull();
});

test('without a mention source the at sign stays literal and slash handling is unaffected', async () => {
  await act(async () => root.render(<Probe />));
  await type('@he');
  expect(seen.mentionPalette).toBeNull();
  expect(seen.input.text).toBe('@he');
});

test('arrows move, Enter selects and replaces the token, and Enter does not submit', async () => {
  const source = makeSource();
  await act(async () => root.render(<Probe mentionSource={source} />));
  await type('use @he');
  key('ArrowDown');
  expect(seen.mentionPalette?.index).toBe(1);
  const enter = key('Enter');
  expect(source.onSelect).toHaveBeenCalledExactlyOnceWith('n2');
  expect(enter.preventDefault).toHaveBeenCalled();
  expect(enter.currentTarget.form.requestSubmit).not.toHaveBeenCalled();
  expect(seen.input.text).toBe('use @Hero copy ');
  expect(seen.mentionPalette).toBeNull();
});

test('a stale option leaves the draft untouched and Escape dismisses until the text changes', async () => {
  const source = makeSource(false);
  await act(async () => root.render(<Probe mentionSource={source} />));
  await type('@he');
  key('Enter');
  expect(seen.input.text).toBe('@he');
  key('Escape');
  expect(seen.mentionPalette).toBeNull();
  await type('@her');
  expect(seen.mentionPalette).not.toBeNull();
});

test('Enter during IME composition never selects a mention', async () => {
  const source = makeSource();
  await act(async () => root.render(<Probe mentionSource={source} />));
  await type('@he');
  key('Enter', { isComposing: true });
  expect(source.onSelect).not.toHaveBeenCalled();
});

test('the palette lists at most twelve rows and reports truncation', async () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, label: `L${i}`, detail: `L${i}`, glyph: 'shape' as const }));
  const source: ComposerMentionSource = { search: vi.fn((_q, limit) => ({ options: many.slice(0, limit), truncated: true })), onSelect: () => true };
  await act(async () => root.render(<Probe mentionSource={source} />));
  await type('@');
  expect(seen.mentionPalette?.options).toHaveLength(12);
  expect(seen.mentionPalette?.truncated).toBe(true);
});

test('structure-only chips never send on their own and add no text to a typed chat message', async () => {
  const contextItems = [{ id: 'canvas:1', label: 'Hero', detail: 'Hero frame', text: '', glyph: 'frame' as const }];
  await act(async () => root.render(<Probe contextItems={contextItems} />));
  await act(async () => seen.form.onSubmit({ preventDefault: vi.fn() } as never));
  expect(sendChat).not.toHaveBeenCalled();
  await type('Make it warmer');
  await act(async () => seen.form.onSubmit({ preventDefault: vi.fn() } as never));
  expect(sendChat).toHaveBeenCalledOnce();
  expect(sendChat.mock.calls[0]![0]).toBe('Make it warmer');
});

test('the prompt tools offer Swarm only for a chat that has the switch, and are absent for a document request', async () => {
  const swarm = { enabled: false, onChange: vi.fn(), applyToSession: vi.fn(async () => undefined), error: null, clearError: vi.fn() };
  await act(async () => root.render(<Probe swarm={swarm} />));
  expect(seen.tools?.panel.swarmOn).toBe(false);
  await act(async () => root.render(<Probe />));
  expect(seen.tools).not.toBeNull();
  expect(seen.tools?.panel.swarmOn).toBeNull();
  await act(async () => root.render(<Probe swarm={swarm} documentTarget={{ tabId: 'doc', title: 'Essay.md', busy: false, onSubmit: async () => undefined }} />));
  expect(seen.tools).toBeNull();
  expect(seen.selector.onDisableSwarm).toBeUndefined();
});

test('the Swarm chip is offered before the Send to picker while Swarm is on, and turns it off', async () => {
  const onChange = vi.fn();
  const swarm = { enabled: true, onChange, applyToSession: vi.fn(async () => undefined), error: null, clearError: vi.fn() };
  const destination = {
    threadId: 'wt', activeConversationId: 'chat', activeConversationTitle: 'Chat', hasMultipleConversations: true,
    documents: [], selectedDocumentTabId: null, terminalTabs: [], selectedTerminalTabId: null,
    onOpenConversation: async () => true, onNewConversation: vi.fn(), onSelectDocument: vi.fn(), onSelectTerminalTab: vi.fn(), onSelectConversation: vi.fn(),
  };
  await act(async () => root.render(<Probe swarm={swarm} destination={destination} />));
  const chip = host.querySelector('[aria-label="Turn off Swarm"]')!;
  const sendTo = host.querySelector('[aria-label="Send to Chat"]')!;
  expect(chip.compareDocumentPosition(sendTo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  seen.selector.onDisableSwarm!();
  expect(onChange).toHaveBeenCalledWith(false);
});

test.each(['settings', 'agent'] as const)('the actual composer disables Swarm for %s without restricting its own picker', async (blocked) => {
  delegation.enabled = blocked !== 'settings';
  Reflect.set(inventory[0]!, 'supportsLoops', blocked !== 'agent');
  const onChange = vi.fn();
  const swarm = { enabled: false, onChange, applyToSession: vi.fn(async () => undefined), error: null, clearError: vi.fn() };
  await act(async () => root.render(<Probe swarm={swarm} />));
  expect(seen.tools?.panel).toHaveProperty('swarmDisabledReason', blocked === 'settings'
    ? 'Delegation is off in Settings.' : 'This agent cannot use Exec tools.');
  await act(async () => seen.tools!.panel.onToggleSwarm());
  expect(onChange).not.toHaveBeenCalled();
  expect(seen.selector.inventory).toHaveLength(1);
  expect(seen.selector.inventory[0]!.harnessId).toBe('codex');
});

test('opening prompt tools refreshes changed delegation settings without a poller', async () => {
  const swarm = { enabled: false, onChange: vi.fn(), applyToSession: vi.fn(async () => undefined), error: null, clearError: vi.fn() };
  await act(async () => root.render(<Probe swarm={swarm} />));
  expect(seen.tools!.panel.swarmDisabledReason).toBeNull();
  delegation.enabled = false;
  await act(async () => seen.tools!.button.onToggle());
  expect(seen.tools!.panel.swarmDisabledReason).toBe('Delegation is off in Settings.');
  delegation.enabled = true;
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(seen.tools!.panel.swarmDisabledReason).toBeNull();
});

test.each(['plan', 'loop'] as const)('project %s preserves the draft while explaining that Swarm needs Free flow', async (homeWorkMode) => {
  const onChange = vi.fn();
  const swarm = { enabled: true, onChange, applyToSession: vi.fn(async () => undefined), error: null, clearError: vi.fn() };
  await act(async () => root.render(<Probe swarm={swarm} selectedRepositoryId="repo" onCapture={vi.fn()} homeWorkMode={homeWorkMode} />));
  expect(seen.tools!.panel.swarmDisabledReason).toBe('Swarm is available in Free flow.');
  expect(seen.tools!.panel.swarmOn).toBe(true);
  await act(async () => seen.tools!.panel.onToggleSwarm());
  expect(onChange).not.toHaveBeenCalled();
  await act(async () => root.render(<Probe swarm={swarm} selectedRepositoryId="repo" onCapture={vi.fn()} homeWorkMode="free-flow" />));
  expect(seen.tools!.panel.swarmDisabledReason).toBeNull();
  expect(seen.tools!.panel.swarmOn).toBe(true);
});

test('a Terminal selection disables Swarm without removing the selected agent or its saved draft', async () => {
  const agent = { id: 'terminal:codex', name: 'Codex terminal', icon: 'codex' };
  const swarm = { enabled: true, onChange: vi.fn(), applyToSession: vi.fn(async () => undefined), error: null, clearError: vi.fn() };
  await act(async () => root.render(<Probe swarm={swarm} terminalAgents={[agent]} />));
  await act(async () => seen.selector.onTerminalAgentChange(agent));
  expect(seen.tools!.panel.swarmDisabledReason).toBe('Swarm is unavailable for Terminal agents.');
  expect(seen.tools!.panel.swarmOn).toBe(true);
  expect(seen.selector.aimedTerminalAgent).toEqual(agent);
});

test('an unknown saved switch keeps its read failure reason through canonical availability wiring', async () => {
  const swarm = { enabled: false, onChange: vi.fn(), applyToSession: vi.fn(async () => undefined),
    error: null, clearError: vi.fn(), disabledReason: 'Swarm could not be checked. Try again.' };
  await act(async () => root.render(<Probe swarm={swarm} />));
  expect(seen.tools!.panel.swarmDisabledReason).toBe('Swarm could not be checked. Try again.');
});

const managedTerminal = { id: 'terminal:managed:codex', name: 'Codex', icon: 'codex' };

test('in split view selecting the same provider in Chat releases the visible Terminal pin', async () => {
  const onSelectConversation = vi.fn();
  const destination = {
    threadId: 'wt', activeConversationId: 'chat', activeConversationTitle: 'Chat', hasMultipleConversations: true,
    documents: [], selectedDocumentTabId: null,
    terminalTabs: [{ tabId: 'term', threadId: 'wt', slotId: 'slot', title: 'Codex', agentName: 'Codex',
      agentId: managedTerminal.id, icon: managedTerminal.icon }],
    selectedTerminalTabId: 'term',
    onOpenConversation: async () => true, onNewConversation: vi.fn(), onSelectDocument: vi.fn(),
    onSelectTerminalTab: vi.fn(), onSelectConversation,
  };
  await act(async () => root.render(<Probe canvas={false} destination={destination} terminalAgents={[managedTerminal]} />));
  expect(seen.selector.aimedTerminalAgent?.id).toBe(managedTerminal.id);
  await act(async () => seen.selector.onHarnessChange('codex'));
  expect(onSelectConversation).toHaveBeenCalledOnce();
  expect(seen.statusStrip.pendingSwitch).toBeNull();
});

test('a catalog refresh retains an unavailable Terminal selection and draft without falling through to Chat', async () => {
  await act(async () => root.render(<Probe canvas={false} terminalAgents={[managedTerminal]} />));
  await act(async () => seen.selector.onTerminalAgentChange(managedTerminal));
  await type('Review the report');
  await act(async () => root.render(<Probe canvas={false} terminalAgents={[]} />));
  await act(async () => seen.form.onSubmit({ preventDefault: vi.fn() } as never));
  expect(sendChat).not.toHaveBeenCalled();
  expect(seen.input.text).toBe('Review the report');
  expect(seen.selector.aimedTerminalAgent).toMatchObject({ id: managedTerminal.id, name: 'Codex (unavailable)' });
});
