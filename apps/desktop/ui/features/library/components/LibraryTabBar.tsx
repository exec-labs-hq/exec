import { useRef, type KeyboardEvent } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { ArtifactsGlyph, BrainstormModeGlyph, CanvasGlyph, DocumentGlyph, HomeGlyph } from '../../../components/icons/index.js';
import type { LibraryTabCounts } from '../model/filter-items.js';
import type { LibraryTab } from '../model/types.js';

const TABS: ReadonlyArray<{ id: LibraryTab; label: string; icon: IconType; countKey?: keyof LibraryTabCounts }> = [
  { id: 'overview', label: 'Overview', icon: HomeGlyph },
  { id: 'files', label: 'Files', icon: DocumentGlyph, countKey: 'files' },
  { id: 'generation', label: 'Generations', icon: BrainstormModeGlyph, countKey: 'generation' },
  { id: 'artifact', label: 'Artifacts', icon: ArtifactsGlyph, countKey: 'artifact' },
  { id: 'canvas', label: 'Canvases', icon: CanvasGlyph, countKey: 'canvas' },
];

export function LibraryTabBar({
  activeTab,
  counts,
  hideCounts = false,
  onTabChange,
}: {
  activeTab: LibraryTab;
  counts: LibraryTabCounts;
  hideCounts?: boolean;
  onTabChange: (tab: LibraryTab) => void;
}): React.JSX.Element {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (event: KeyboardEvent, index: number) => {
    const nextIndex = event.key === 'ArrowRight'
      ? (index + 1) % TABS.length
      : event.key === 'ArrowLeft'
        ? (index + TABS.length - 1) % TABS.length
        : event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? TABS.length - 1
            : null;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = TABS[nextIndex];
    if (nextTab) {
      onTabChange(nextTab.id);
      tabRefs.current[nextIndex]?.focus();
    }
  };

  return (
    <div className="w-full overflow-x-auto">
      <div role="tablist" aria-label="Library views" className="flex w-max min-w-full items-center justify-start gap-6 border-b border-border">
          {TABS.map((tab, index) => {
            const isSelected = activeTab === tab.id;
            const count = tab.countKey ? counts[tab.countKey] : undefined;
            return (
              <button
                key={tab.id}
                ref={element => { tabRefs.current[index] = element; }}
                type="button"
                role="tab"
                id={`library-tab-${tab.id}`}
                aria-selected={isSelected}
                aria-controls="library-tab-panel"
                tabIndex={isSelected ? 0 : -1}
                onClick={() => onTabChange(tab.id)}
                onKeyDown={event => handleKeyDown(event, index)}
                className={`-mb-px inline-flex shrink-0 items-center justify-between gap-2 border-b-2 px-1 pb-3 pt-1 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  isSelected
                    ? 'border-primary text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                <span className="inline-flex items-center gap-2">
                  <Icon icon={tab.icon} size="xsm" color="inherit" />
                  <span>{tab.label}</span>
                </span>
                {!hideCounts && count !== undefined && (
                  <span
                    className={`ml-auto inline-flex min-w-4 items-center justify-center rounded-pill px-1.5 py-0.5 text-[10px] font-medium leading-none tabular-nums ${
                      isSelected ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
      </div>
    </div>
  );
}
