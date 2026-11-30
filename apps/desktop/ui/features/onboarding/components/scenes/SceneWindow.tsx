import { Icon } from '@astryxdesign/core/Icon';
import type { ReactNode } from 'react';

import {
  FolderGlyph, HomeGlyph, LoopGlyph, MediaLibraryGlyph, MemoryGlyph, NotificationGlyph, PlanGlyph, SearchRowGlyph,
} from '../../../../components/icons/index.js';
import { BotAvatar } from '../../../../components/BotAvatar.js';
import { RailButton } from '../../../../components/layout/RailButton.js';
import { useSceneBot } from './bot-context.js';

export type SceneRoute = 'home' | 'plans';

const noop = (): void => undefined;

/** The rail rows in the Console's order, with the Console's own icons. */
const RAIL = [
  { id: 'home', label: 'Home', icon: <Icon icon={HomeGlyph} size="sm" color="inherit" /> },
  { id: 'search', label: 'Search', icon: <Icon icon={SearchRowGlyph} size="sm" color="inherit" /> },
  { id: 'inbox', label: 'Inbox', icon: <Icon icon={NotificationGlyph} size="sm" color="inherit" /> },
  { id: 'library', label: 'Library', icon: <Icon icon={MediaLibraryGlyph} size="sm" color="inherit" /> },
  { id: 'memory', label: 'Memory', icon: <Icon icon={MemoryGlyph} size="sm" color="inherit" /> },
  { id: 'plans', label: 'Plans', icon: <Icon icon={PlanGlyph} size="sm" color="inherit" /> },
  { id: 'loops', label: 'Loops', icon: <Icon icon={LoopGlyph} size="sm" color="inherit" /> },
] as const;

const PROJECTS = ['storefront', 'docs-site', 'mobile-app'] as const;

export interface SceneWindowProps {
  /** Shows the left rail with this row selected. Absent for a workspace that has the rail closed. */
  route?: SceneRoute;
  /** What sits in the rail's voice dock, exactly where the Console docks a call or a dictation. */
  dock?: ReactNode;
  /** The workspace tab strip, which shares the top row with the window buttons when the rail is closed. */
  tabs?: ReactNode;
  children: ReactNode;
}

/**
 * An Exec window for a step's picture, assembled from the Console's real rail and surfaces.
 *
 * Pictures are not controls: the frame is `inert` and hidden from assistive technology, so nothing
 * inside can take focus, be clicked, or be announced. The step's own words say what it shows.
 */
export function SceneWindow({ route, dock, tabs, children }: SceneWindowProps): React.JSX.Element {
  return (
    <div
      aria-hidden="true"
      inert
      className="flex size-full select-none overflow-hidden rounded-card border border-border-strong bg-sidebar shadow-floating"
    >
      {route ? <SceneRail route={route} dock={dock} /> : null}
      <div className="flex min-w-0 flex-1 flex-col border-l border-border bg-background first:border-l-0">
        {route ? tabs ?? null : (
          <div className="flex shrink-0 items-stretch">
            <WindowControls />
            <div className="min-w-0 flex-1">{tabs}</div>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

/** Decorative macOS window controls for onboarding scenes. */
export function WindowControls({ active = false }: { active?: boolean }): React.JSX.Element {
  return (
    <div aria-hidden="true" className="flex h-9 shrink-0 items-center gap-2 px-3.5">
      <span className={`size-3 rounded-full ${active ? 'bg-danger' : 'bg-border-strong'}`} />
      <span className={`size-3 rounded-full ${active ? 'bg-warning' : 'bg-border-strong'}`} />
      <span className={`size-3 rounded-full ${active ? 'bg-success' : 'bg-border-strong'}`} />
    </div>
  );
}

function SceneRail({ route, dock }: { route: SceneRoute; dock: ReactNode }): React.JSX.Element {
  const bot = useSceneBot();
  return (
    <div className="flex w-[216px] shrink-0 flex-col">
      <WindowControls />
      <div className="flex min-h-0 flex-1 flex-col gap-1 px-2.5 pb-3">
        <div className="flex flex-col gap-0.5">
          {RAIL.map((row) => (
            <RailButton key={row.id} active={row.id === route} collapsed={false} icon={row.icon} label={row.label} onClick={noop} />
          ))}
        </div>
        {bot ? (
          <>
            <p className="mt-3 px-2 type-hint normal-case tracking-normal text-muted-foreground">Bots</p>
            <span className="flex items-center gap-2 rounded-sm bg-muted px-2 py-1">
              <BotAvatar preset={bot.appearance} size="xs" lively={false} />
              <span className="truncate text-[13px] font-medium text-foreground">{bot.name}</span>
            </span>
          </>
        ) : null}
        <p className="mt-3 px-2 type-hint normal-case tracking-normal text-muted-foreground">Projects</p>
        <div className="flex flex-col gap-0.5">
          {PROJECTS.map((name) => (
            <span key={name} className="flex items-center gap-1.5 rounded-sm px-2 py-1 text-muted-foreground">
              <Icon icon={FolderGlyph} size="xsm" color="inherit" />
              <span className="truncate text-[13px] font-medium text-foreground">{name}</span>
            </span>
          ))}
        </div>
        {dock ? <div className="mt-auto flex flex-col gap-1.5 pt-1">{dock}</div> : null}
      </div>
    </div>
  );
}
