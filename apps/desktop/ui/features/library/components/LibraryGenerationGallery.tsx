import type { LibraryItem, LibraryLocation, LibraryProjectGroup } from '../model/types.js';
import { LibraryGenerationCard } from './LibraryGenerationCard.js';
import { LibraryCollapsibleProjectGroup } from './LibraryCollapsibleProjectGroup.js';

export function LibraryGenerationGallery({ groups, locationByKey, openingId, onOpen }: {
  groups: readonly LibraryProjectGroup[];
  locationByKey: ReadonlyMap<string, LibraryLocation>;
  openingId: string | null;
  onOpen: (item: LibraryItem) => void;
}): React.JSX.Element {
  return (
    <div aria-label="Generated media" className="space-y-4">
      {groups.map(group => (
        <LibraryCollapsibleProjectGroup key={group.repositoryId} group={group} openingId={openingId} onOpen={onOpen}>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {group.items.map(item => (
              <LibraryGenerationCard key={item.id} item={item} location={locationByKey.get(item.locationKey)}
                opening={openingId === item.id} onOpen={() => onOpen(item)} />
            ))}
          </div>
        </LibraryCollapsibleProjectGroup>
      ))}
    </div>
  );
}
