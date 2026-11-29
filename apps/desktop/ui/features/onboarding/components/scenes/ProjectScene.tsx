import { Icon } from '@astryxdesign/core/Icon';

import { BrowserGlyph, ToolGlyph } from '../../../../components/icons/index.js';
import { HarnessIcon } from '../../../agents/public.js';
import { ThreadActivityTrace, ThreadAssistantMessage, TranscriptItem } from '../../../conversations/transcript/scenes-public.js';
import { BrowserChrome } from '../../../workspace/browser/public.js';
import { WorkspaceTabItem, WorkspaceTabListFrame, WorkspaceTabStripFrame } from '../../../workspace/tabs/public.js';
import { userMessage } from './ledger.js';
import { SceneComposer } from './SceneComposer.js';
import { SceneWindow } from './SceneWindow.js';

const noop = (): void => undefined;
const BROWSER_STATE = { url: 'http://localhost:5173/checkout', title: 'Checkout', loading: false, canGoBack: true, canGoForward: false };
const PROFILES = {
  profiles: null, active: null, pending: null, error: null, lastSync: null,
  switchTo: () => Promise.resolve(false), create: () => Promise.resolve(false),
  sync: () => Promise.resolve(false), remove: () => Promise.resolve(false),
};
const USER_MESSAGE = userMessage('onboarding-project', 'Add a one-page checkout and check it in the browser');
const ACTIVITY = [
  { id: 'a', label: 'Edited', detail: 'src/pages/Checkout.tsx', status: 'completed' },
  { id: 'b', label: 'Ran', detail: 'npm test', status: 'completed' },
  { id: 'c', label: 'Opened', detail: 'localhost:5173/checkout', status: 'working' },
] as const;

function Tab({ title, icon, active }: { title: string; icon: React.ReactNode; active?: boolean }): React.JSX.Element {
  return <WorkspaceTabItem title={title} active={Boolean(active)} ariaLabel={title} icon={icon} onActivate={noop} onClose={noop} />;
}

/** A project mid-task: the agent chat, a browser, and a terminal as tabs, all real Console parts. */
export function ProjectScene(): React.JSX.Element {
  const tabs = (
    <WorkspaceTabStripFrame empty>
      <WorkspaceTabListFrame label="Open tabs">
        <Tab title="Checkout flow" active icon={<HarnessIcon harnessId="claude_code" label="" />} />
        <Tab title="localhost:5173" icon={<Icon icon={BrowserGlyph} size="xsm" color="inherit" />} />
        <Tab title="Terminal" icon={<Icon icon={ToolGlyph} size="xsm" color="inherit" />} />
      </WorkspaceTabListFrame>
    </WorkspaceTabStripFrame>
  );
  return (
    <SceneWindow tabs={tabs}>
      <div className="flex min-h-0 flex-1">
        <div className="flex w-[52%] min-w-0 flex-col gap-3 border-r border-border p-3">
          <TranscriptItem item={USER_MESSAGE} />
          <ThreadActivityTrace entries={ACTIVITY.map((entry) => ({ ...entry }))} />
          <ThreadAssistantMessage content="Checkout is one page now. I am checking it in the browser." />
          <div className="mt-auto"><SceneComposer text="" layout="docked" /></div>
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <BrowserChrome
            state={BROWSER_STATE} onNavigate={noop} onBack={noop} onForward={noop} onReload={noop}
            inspectorActive={false} onToggleInspector={noop} onOpenDevTools={noop} onOpenSettings={noop}
            viewportPreset="responsive" onSelectViewportPreset={noop} profiles={PROFILES}
          />
          <div className="flex flex-1 flex-col gap-2 bg-card p-4">
            <span className="h-3 w-1/3 rounded-sm bg-muted" />
            <span className="h-16 rounded-card border border-border bg-muted/50" />
            <span className="h-16 rounded-card border border-border bg-muted/50" />
            <span className="mt-auto h-8 w-24 self-end rounded-sm bg-primary" />
          </div>
        </div>
      </div>
    </SceneWindow>
  );
}
