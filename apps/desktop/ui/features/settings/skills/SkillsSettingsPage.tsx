import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  orchestrationInstallSkills,
  orchestrationListSkills,
  orchestrationSkillStatus,
  type Skill,
  type SkillInstallation,
} from '../../orchestration/public.js';
import { ToolGlyph } from '../../../components/icons/index.js';
import { SettingsButton, SettingsError, SettingsGroup, SettingsHeader } from '../primitives/public.js';
import { BUILTIN_SKILLS, groupSkillStatus, type SkillViewerTarget } from './model/skills.js';
import { SkillInstallationStatus } from './components/SkillInstallationStatus.js';
import { SkillRow } from './components/SkillRow.js';
import { SkillViewer } from './components/SkillViewer.js';
import { UserSkills } from './components/UserSkills.js';

/** Settings screen for bundled and person-authored worker Skills. */
export function SkillsSettingsPage(): React.JSX.Element {
  const [userSkills, setUserSkills] = useState<Skill[]>([]);
  const [builtInStatus, setBuiltInStatus] = useState<SkillInstallation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [viewer, setViewer] = useState<SkillViewerTarget | null>(null);
  const load = useCallback(async (): Promise<void> => {
    try {
      const [nextSkills, nextStatus] = await Promise.all([orchestrationListSkills(), orchestrationSkillStatus()]);
      setUserSkills(nextSkills);
      setBuiltInStatus(nextStatus);
      setError(null);
    } catch {
      setError('Skills are unavailable right now.');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const repair = async (): Promise<void> => {
    setRepairing(true);
    try {
      setBuiltInStatus(await orchestrationInstallSkills());
    } catch {
      setError('Exec could not publish its skills.');
    } finally {
      setRepairing(false);
    }
  };
  const statusByName = useMemo(() => groupSkillStatus(builtInStatus), [builtInStatus]);
  if (viewer) return <SkillViewer target={viewer} onBack={() => setViewer(null)} />;
  return (
    <>
      <SettingsHeader id="skills-heading" title="Skills" description="The skills your workspace publishes for compatible coding agents." icon={ToolGlyph} />
      {error && <SettingsError message={error} />}
      <SettingsGroup title="Exec skills" labelledBy="exec-skills-heading" action={<SettingsButton label="Repair" variant="quiet" busy={repairing} busyLabel="Publishing" onClick={() => void repair()} />}>
        {BUILTIN_SKILLS.map((skill) => (
          <SkillRow
            key={skill.name}
            title={skill.label}
            description={skill.description}
            status={<SkillInstallationStatus installs={statusByName.get(skill.name) ?? []} />}
            onOpen={() => setViewer({ kind: 'builtin', label: skill.label, name: skill.name })}
          />
        ))}
      </SettingsGroup>
      <UserSkills skills={userSkills} onChanged={load} onView={(skill) => setViewer({ kind: 'user', label: skill.name, body: skill.body })} onError={setError} />
    </>
  );
}
