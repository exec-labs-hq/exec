import { useState } from 'react';

import { SettingsButton, SettingsInput } from '../../primitives/public.js';

export interface SkillEditorValue {
  id: string | null;
  name: string;
  body: string;
}

interface SkillEditorProps {
  value: SkillEditorValue;
  onChange: (next: SkillEditorValue) => void;
  onCancel: () => void;
  onSave: () => Promise<void>;
}

/** Authoring form for a skill. Saving stays disabled only while its request settles. */
export function SkillEditor({ value, onChange, onCancel, onSave }: SkillEditorProps): React.JSX.Element {
  const [saving, setSaving] = useState(false);
  return (
    <div className="grid gap-2.5">
      <label className="grid gap-1">
        <span className="type-hint normal-case tracking-normal text-muted-foreground">Name</span>
        <SettingsInput id="skill-name" value={value.name} onChange={(name) => onChange({ ...value, name })} />
      </label>
      <label className="grid gap-1">
        <span className="type-hint normal-case tracking-normal text-muted-foreground">Instructions (Markdown)</span>
        <textarea
          value={value.body}
          onChange={(event) => onChange({ ...value, body: event.target.value })}
          rows={8}
          className="w-full rounded-sm border border-border bg-card px-2 py-1.5 type-transcript font-mono text-foreground outline-none focus:border-border-strong"
        />
      </label>
      <div className="flex items-center justify-end gap-1.5">
        <SettingsButton label="Cancel" variant="quiet" onClick={onCancel} />
        <SettingsButton
          label={value.id ? 'Save' : 'Create'}
          variant="primary"
          busy={saving}
          busyLabel="Saving"
          onClick={() => { setSaving(true); void onSave().finally(() => setSaving(false)); }}
        />
      </div>
    </div>
  );
}
