import { Icon } from '@astryxdesign/core/Icon';

import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { ArtifactsGlyph, BrowserGlyph, CanvasGlyph, ComputerGlyph, FileGlyph, PreviewGlyph, TaskConversationGlyph, ToolGlyph, VideoEditorGlyph } from '../../../components/icons/index.js';
import { isEditorSurface } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import { HarnessIcon, useLastChatAgentId, useReadyHarnesses } from '../../agents/public.js';
import { resolveHarnessId } from '../../../entities/harness/model/selection.js';
import { fileIconName, iconUrl, type IconManifest } from '../files/model/material-icons.js';

function tabFileName(tab: WorkspaceTab): string | null {
  if (tab.kind === 'edit') return tab.path;
  if (tab.kind === 'diff') return tab.relPath;
  if (tab.kind === 'markdown') return tab.path ?? `${tab.title}.md`;
  if (tab.kind === 'output') return tab.title;
  return null;
}

/** A chat with no agent yet shows the agent the composer would send to. */
function DraftChatIcon(): React.JSX.Element {
  const { items } = useReadyHarnesses();
  const harnessId = resolveHarnessId({
    picked: null,
    conversationHarnessId: null,
    lastUsedHarnessId: useLastChatAgentId(),
    boundToConversation: false,
    inventory: items,
  });
  return harnessId
    ? <HarnessIcon harnessId={harnessId} label="" />
    : <Icon icon={TaskConversationGlyph} size="sm" color="inherit" />;
}

export function WorkspaceTabStripIcon({
  tab,
  manifest,
}: {
  tab: WorkspaceTab;
  manifest: IconManifest | null;
}): React.JSX.Element {
  if (tab.kind === 'chat') {
    return tab.harnessId
      ? <HarnessIcon harnessId={tab.harnessId} label="" />
      : <DraftChatIcon />;
  }
  if (tab.kind === 'terminal') {
    return tab.launch.kind === 'agent' || tab.launch.kind === 'agent-session'
      ? <HarnessIcon harnessId={tab.launch.icon} label="" />
      : <Icon icon={ToolGlyph} size="sm" color="inherit" />;
  }
  if (tab.kind === 'browser') return <Icon icon={BrowserGlyph} size="sm" color="inherit" />;
  if (tab.kind === 'canvas') return <Icon icon={isEditorSurface(tab) ? VideoEditorGlyph : CanvasGlyph} size="sm" color="inherit" />;
  if (tab.kind === 'artifact') return <Icon icon={ArtifactsGlyph} size="sm" color="inherit" />;
  if (tab.kind === 'preview') return <Icon icon={PreviewGlyph} size="sm" color="inherit" />;
  if (tab.kind === 'computer') return <Icon icon={ComputerGlyph} size="xsm" color="inherit" />;
  const fileName = tabFileName(tab);
  if (manifest && fileName) {
    return <img alt="" aria-hidden="true" className="size-4 shrink-0 object-contain" src={iconUrl(fileIconName(manifest, fileName))} />;
  }
  return <Icon icon={FileGlyph} size="sm" color="inherit" />;
}
