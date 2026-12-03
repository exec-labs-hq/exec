import { Icon } from '@astryxdesign/core/Icon';
import { Selector } from '@astryxdesign/core/Selector';
import { TextInput } from '@astryxdesign/core/TextInput';
import type { Ref } from 'react';

import { ModeToggle } from '../../../components/ModeToggle.js';
import { ActivityGlyph, ClockGlyph, ComputerGlyph, KeyboardGlyph, MicGlyph, SearchGlyph } from '../../../components/icons/index.js';
import { boundHistorySearch, HISTORY_DATES, type VoiceHistoryFilters as Filters } from '../model/voice-history.js';

const kinds = [
  { value: 'all', label: 'All', glyph: ActivityGlyph },
  { value: 'dictation', label: 'Dictation', glyph: KeyboardGlyph },
  { value: 'voice', label: 'Voice', glyph: MicGlyph },
] as const;
const dateOptions = [...HISTORY_DATES];
const selectWidth = 'quiet-selector min-w-0 @xl:w-36';

export function VoiceHistoryFilters({ filters, apps, onChange, searchRef }: {
  filters: Filters;
  apps: string[];
  onChange: (filters: Filters) => void;
  searchRef: Ref<HTMLInputElement>;
}): React.JSX.Element {
  // A selected app can disappear from the catalog after its last entry is deleted.
  const appNames = filters.appName && !apps.includes(filters.appName) ? [filters.appName, ...apps] : apps;
  return (
    <div className="mb-5 grid grid-cols-2 items-center gap-2 @xl:flex @xl:flex-wrap @xl:gap-3" role="group" aria-label="Voice history filters">
      <div className="col-span-2 min-w-0 @xl:basis-full @3xl:max-w-80 @3xl:basis-52 @3xl:grow">
        <TextInput
          ref={searchRef}
          label="Search transcripts"
          isLabelHidden
          placeholder="Search transcripts"
          autoComplete="off"
          size="sm"
          width="100%"
          hasClear
          startIcon={<Icon icon={SearchGlyph} size="xsm" color="inherit" />}
          value={filters.search}
          onChange={(search) => onChange({ ...filters, search: boundHistorySearch(search) })}
        />
      </div>
      <ModeToggle
        ariaLabel="Transcript type"
        value={filters.kind}
        items={kinds}
        onChange={(kind) => onChange({ ...filters, kind })}
        className="col-span-2 w-full max-w-full [&_button>svg]:hidden @xs:[&_button>svg]:block @xl:w-56"
        showLabels
      />
      {appNames.length > 0 && (
        <div className={selectWidth}>
          <Selector
            label="Filter by app"
            isLabelHidden
            size="sm"
            width="100%"
            startIcon={<Icon icon={ComputerGlyph} size="xsm" color="inherit" />}
            value={filters.appName ? `app:${filters.appName}` : 'all'}
            options={[{ value: 'all', label: 'All apps' }, ...appNames.map((app) => ({ value: `app:${app}`, label: app }))]}
            onChange={(value) => onChange({ ...filters, appName: value === 'all' ? '' : value.slice(4) })}
          />
        </div>
      )}
      <div className={selectWidth}>
        <Selector
          label="Filter by date"
          isLabelHidden
          size="sm"
          width="100%"
          startIcon={<Icon icon={ClockGlyph} size="xsm" color="inherit" />}
          value={filters.date}
          options={dateOptions}
          onChange={(value) => {
            const date = HISTORY_DATES.find((option) => option.value === value);
            if (date) onChange({ ...filters, date: date.value });
          }}
        />
      </div>
    </div>
  );
}
