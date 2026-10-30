import { ComposerAttachments } from './ComposerAttachments.js';
import { ComposerCommandPalette } from './ComposerCommandPalette.js';
import { ComposerDropOverlay } from './ComposerDropOverlay.js';
import { ComposerMentionPalette } from './ComposerMentionPalette.js';
import { ComposerInput } from './ComposerInput.js';
import { ComposerSelectorRow } from './ComposerSelectorRow.js';
import { ComposerToolsPanel } from './ComposerToolsPanel.js';
import { ComposerStatusStrip } from './ComposerStatusStrip.js';
import { ComposerOperationStrip } from './ComposerOperationStrip.js';
import { useHarnessComposerController } from '../hooks/useHarnessComposerController.js';
import type { HarnessComposerProps } from '../model/contracts.js';

/** Final Composer view adapter over its controller and presentational leaves. */
export function HarnessComposer(props: HarnessComposerProps): React.JSX.Element {
  const controller = useHarnessComposerController(props);
  return (
    <>
      <ComposerOperationStrip status={props.operationStatus ?? null} />
      <ComposerStatusStrip {...controller.statusStrip} />
      {controller.tools && <ComposerToolsPanel layout={controller.input.layout} {...controller.tools.panel} />}
      <form {...controller.form} aria-label="Prompt composer">
        {controller.commandPalette && <ComposerCommandPalette {...controller.commandPalette} />}
        {controller.mentionPalette && <ComposerMentionPalette {...controller.mentionPalette} />}
        <ComposerSelectorRow {...controller.selector} />
        <ComposerDropOverlay {...controller.dropOverlay} />
        <ComposerAttachments {...controller.attachments} />
        <ComposerInput {...controller.input} tools={controller.tools?.button} />
        {controller.notice && (
          <div
            className="absolute bottom-[calc(100%+8px)] right-0 z-40 rounded-sm border border-border-strong bg-card px-3 py-2 type-caption text-foreground shadow-panel"
            role="status"
            aria-live="polite"
          >
            {controller.notice}
          </div>
        )}
      </form>
    </>
  );
}
