import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  orchestrationInstallSkills,
  orchestrationListAllSkills,
  orchestrationListSkills,
  orchestrationSkillStatus,
  type DiscoveredSkill,
  type SkillSummary,
  type SkillInstallation,
} from '../../orchestration/public.js';
import { SkillsGlyph } from '../../../components/icons/index.js';
import {
  SettingsButton,
  SettingsEmpty,
  SettingsError,
  SettingsGroup,
  SettingsHeader,
  SettingsSegmented,
  SettingsStatus,
} from '../primitives/public.js';
import {
  BUILTIN_SKILLS,
  groupSkillStatus,
  skillSourcesLabel,
  type SkillViewerTarget,
} from './model/skills.js';
import { SkillInstallationStatus } from './components/SkillInstallationStatus.js';
import { SkillRow } from './components/SkillRow.js';
import { SkillViewer } from './components/SkillViewer.js';
import { UserSkills } from './components/UserSkills.js';

type SkillsViewMode = 'exec' | 'all';

/** Settings screen for bundled, repository, and person-authored worker Skills. */
export function SkillsSettingsPage(): React.JSX.Element {
  const [viewMode, setViewMode] = useState<SkillsViewMode>('exec');
  const [userSkills, setUserSkills] = useState<SkillSummary[]>([]);
  const [builtInStatus, setBuiltInStatus] = useState<SkillInstallation[]>([]);
  const [allSkills, setAllSkills] = useState<DiscoveredSkill[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [viewer, setViewer] = useState<SkillViewerTarget | null>(null);
  const viewModeRef = useRef<SkillsViewMode>('exec');
  const viewerOpenRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const changeViewMode = (next: SkillsViewMode): void => {
    viewModeRef.current = next;
    setViewMode(next);
  };

  const openViewer = (target: SkillViewerTarget): void => {
    viewerOpenRef.current = true;
    setViewer(target);
  };

  const closeViewer = (): void => {
    viewerOpenRef.current = false;
    setViewer(null);
  };

  const load = useCallback(async (): Promise<void> => {
    try {
      const [nextSkills, nextStatus, nextAllSkills] = await Promise.all([
        orchestrationListSkills(),
        orchestrationSkillStatus(),
        orchestrationListAllSkills(),
      ]);
      setUserSkills(nextSkills);
      setBuiltInStatus(nextStatus);
      setAllSkills(nextAllSkills);
      setError(null);
    } catch {
      setError('Skills are unavailable right now.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = async (): Promise<void> => {
    setRefreshing(true);
    try {
      const [nextStatus, nextSkills, nextAllSkills] = await Promise.all([
        orchestrationInstallSkills(),
        orchestrationListSkills(),
        orchestrationListAllSkills(),
      ]);
      setBuiltInStatus(nextStatus);
      setUserSkills(nextSkills);
      setAllSkills(nextAllSkills);
      setError(null);
    } catch {
      setError('Exec could not refresh skills.');
    } finally {
      setRefreshing(false);
    }
  };

  const statusByName = useMemo(() => groupSkillStatus(builtInStatus), [builtInStatus]);

  if (viewer) return <SkillViewer target={viewer} onBack={closeViewer} />;

  return (
    <>
      <SettingsHeader
        id="skills-heading"
        title="Skills"
        description="The skills your workspace publishes for compatible coding agents."
        icon={SkillsGlyph}
        actions={
          <div className="flex items-center gap-2">
            <SettingsSegmented<SkillsViewMode>
              value={viewMode}
              options={[
                { value: 'exec', label: 'Exec skills' },
                { value: 'all', label: 'All skills' },
              ]}
              onChange={changeViewMode}
              ariaLabel="Skills view mode"
            />
            <SettingsButton
              label="Refresh"
              variant="quiet"
              busy={refreshing}
              busyLabel="Refreshing"
              onClick={() => void refresh()}
            />
          </div>
        }
      />
      {error && <SettingsError message={error} />}

      {viewMode === 'exec' ? (
        <>
          <SettingsGroup title="Exec skills" labelledBy="exec-skills-heading">
            {BUILTIN_SKILLS.map((skill) => (
              <SkillRow
                key={skill.name}
                title={skill.label}
                description={skill.description}
                status={<SkillInstallationStatus installs={statusByName.get(skill.name) ?? []} />}
                onOpen={() => openViewer({ kind: 'builtin', label: skill.label, name: skill.name })}
              />
            ))}
          </SettingsGroup>
          <UserSkills
            skills={userSkills}
            onChanged={load}
            onView={(skill) => {
              if (!mountedRef.current || viewModeRef.current !== 'exec' || viewerOpenRef.current) return;
              openViewer({ kind: 'user', label: skill.name, body: skill.body });
            }}
            onError={setError}
          />
        </>
      ) : (
        <SettingsGroup
          title="All skills"
          labelledBy="all-skills-heading"
          note={allSkills.length > 0 ? `${allSkills.length} skills` : undefined}
        >
          {allSkills.length === 0 ? (
            <SettingsEmpty
              title="No skills found"
              description="No skills were discovered in .agents or .claude folders."
            />
          ) : (
            allSkills.map((skill) => (
              <SkillRow
                key={skill.name}
                title={skill.label}
                description={skill.description}
                status={
                  <SettingsStatus
                    label={skillSourcesLabel(skill.sources)}
                    tone={skill.sources.length > 1 ? 'success' : 'neutral'}
                  />
                }
                onOpen={() => openViewer({ kind: 'discovered', label: skill.label, name: skill.name })}
              />
            ))
          )}
        </SettingsGroup>
      )}
    </>
  );
}
