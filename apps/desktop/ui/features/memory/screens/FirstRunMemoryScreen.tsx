import { MemoryGlyph } from '../../../components/icons/index.js';
import {
  SettingsButton,
  SettingsGroup,
  SettingsHeader,
  SettingsRow,
} from '../../settings/public.js';

export interface FirstRunMemoryScreenProps {
  onDismiss: () => void;
  onChooseSources: () => void;
}

export function FirstRunMemoryScreen({
  onDismiss,
  onChooseSources,
}: FirstRunMemoryScreenProps): React.JSX.Element {
  return (
    <div className="flex flex-col gap-6">
      <SettingsHeader
        title="Memory"
        description="Reuse lessons from your coding-agent sessions."
        icon={MemoryGlyph}
      />

      <SettingsGroup title="Set up memory">
        <div className="flex flex-col gap-4 p-3.5">
          <p className="type-caption text-foreground">
            Exec can collect visible messages, tool activity, and outcomes from the supported
            coding agents on this Mac. Hidden reasoning is not stored. Nothing is imported until you
            choose.
          </p>
          <div className="flex items-center justify-end gap-2">
            <SettingsButton label="Not now" variant="secondary" onClick={onDismiss} />
            <SettingsButton
              label="Choose memory sources"
              variant="primary"
              onClick={onChooseSources}
            />
          </div>
        </div>
      </SettingsGroup>

      <SettingsGroup title="How it works">
        <SettingsRow
          title="1  Exec keeps trajectory evidence locally."
          description="Sessions are ingested into local SQLite storage with FTS5 lexical search."
        />
        <SettingsRow
          title="2  Proposed lessons wait for your review."
          description="Automated heuristics and agent tools propose candidates that stay pending until approved."
        />
        <SettingsRow
          title="3  Only approved memories are returned to coding agents."
          description="Coding agents can only search and retrieve lessons you have explicitly approved."
        />
      </SettingsGroup>
    </div>
  );
}
