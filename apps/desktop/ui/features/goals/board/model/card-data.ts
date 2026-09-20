import type { PlanPriority, RemoteSubPlan, SubPlanStatus } from '../../model/contracts.js';
import { formatHarnessName } from '../../model/harness-name.js';

export { formatHarnessName, HARNESS_DISPLAY_NAMES } from '../../model/harness-name.js';

export const PLAN_PRIORITY_ORDER: readonly PlanPriority[] = ['none', 'low', 'medium', 'high', 'urgent'];

export function planPriorityLabel(priority: PlanPriority): string {
  switch (priority) {
    case 'urgent': return 'Urgent';
    case 'high': return 'High';
    case 'medium': return 'Medium';
    case 'low': return 'Low';
    default: return 'No priority';
  }
}

const SUMMARY_MAX = 200;

function stripInlineMarkdown(line: string): string {
  return line
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/^>\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^\d+\.\s+/, '');
}

export function planSummaryLine(body: string | null | undefined): string {
  const source = (body ?? '').trim();
  if (!source) return '';
  const paragraph: string[] = [];
  let inFence = false;
  for (const rawLine of source.split('\n')) {
    const line = rawLine.trim();
    if (/^(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (!line) {
      if (paragraph.length > 0) break;
      continue;
    }
    if (line.startsWith('#') || line.startsWith('<!--')) continue;
    if (/^\s*[-*+]\s*\[[ xX]\]/.test(line) || /^([-*_]\s*){3,}$/.test(line) || line.startsWith('|')) continue;
    paragraph.push(line);
  }
  const text = stripInlineMarkdown(paragraph.join(' ')).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > SUMMARY_MAX ? `${text.slice(0, SUMMARY_MAX).trimEnd()}...` : text;
}

export interface PlanProgress {
  done: number;
  total: number;
  blocked: number;
  fraction: number;
  tone: 'success' | 'act' | 'danger' | 'muted';
  label: string;
}

export function planProgress(subPlans: readonly RemoteSubPlan[]): PlanProgress | null {
  const total = subPlans.length;
  if (total === 0) return null;
  let done = 0;
  let blocked = 0;
  for (const subPlan of subPlans) {
    const status: SubPlanStatus = subPlan.status;
    if (status === 'done') done += 1;
    else if (status === 'blocked') blocked += 1;
  }
  const fraction = done / total;
  const tone: PlanProgress['tone'] = blocked > 0 ? 'danger' : done === total ? 'success' : done > 0 ? 'act' : 'muted';
  const checks = `${done} of ${total} ${total === 1 ? 'check' : 'checks'} done`;
  return { done, total, blocked, fraction, tone, label: blocked > 0 ? `${checks}, ${blocked} blocked` : checks };
}

export interface PlanOwner {
  kind: 'harness' | 'person' | 'unknown';
  name: string;
  harnessId?: string;
  avatarUrl?: string;
  monogram: string;
}

export interface OrganizationMemberLike {
  user_id: string;
  display_name: string;
  avatar_url: string;
}

export interface CurrentUserLike {
  userId: string;
  displayName: string;
  avatarUrl: string;
}

export function monogramOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '';
  const first = words[0]?.[0] ?? '';
  const second = words.length > 1 ? (words[words.length - 1]?.[0] ?? '') : '';
  return (first + second).toUpperCase();
}

export function resolvePlanOwner(input: {
  ownerUserId: string;
  harness?: { id: string; name: string } | null;
  member?: OrganizationMemberLike | null;
  currentUser?: CurrentUserLike | null;
}): PlanOwner {
  if (input.harness?.id) {
    const name = formatHarnessName(input.harness.name.trim() || input.harness.id);
    return { kind: 'harness', name, harnessId: input.harness.id, monogram: monogramOf(name) };
  }
  const mirroredMember = input.member;
  const currentUser = input.currentUser;
  const member = mirroredMember?.display_name.trim()
    ? mirroredMember
    : currentUser?.userId === input.ownerUserId && currentUser.displayName.trim()
      ? { user_id: currentUser.userId, display_name: currentUser.displayName, avatar_url: currentUser.avatarUrl }
      : mirroredMember;
  if (member) {
    const name = member.display_name.trim();
    const avatarUrl = member.avatar_url.trim() || undefined;
    if (!name) return { kind: 'unknown', name: '', monogram: '' };
    return { kind: 'person', name, avatarUrl, monogram: monogramOf(name) };
  }
  return { kind: 'unknown', name: '', monogram: '' };
}
