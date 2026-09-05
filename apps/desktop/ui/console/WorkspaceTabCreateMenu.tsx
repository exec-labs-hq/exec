/**
 * Compact new-tab menu for the workspace strip.
 *
 * The harness list is intentionally drawn from the ready inventory rather than
 * a registry. A person sees only agents they can start now, never a long list
 * of unconfigured integrations.
 */
import { DocumentGlyph, ToolGlyph } from '../shared/icons.js';
import { HarnessIcon } from './HarnessIcon.js';
import { useReadyHarnesses } from './harness-inventory.js';
import { WorkspaceMenuDivider, WorkspaceMenuRow, WorkspacePopoverMenu } from './WorkspacePopoverMenu.js';

const MENU_WIDTH = 248;

export interface WorkspaceTabCreateMenuTarget {
  x: number;
  y: number;
}

export function WorkspaceTabCreateMenu({
  target,
  trigger,
  onDismiss,
  onNewTerminal,
  onNewMarkdown,
  onNewHarnessChat,
}: {
  target: WorkspaceTabCreateMenuTarget | null;
  trigger: () => HTMLElement | null;
  onDismiss: () => void;
  onNewTerminal: () => void;
  onNewMarkdown: () => void;
  onNewHarnessChat: (harnessId: string, modelId: string | null) => void;
}): React.JSX.Element | null {
  const { items: harnesses, status } = useReadyHarnesses();
  if (!target) return null;

  const invoke = (action: () => void): void => {
    action();
    onDismiss();
  };

  return (
    <WorkspacePopoverMenu
      target={target}
      width={MENU_WIDTH}
      ariaLabel="New workspace tab"
      trigger={trigger}
      onDismiss={onDismiss}
    >
      <WorkspaceMenuRow label="New Terminal" icon={ToolGlyph} onClick={() => invoke(onNewTerminal)} />
      <WorkspaceMenuRow label="New Markdown" icon={DocumentGlyph} onClick={() => invoke(onNewMarkdown)} />
      {/* Browser is deliberately omitted until it opens a working surface. */}
      <WorkspaceMenuDivider />
      {harnesses.length > 0 ? harnesses.map((harness) => (
        <button
          key={harness.harnessId}
          type="button"
          role="menuitem"
          onClick={() => invoke(() => onNewHarnessChat(
            harness.harnessId,
            harness.models.find((model) => model.isDefault)?.id ?? null,
          ))}
          className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left type-caption text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
        >
          <HarnessIcon harnessId={harness.harnessId} label="" />
          <span className="min-w-0 flex-1 truncate">{harness.displayName}</span>
        </button>
      )) : (
        <p className="px-2 py-2 type-hint normal-case tracking-normal text-muted-foreground">
          {status === 'loading' ? 'Loading configured agents…' : 'No configured coding agents'}
        </p>
      )}
    </WorkspacePopoverMenu>
  );
}
