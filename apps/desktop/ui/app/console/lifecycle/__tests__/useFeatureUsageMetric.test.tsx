import { StrictMode, act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newArtifactTab } from '../../../../entities/workspace-tab/model/artifact-tabs.js';
import { newBrowserTab } from '../../../../entities/workspace-tab/model/browser-tabs.js';
import { newCanvasTab, openCanvasTab } from '../../../../entities/workspace-tab/model/canvas-tabs.js';
import { createUntitledChat } from '../../../../entities/workspace-tab/model/chat-tabs.js';
import { newComputerTab } from '../../../../entities/workspace-tab/model/computer-tabs.js';
import type { WorkspaceTab, WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import { useWorkspaceLayout } from '../../../../features/workspace/hooks/useWorkspaceLayout.js';
import type { WorkspaceSplit } from '../../../../features/workspace/tabs/model/selectWorkspaceLayout.js';
import { setMetricTransportForTests } from '../../../../platform/metrics/index.js';
import { featureForRoute, featureForTab, featureForTabKind, useFeatureUsageMetric } from '../useFeatureUsageMetric.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

type Tabs = Pick<WorkspaceTabsState, 'tabs' | 'activeId'>;
const tabs = (kinds: string[], active = 0): Tabs => ({
  tabs: kinds.map((kind, index) => ({ id: `t${index}`, kind }) as Tabs['tabs'][number]),
  activeId: `t${active}`,
});

describe('feature usage metric', () => {
  let host: HTMLDivElement;
  let root: Root;
  let sent: string[];
  let restore: () => void;

  beforeEach(() => {
    host = document.createElement('div');
    root = createRoot(host);
    sent = [];
    restore = setMetricTransportForTests((event) => {
      expect(event.name).toBe('exec_ui_feature_used_total');
      sent.push(event.labels.feature as string);
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    restore();
  });

  function Probe(props: { route: string; tabs: Tabs; splitTab?: WorkspaceTab | null }): null {
    useFeatureUsageMetric(props.route, props.tabs, props.splitTab);
    return null;
  }

  const render = (route: string, state: Tabs, splitTab?: WorkspaceTab | null) =>
    act(async () => root.render(<Probe route={route} tabs={state} splitTab={splitTab} />));

  it('maps real Console routes onto catalog surfaces and separates notifications from settings', () => {
    expect(featureForRoute('home')).toBe('home');
    expect(featureForRoute('live')).toBe('live');
    expect(featureForRoute('notifications')).toBe('notifications');
    expect(featureForRoute('settings:notifications')).toBe('settings');
    expect(featureForRoute('settings:voice')).toBe('settings');
    expect(featureForRoute('voice-history')).toBe('voice_history');
    expect(featureForRoute('loop-run:a:b')).toBe('loops');
    expect(featureForRoute('thread:abc')).toBeNull();
    expect(featureForRoute('new')).toBeNull();
    expect(featureForRoute('profile')).toBeNull();
    expect(featureForRoute('session:abc')).toBeNull();
    expect(featureForTabKind('terminal')).toBe('terminal');
    expect(featureForTabKind('something-new')).toBeNull();
    expect(featureForTabKind(undefined)).toBeNull();
    expect(featureForTab(newCanvasTab({ projectId: 'p1', slug: 's1', threadId: 't1', title: 'Design' }))).toBe('canvas');
    expect(featureForTab(newCanvasTab({ projectId: 'p2', slug: 's2', threadId: 't1', title: 'Cut', surface: 'editor' }))).toBe('video_editor');
  });

  it('counts entering a surface once, including under StrictMode, and not moving within it', async () => {
    const renderStrict = (route: string, state: Tabs) =>
      act(async () => root.render(<StrictMode><Probe route={route} tabs={state} /></StrictMode>));

    await renderStrict('home', tabs([]));
    await renderStrict('home', tabs([]));
    await renderStrict('notifications', tabs([]));
    await renderStrict('settings:notifications', tabs([]));
    await renderStrict('voice-history', tabs([]));
    await renderStrict('voice-history', tabs([]));
    await renderStrict('live', tabs(['chat']));
    await renderStrict('live', tabs(['chat', 'chat'], 1));
    await renderStrict('live', tabs(['chat', 'terminal'], 1));
    await renderStrict('live', tabs(['chat', 'terminal', 'terminal'], 2));
    expect(sent).toEqual(['home', 'notifications', 'settings', 'voice_history', 'live', 'chat', 'terminal']);
  });

  it('counts split-pane canvas, video_editor, browser, artifact, and computer via useWorkspaceLayout', async () => {
    const chat = createUntitledChat('wt-1');
    let setWorkspaceTabs!: React.Dispatch<React.SetStateAction<WorkspaceTabsState>>;
    let setWorkspaceSplit!: React.Dispatch<React.SetStateAction<WorkspaceSplit | null>>;

    function WorkspaceHarness(): null {
      const [workspaceTabs, updateTabs] = useState<WorkspaceTabsState>({ tabs: [chat], activeId: chat.id });
      setWorkspaceTabs = updateTabs;
      const layout = useWorkspaceLayout({ hasActiveThread: true, isLive: true, workspaceTabs });
      setWorkspaceSplit = layout.setWorkspaceSplit;
      useFeatureUsageMetric('live', workspaceTabs, layout.splitWorkspaceTab);
      return null;
    }

    await act(async () => root.render(<StrictMode><WorkspaceHarness /></StrictMode>));
    expect(sent).toEqual(['live', 'chat']);

    // Design canvas opens in right split while chat stays activeId on the left.
    const designCanvas = newCanvasTab({ projectId: 'proj-1', slug: 'poster', threadId: 'wt-1', title: 'Poster' });
    await act(async () => {
      setWorkspaceTabs((state) => ({ ...openCanvasTab(state, designCanvas), activeId: chat.id }));
      setWorkspaceSplit({ tabId: designCanvas.id, side: 'right', group: 'canvas' });
    });
    expect(sent).toEqual(['live', 'chat', 'canvas']);

    // Video editor (`surface: 'editor'`) switches the split surface to video_editor.
    const editorCanvas = newCanvasTab({
      projectId: 'proj-2',
      slug: 'cut',
      threadId: 'wt-1',
      title: 'Cut',
      surface: 'editor',
    });
    await act(async () => {
      setWorkspaceTabs((state) => ({ ...openCanvasTab(state, editorCanvas), activeId: chat.id }));
      setWorkspaceSplit({ tabId: editorCanvas.id, side: 'right', group: 'canvas' });
    });
    expect(sent).toEqual(['live', 'chat', 'canvas', 'video_editor']);

    // Closing the split resets the split slot so opening browser, artifact, computer, and canvas again counts.
    await act(async () => setWorkspaceSplit(null));
    const browser = newBrowserTab('https://example.com');
    await act(async () => {
      setWorkspaceTabs((state) => ({ tabs: [...state.tabs, browser], activeId: chat.id }));
      setWorkspaceSplit({ tabId: browser.id, side: 'right', group: 'browser' });
    });
    const artifact = newArtifactTab({ artifactId: 'art-1', slug: 'deck', threadId: 'wt-1', title: 'Deck' });
    await act(async () => {
      setWorkspaceTabs((state) => ({ tabs: [...state.tabs, artifact], activeId: chat.id }));
      setWorkspaceSplit({ tabId: artifact.id, side: 'right', group: 'artifact' });
    });
    const computer = newComputerTab('Notes', 'exec-computer://localhost/frame', 'Codex');
    await act(async () => {
      setWorkspaceTabs((state) => ({ tabs: [...state.tabs, computer], activeId: chat.id }));
      setWorkspaceSplit({ tabId: computer.id, side: 'right' });
    });
    expect(sent).toEqual(['live', 'chat', 'canvas', 'video_editor', 'browser', 'artifact', 'computer']);
  });

  it('does not double count when splitTab shares the active primary tab id, and never leaks ids', async () => {
    const secretCanvas = newCanvasTab({ projectId: 'secret-proj', slug: 'secret-slug', threadId: 'wt-secret', title: 'Secret' });
    await render('live', { tabs: [secretCanvas], activeId: secretCanvas.id }, secretCanvas);
    expect(sent.join(' ')).not.toContain('secret');
    expect(sent).toEqual(['live', 'canvas']);
  });
});
