import {
  LoopGlyph,
  MemoryGlyph,
  MicGlyph,
  NewGlyph,
  NotificationGlyph,
  PlanGlyph,
  ProfileGlyph,
  SettingsGlyph,
  ShieldGlyph,
  SkillsGlyph,
  UsageGlyph,
  VoiceModeGlyph,
  WorkspaceGlyph,
} from '../../../../components/icons/index.js';
import type { PaletteItem } from './types.js';

function page(
  target: string,
  label: string,
  group: 'Actions' | 'Go to',
  icon: PaletteItem['auxiliaryData']['icon'],
  keywords: readonly string[] = [],
): PaletteItem {
  return {
    id: `page:${target}`,
    label,
    auxiliaryData: { group, kind: 'page', icon, keywords, action: { type: 'navigate', target } },
  };
}

/** Fixed destinations. Targets must be accepted by the Console route parser. */
export const DESTINATION_ITEMS: readonly PaletteItem[] = [
  page('new', 'New bot', 'Actions', NewGlyph, ['create', 'start', 'prompt', 'task']),
  page('home', 'Home', 'Go to', WorkspaceGlyph),
  page('library', 'Library', 'Go to', WorkspaceGlyph, ['files', 'documents', 'artifacts', 'canvases', 'drafts']),
  page('memory', 'Memory', 'Go to', MemoryGlyph, ['remember', 'notes']),
  page('plans', 'Plans', 'Go to', PlanGlyph),
  page('loops', 'Loops', 'Go to', LoopGlyph, ['schedule', 'automation']),
  page('voice-history', 'Voice', 'Go to', VoiceModeGlyph, ['dictation', 'transcripts', 'history', 'recent']),
  page('settings:usage', 'Usage', 'Go to', UsageGlyph, ['billing', 'limits', 'cost']),
  page('notifications', 'Notifications', 'Go to', NotificationGlyph, ['alerts', 'inbox']),
  page('skills', 'Skills', 'Go to', SkillsGlyph),
  page('voice', 'Voice settings', 'Go to', MicGlyph, ['microphone', 'speech', 'dictation']),
  page('perms', 'Tools & Perms', 'Go to', ShieldGlyph, ['permissions', 'security']),
  page('profile', 'Profile', 'Go to', ProfileGlyph, ['account']),
  page('settings', 'Settings', 'Go to', SettingsGlyph, ['preferences']),
];
