import { Icon } from '@astryxdesign/core/Icon';

import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { ArtifactsGlyph, BrowserGlyph, CanvasGlyph, ComputerGlyph, FileGlyph, HarnessGlyph, ToolGlyph } from '../../../components/icons/index.js';
import { HarnessIcon } from '../../agents/public.js';
import { fileIconName, iconUrl, type IconManifest } from '../files/model/material-icons.js';

function tabFileName(tab: WorkspaceTab): string | null {
  if (tab.kind === 'edit') return tab.path;
  if (tab.kind === 'diff') return tab.relPath;
  if (tab.kind === 'markdown') return tab.path ?? `${tab.title}.md`;
  if (tab.kind === 'output') return tab.title;
  return null;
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
      : <Icon icon={HarnessGlyph} size="sm" color="inherit" />;
  }
  if (tab.kind === 'terminal') {
    return tab.launch.kind === 'agent' || tab.launch.kind === 'agent-session'
      ? <HarnessIcon harnessId={tab.launch.icon} label="" />
      : <Icon icon={ToolGlyph} size="sm" color="inherit" />;
  }
  if (tab.kind === 'browser') return <Icon icon={BrowserGlyph} size="sm" color="inherit" />;
  if (tab.kind === 'canvas') return <Icon icon={CanvasGlyph} size="sm" color="inherit" />;
  if (tab.kind === 'artifact') return <Icon icon={ArtifactsGlyph} size="sm" color="inherit" />;
  if (tab.kind === 'computer') return <Icon icon={ComputerGlyph} size="xsm" color="inherit" />;
  const fileName = tabFileName(tab);
  if (manifest && fileName) {
    return <img alt="" aria-hidden="true" className="size-4 shrink-0 object-contain" src={iconUrl(fileIconName(manifest, fileName))} />;
  }
  return <Icon icon={FileGlyph} size="sm" color="inherit" />;
}
