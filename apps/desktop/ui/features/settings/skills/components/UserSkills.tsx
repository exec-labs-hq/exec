import { useEffect, useRef, useState } from 'react';
import { useLeaveGuard } from '../../../../components/navigation-guard/public.js';
import {
  orchestrationDeleteSkill,
  orchestrationGetSkill,
  orchestrationPublishSkill,
  orchestrationSaveSkill,
  type Skill,
  type SkillSummary,
} from '../../../orchestration/public.js';
import { SettingsButton, SettingsGroup } from '../../primitives/public.js';
import { skillErrorMessage, skillFirstLine } from '../model/skills.js';
import { SkillEditor, type SkillEditorValue } from './SkillEditor.js';
import { SkillRow } from './SkillRow.js';

interface UserSkillsProps {
  skills: SkillSummary[];
  onChanged: () => Promise<void>;
  onView: (skill: Skill) => void;
  onError: (message: string) => void;
}

/** Person-authored skill editor and publish/remove controls. */
export function UserSkills({ skills, onChanged, onView, onError }: UserSkillsProps): React.JSX.Element {
  const [editing, setEditing] = useState<SkillEditorValue | null>(null);
  const [baseline, setBaseline] = useState<{ name: string; body: string }>({ name: '', body: '' });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const intentEpochRef = useRef(0);
  const isDirty = editing !== null && (editing.name !== baseline.name || editing.body !== baseline.body);
  useLeaveGuard(async () => (isDirty ? 'unsaved' : 'allow'));

  useEffect(() => () => {
    intentEpochRef.current += 1;
  }, []);

  const cancelPendingOpen = (): void => {
    intentEpochRef.current += 1;
    setOpeningId(null);
  };

  const save = async (): Promise<void> => {
    if (!editing) return;
    cancelPendingOpen();
    try {
      await orchestrationSaveSkill({ id: editing.id, name: editing.name, body: editing.body });
      setEditing(null);
      await onChanged();
    } catch (caught) {
      onError(skillErrorMessage(caught, 'That skill could not be saved.'));
    }
  };
  const remove = async (skillId: string): Promise<void> => {
    if (openingId === skillId) cancelPendingOpen();
    try {
      await orchestrationDeleteSkill(skillId);
      setEditing((current) => (current?.id === skillId ? null : current));
      await onChanged();
    } catch (caught) {
      onError(skillErrorMessage(caught, 'That skill could not be removed.'));
    }
  };
  /** The body is read only now, when the person opens the skill. */
  const open = async (skillId: string, then: (skill: Skill) => void): Promise<void> => {
    const epoch = ++intentEpochRef.current;
    setOpeningId(skillId);
    try {
      const skill = await orchestrationGetSkill(skillId);
      if (intentEpochRef.current !== epoch) return;
      then(skill);
    } catch (caught) {
      if (intentEpochRef.current !== epoch) return;
      onError(skillErrorMessage(caught, 'That skill could not be opened.'));
    } finally {
      if (intentEpochRef.current === epoch) {
        setOpeningId(null);
      }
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
    <SettingsGroup
      title="Your skills"
      labelledBy="user-skills-heading"
      action={<SettingsButton label="Create skill" variant="quiet" onClick={() => { cancelPendingOpen(); setBaseline({ name: '', body: '' }); setEditing({ id: null, name: '', body: '' }); }} />}
    >
      {editing && (
        <div className="border-b border-border bg-card/40 px-3.5 py-3">
          <SkillEditor value={editing} onChange={setEditing} onCancel={() => { cancelPendingOpen(); setEditing(null); }} onSave={save} />
        </div>
      )}
      {skills.length === 0 && !editing ? (
        <div className="px-3.5 py-4">
          <p className="type-caption font-medium text-foreground">No skills yet.</p>
          <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">Write a skill to reuse the same instructions across roles, and publish it for compatible agents.</p>
        </div>
      ) : skills.map((skill) => editing?.id === skill.id ? null : (
        <SkillRow
          key={skill.id}
          title={skill.name}
          description={skillFirstLine(skill.preview)}
          onOpen={() => void open(skill.id, onView)}
          actions={(
            <>
              <SettingsButton label="Publish" variant="quiet" busy={busyId === skill.id} busyLabel="Publishing" onClick={() => void publish(skill.id)} />
              <SettingsButton label="Edit" variant="quiet" busy={openingId === skill.id} busyLabel="Opening" onClick={() => void open(skill.id, (full) => { setBaseline({ name: full.name, body: full.body }); setEditing({ id: full.id, name: full.name, body: full.body }); })} />
              <SettingsButton label="Remove" variant="danger" onClick={() => void remove(skill.id)} />
            </>
          )}
        />
      ))}
    </SettingsGroup>
  );
}
