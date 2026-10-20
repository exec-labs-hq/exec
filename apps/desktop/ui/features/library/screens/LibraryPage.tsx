import { useEffect, useRef, useState } from 'react';
import type { Workspace } from '../../../entities/workspace/model/workspace.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { useLibraryCatalogue } from '../runtime/useLibraryCatalogue.js';
import type { LibraryFilters, LibraryItem, LibraryLocation } from '../model/types.js';
import { LibraryView } from './LibraryView.js';

export interface LibraryPageProps {
  active: boolean;
  userId: string | null;
  workspace: Workspace;
  activeThreadId: string | null;
  workspaceTabs: WorkspaceTabsState;
  workspaceTabsByThreadRef: { current: Record<string, WorkspaceTabsState> };
  onOpen: (item: LibraryItem, location: LibraryLocation) => Promise<void>;
  onOpenBrowserUrl?: (item: LibraryItem, location: LibraryLocation, url: string) => Promise<void>;
  openingId: string | null;
  error: string | null;
}

/** Stays mounted behind the workspace so returning restores the person's browse context. */
export function LibraryPage(props: LibraryPageProps): React.JSX.Element | null {
  const visited = useRef(false);
  if (props.active) visited.current = true;
  return visited.current ? <LibraryPageContent {...props} /> : null;
}

function LibraryPageContent(props: LibraryPageProps): React.JSX.Element {
  const [filters, setFilters] = useState<LibraryFilters>({
    repositoryId: null,
    tab: 'overview',
    query: '',
  });
  const scrollTopRef = useRef(0);

  useEffect(() => {
    setFilters(current => {
      if (!current.repositoryId) return current;
      if (props.workspace.repositories.some(repo => repo.id === current.repositoryId)) {
        return current;
      }
      return { ...current, repositoryId: null };
    });
  }, [props.workspace.repositories]);

  const catalogue = useLibraryCatalogue({ ...props, filters, enabled: props.active });
  const locationFor = (item: LibraryItem) =>
    catalogue.locations.find(value => value.key === item.locationKey);

  return (
    <section className="min-h-0 flex-1 overflow-hidden" hidden={!props.active}>
      <LibraryView
        locations={catalogue.locations}
        items={catalogue.items}
        filters={filters}
        onFiltersChange={next => {
          scrollTopRef.current = 0;
          setFilters(next);
        }}
        loading={catalogue.loading}
        errors={catalogue.errors}
        truncated={catalogue.truncated}
        onRetry={catalogue.refresh}
        openingId={props.openingId}
        error={props.error}
        scrollTop={scrollTopRef.current}
        onScrollTopChange={
          props.active && !catalogue.loading
            ? next => {
                scrollTopRef.current = next;
              }
            : undefined
        }
        onOpen={item => {
          const location = locationFor(item);
          if (!location) return;
          void props.onOpen(item, location);
        }}
        onOpenBrowserUrl={(item, location, url) => {
          void props.onOpenBrowserUrl?.(item, location, url);
        }}
      />
    </section>
  );
}
