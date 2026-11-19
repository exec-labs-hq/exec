import type { DiscoveredSkill, Skill, SkillFileEntry, SkillInput, SkillInstallation } from '../model/contracts.js';
import type { SkillSummary } from '../model/skillSummary.js';
import { invokeFinite } from '../../../platform/tauri/client.js';

/** Discovers all skills found across .agents and .claude folders. */
export const orchestrationListAllSkills = (): Promise<DiscoveredSkill[]> =>
  invokeFinite('orchestration_list_all_skills');

/** The organization-authored skills available to delegated workers, without their bodies. */
export const orchestrationListSkills = (): Promise<SkillSummary[]> =>
  invokeFinite('orchestration_list_skills');

/** One authored skill with its body, read when it is opened, edited or published. */
export const orchestrationGetSkill = (skillId: string): Promise<Skill> =>
  invokeFinite('orchestration_get_skill', { skill_id: skillId });

export const orchestrationSaveSkill = (skill: SkillInput): Promise<Skill> =>
  invokeFinite('orchestration_save_skill', { skill });

export const orchestrationDeleteSkill = (skillId: string): Promise<void> =>
  invokeFinite('orchestration_delete_skill', { skill_id: skillId });

/** Publish one authored skill to this computer's compatible agent locations. */
export const orchestrationPublishSkill = (skillId: string): Promise<SkillInstallation[]> =>
  invokeFinite('orchestration_publish_skill', { skill_id: skillId });

/** Current installation state for the bundled product skills. */
export const orchestrationSkillStatus = (): Promise<SkillInstallation[]> =>
  invokeFinite('orchestration_skill_status');

/** The plain SKILL.md body for the read-only bundled-skill viewer. */
export const orchestrationReadSkill = (name: string): Promise<string> =>
  invokeFinite('orchestration_read_skill', { name });

export const orchestrationInstallSkills = (): Promise<SkillInstallation[]> =>
  invokeFinite('orchestration_install_skills');

/** Every file inside one skill, `SKILL.md` first. */
export const orchestrationListSkillFiles = (name: string): Promise<SkillFileEntry[]> =>
  invokeFinite('orchestration_list_skill_files', { name });

/** The text of one file inside a skill, addressed relative to the skill folder. */
export const orchestrationReadSkillFile = (name: string, path: string): Promise<string> =>
  invokeFinite('orchestration_read_skill_file', { name, path });
