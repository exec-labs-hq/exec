import type { ReactNode } from 'react';

import { SceneBrowserChrome } from './SceneBrowserChrome.js';
import { WindowControls } from './SceneWindow.js';

/** The same browser window and floating voice position carry through the voice lessons. */
export function PracticeBrowser({ title, path, children, bell, tools, keyboard }: {
  title: string; path: string; children: ReactNode; bell: ReactNode; tools?: ReactNode; keyboard?: ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex size-full min-h-0 min-w-0 flex-col">
      <div className="quiet-scrollbar flex min-h-0 flex-1 overflow-y-auto px-5 pt-5">
        <div className="mx-auto my-auto w-full min-w-0 max-w-[620px]">
          {tools && <div className="mb-3">{tools}</div>}
          <div className="flex min-w-0 flex-col overflow-hidden rounded-card border border-border-strong bg-background shadow-panel">
            <div aria-hidden="true" className="grid h-9 shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b border-border bg-sidebar">
              <WindowControls active />
              <span className="type-button font-medium text-muted-foreground">{title}</span>
            </div>
            <SceneBrowserChrome title={title} url={`https://preview.example/${path}`} />
            {children}
          </div>
          {keyboard && <div className="mt-3 flex justify-center">{keyboard}</div>}
        </div>
      </div>
      {/* Match the companion's 104pt card with its 8pt transparent window inset. */}
      <div className="flex h-30 shrink-0 items-end justify-end p-2">
        <div aria-label="Voice Bell" role="group" className="max-w-full">{bell}</div>
      </div>
    </div>
  );
}

export function PracticeShortcut({ keyLabel }: { keyLabel: string }): React.JSX.Element {
  return (
    <div
      data-testid="onboarding-idle-pill"
      className="inline-flex h-9 w-fit max-w-full items-center rounded-dock border border-border bg-floating-panel px-4 shadow-floating"
    >
      <span className="truncate whitespace-nowrap type-hint normal-case tracking-normal text-muted-foreground">
        {`Hold ${keyLabel} and speak`}
      </span>
    </div>
  );
}
