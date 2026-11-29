import { Icon, type IconType } from '@astryxdesign/core/Icon';

import {
  CanvasGlyph, ConversationsGlyph, HomeGlyph, LoopGlyph, MediaLibraryGlyph, MemoryGlyph, MicGlyph, PlanGlyph,
  VideoEditorGlyph,
} from '../../../components/icons/index.js';

/** Every place in Exec, named as the rail and tab menu name them. */
const EVERYTHING: ReadonlyArray<{ title: string; detail: string; glyph: IconType }> = [
  { title: 'Home', detail: 'Ask a bot or open a project', glyph: HomeGlyph },
  { title: 'Voice', detail: 'Talk or dictate from any app', glyph: MicGlyph },
  { title: 'Chats', detail: 'Coding agents with a browser and terminal', glyph: ConversationsGlyph },
  { title: 'Canvas', detail: 'Design screens and flows with an agent', glyph: CanvasGlyph },
  { title: 'Video editor', detail: 'Cut, caption, and animate', glyph: VideoEditorGlyph },
  { title: 'Plans', detail: 'See what agents are building', glyph: PlanGlyph },
  { title: 'Loops', detail: 'Run work on a schedule', glyph: LoopGlyph },
  { title: 'Memory', detail: 'What Exec remembers about you', glyph: MemoryGlyph },
  { title: 'Library', detail: 'Files, generations, and canvases', glyph: MediaLibraryGlyph },
];
export interface ReadyBodyProps {
  error?: string | null;
  note?: string | null;
}

/** The whole product on one list, so the last step doubles as a map. */
export function ReadyBody({ note }: ReadyBodyProps): React.JSX.Element {
  return (
    <div className="flex flex-col gap-3">
      <ul aria-label="Everything in Exec" className="divide-rows overflow-hidden rounded-card border border-border">
        {EVERYTHING.map((item) => (
          <li key={item.title} className="flex items-center gap-2.5 px-2.5 py-1.5">
            <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
              <Icon icon={item.glyph} size="xsm" color="inherit" />
            </span>
            <span className="shrink-0 type-caption font-medium text-foreground">{item.title}</span>
            <span className="min-w-0 truncate type-hint normal-case tracking-normal text-muted-foreground">{item.detail}</span>
          </li>
        ))}
      </ul>
      {note ? <p className="type-hint normal-case tracking-normal text-muted-foreground">{note}</p> : null}
    </div>
  );
}
