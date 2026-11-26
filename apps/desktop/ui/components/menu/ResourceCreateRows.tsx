import { ArtifactsGlyph, BrowserGlyph, CanvasGlyph, DocumentGlyph, ImportGlyph, VideoEditorGlyph } from '../icons/index.js';
import { PopoverMenuRow } from './PopoverMenu.js';

export interface ResourceCreateActions {
  onNewMarkdown: () => void;
  onNewBrowser: () => void;
  onNewCanvas: () => void;
  onNewEditor?: () => void;
  onImportMotion?: () => void;
  onNewArtifact?: () => void;
}

export function ResourceCreateRows({ actions, select, onMouseEnter }: {
  actions: ResourceCreateActions;
  select: (action: () => void) => void;
  onMouseEnter?: () => void;
}) {
  const rows = [
    ['New markdown', DocumentGlyph, actions.onNewMarkdown],
    ['New browser', BrowserGlyph, actions.onNewBrowser],
    ['New canvas', CanvasGlyph, actions.onNewCanvas],
    ['New editor', VideoEditorGlyph, actions.onNewEditor],
    ['Import motion...', ImportGlyph, actions.onImportMotion],
    ['New artifact', ArtifactsGlyph, actions.onNewArtifact],
  ] as const;
  return <>{rows.map(([label, icon, action]) => action &&
    <PopoverMenuRow key={label} label={label} icon={icon} onClick={() => select(action)} onMouseEnter={onMouseEnter} />,
  )}</>;
}
