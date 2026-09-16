import { useState } from 'react';

import {
  orchestrationDeleteSkill,
  orchestrationPublishSkill,
  orchestrationSaveSkill,
  type Skill,
} from '../../../orchestration/public.js';
import { SettingsButton, SettingsGroup } from '../../primitives/public.js';
import { skillErrorMessage, skillFirstLine } from '../model/skills.js';
import { SkillEditor, type SkillEditorValue } from './SkillEditor.js';
import { SkillRow } from './SkillRow.js';

interface UserSkillsProps {
  skills: Skill[];
  onChanged: () => Promise<void>;
  onView: (skill: Skill) => void;
  onError: (message: string) => void;
}

/** Person-authored skill editor and publish/remove controls. */
export function UserSkills({ skills, onChanged, onView, onError }: UserSkillsProps): React.JSX.Element {
  const [editing, setEditing] = useState<SkillEditorValue | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const save = async (): Promise<void> => {
    if (!editing) return;
    try {
      await orchestrationSaveSkill({ id: editing.id, name: editing.name, body: editing.body });
      setEditing(null);
      await onChanged();
    } catch (caught) {
      onError(skillErrorMessage(caught, 'That skill could not be saved.'));
    }
  };
  const remove = async (skillId: string): Promise<void> => {
    try {
      await orchestrationDeleteSkill(skillId);
      await onChanged();
    } catch (caught) {
      onError(skillErrorMessage(caught, 'That skill could not be removed.'));
    }
  };
  const publish = async (skillId: string): Promise<void> => {
    setBusyId(skillId);
    try {
      await orchestrationPublishSkill(skillId);
    } catch (caught) {
      onError(skillErrorMessage(caught, 'That skill could not be published.'));
    } finally {
      setBusyId(null);
    }
  };
  return (
    <SettingsGroup title="Your skills" labelledBy="user-skills-heading" action={<SettingsButton label="Create skill" variant="quiet" onClick={() => setEditing({ id: null, name: '', body: '' })} />}>
      {editing && <div className="border-b border-border bg-card/40 px-3.5 py-3"><SkillEditor value={editing} onChange={setEditing} onCancel={() => setEditing(null)} onSave={save} /></div>}
      {skills.length === 0 && !editing ? (
        <div className="px-3.5 py-4">
          <p className="type-caption font-medium text-foreground">No skills yet.</p>
          <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">Write a skill to reuse the same instructions across roles, and publish it for compatible agents.</p>
        </div>
      ) : skills.map((skill) => editing?.id === skill.id ? null : (
        <SkillRow
          key={skill.id}
          title={skill.name}
          description={skillFirstLine(skill.body)}
          onOpen={() => onView(skill)}
          actions={(
            <>
              <SettingsButton label="Publish" variant="quiet" busy={busyId === skill.id} busyLabel="Publishing" onClick={() => void publish(skill.id)} />
              <SettingsButton label="Edit" variant="quiet" onClick={() => setEditing({ id: skill.id, name: skill.name, body: skill.body })} />
              <SettingsButton label="Remove" variant="danger" onClick={() => void remove(skill.id)} />
            </>
          )}
        />
      ))}
    </SettingsGroup>
  );
}
