/**
 * Unified Design-System, Copy, and Architectural Boundary Guard for `apps/desktop/ui`.
 *
 * Consolidates and expands the per-feature guards (`source-control`, `settings/generation`,
 * `settings/voice`, `voice`) to cover every `.ts`/`.tsx` source file under `apps/desktop/ui`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const UI_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function walkSources(dir: string): string[] {
  if (!statSync(dir).isDirectory()) return [dir];
  return readdirSync(dir).flatMap((name) => {
    if (name === '__tests__' || name === 'node_modules') return [];
    return walkSources(join(dir, name));
  });
}

interface SourceEntry {
  rel: string;
  fullPath: string;
  lines: number;
  raw: string;
  code: string;
}

const allFiles: readonly SourceEntry[] = walkSources(UI_DIR)
  .filter((file) => /\.(ts|tsx)$/.test(file) && !/\.(test|spec)\.(ts|tsx)$/.test(file))
  .map((fullPath) => {
    const raw = readFileSync(fullPath, 'utf8');
    return {
      rel: relative(UI_DIR, fullPath).split('\\').join('/'),
      fullPath,
      lines: raw.split('\n').length - Number(raw.endsWith('\n')),
      raw,
      code: raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1'),
    };
  });

/** Documented intentional exceptions where non-CSS host APIs require raw colors or regex sanitizers strip em dashes. */
const EM_DASH_SANITIZER_ALLOWLIST: Readonly<Record<string, true>> = {
  'components/toast.tsx': true,
  'features/voice/model/voice-error-copy.ts': true,
  'features/conversations/transcript/model/harness-transcript/error-copy.ts': true,
};

const RAW_COLOR_ALLOWLIST: Readonly<Record<string, true>> = {
  'features/workspace/files/components/WorkspaceFileBadge.tsx': true,
  'features/workspace/documents/monaco/theme.ts': true,
  'features/workspace/browser/model/inspector-script.ts': true,
  'features/studio/runtime/canvas-cursors.ts': true,
};

const LEGACY_OVER_300_ALLOWLIST: Readonly<Record<string, true>> = {
  'platform/tauri/browser.ts': true,
  'features/orchestration/model/contracts.ts': true,
};

/** Pre-existing untouched cross-feature imports frozen to prevent any new barrel bypasses. */
const LEGACY_CROSS_FEATURE_ALLOWLIST: Readonly<Record<string, true>> = {
  'features/home/hooks/useHomeDraft.ts -> features/conversations/composer/model/contracts': true,
  'features/home/hooks/useHomeEntryFlow.ts -> features/tasks/components/TaskComposer': true,
  'features/home/hooks/useHomeEntryFlow.ts -> features/conversations/composer/model/contracts': true,
  'features/home/public.ts -> features/conversations/composer/model/contracts': true,
  'features/studio/composer/components/CanvasMediaModelMenu.tsx -> features/conversations/composer/components/useFloatingPosition': true,
  'features/studio/composer/components/CanvasImageModelMenu.tsx -> features/conversations/composer/components/useFloatingPosition': true,
  'features/tasks/components/TaskComposer.tsx -> features/conversations/model/session-target': true,
  'features/tasks/components/TaskComposer.tsx -> features/conversations/composer/model/contracts': true,
  'features/tasks/components/PersonalTaskChat.tsx -> features/artifacts/runtime/artifact-changes': true,
  'features/memory/screens/SourceDetailScreen.tsx -> features/agents/HarnessIcon': true,
  'features/memory/screens/TrajectoryDetailScreen.tsx -> features/agents/HarnessIcon': true,
  'features/memory/components/TrajectoryRow.tsx -> features/agents/HarnessIcon': true,
  'features/memory/components/AgentFilter.tsx -> features/agents/HarnessIcon': true,
  'features/memory/components/SourceStatusCard.tsx -> features/agents/HarnessIcon': true,
  'features/memory/components/BackgroundRow.tsx -> features/agents/HarnessIcon': true,
  'features/memory/components/ProcessingRow.tsx -> features/agents/HarnessIcon': true,
  'features/navigation/sidebar/SidebarSessionSummary.tsx -> features/agents/HarnessIcon': true,
  'features/navigation/sidebar/SidebarDevWorkspace.tsx -> features/orchestration/api/sessions': true,
  'features/navigation/sidebar/SidebarHarnessCluster.tsx -> features/agents/HarnessIcon': true,
  'features/navigation/sidebar/model/worktree-icon.ts -> features/orchestration/model/sessions': true,
  'features/navigation/sidebar/model/session-groups.ts -> features/orchestration/model/sessions': true,
  'features/navigation/sidebar/model/worktree-activity.ts -> features/orchestration/model/sessions': true,
  'features/navigation/sidebar/useThreadSessions.ts -> features/orchestration/api/sessions': true,
  'features/navigation/sidebar/useThreadSessions.ts -> features/orchestration/model/sessions': true,
  'features/conversations/composer/hooks/usePromptDestination.ts -> features/workspace/tabs/useWorkspaceTabNavigation': true,
  'features/conversations/composer/model/canvas-driver.ts -> features/terminal/model/prompt': true,
  'features/conversations/transcript/components/SubagentTaskCards.tsx -> features/agents/HarnessIcon': true,
  'features/orchestration/components/ActivityCard.tsx -> features/workspace/components/WorkspacePopoverMenu': true,
  'app/console/shell/WorkspaceSplitResizeHandle.tsx -> features/workspace/tabs/model/selectWorkspaceLayout': true,
};

const FORBIDDEN_COPY = /\b(?:sidecar|local service|handshake|transport|rejected|bridge)\b/i;
const STRICT_SURFACE_COPY = /\b(?:sidecar|local service|handshake|transport|rejected|bridge|IPC)\b/i;
const ARBITRARY_BRACKET =
  /\b(?:[whpm]|size|min-[wh]|max-[wh]|top|right|bottom|left|inset|gap|rounded|shadow|duration|text|font|leading|tracking)-\[/;

const STRICT_SURFACES = allFiles.filter(
  (f) =>
    f.rel.startsWith('features/workspace/source-control/') ||
    f.rel === 'features/workspace/right-panel/WorkspaceRightPanelChanges.tsx' ||
    f.rel.startsWith('features/settings/generation/') ||
    f.rel.startsWith('features/settings/voice/') ||
    f.rel === 'features/settings/components/permission-grants.tsx' ||
    f.rel === 'features/settings/components/PermissionGrantRow.tsx' ||
    f.rel === 'features/settings/components/PermissionsSettingsPage.tsx' ||
    f.rel === 'features/settings/primitives/components/SettingsSelect.tsx' ||
    f.rel.startsWith('features/studio/timeline/') ||
    f.rel.startsWith('companion/') ||
    f.rel.startsWith('features/voice/model/') ||
    /^features\/voice\/components\/Voice(?:CallPill|LauncherPill|LauncherFace|PillOpenButton|DestinationMenu|MenuSlot|ModelTrigger|PickerPanels|AgentIcons|CallPillContainer|HuddleDock|Waveform|StatusMark|Bars)\.tsx$/.test(
      f.rel,
    ) ||
    /^features\/voice\/runtime\/(?:useVoiceEngineChange|voice-admission|useVoiceAdmission|useVoiceDestination|useCompanionPill|useVoiceDockMode|useCompanionMenu|useCompanionCorner|useCompanionDrag|useHarnessModels|useLingering|usePillModels)\.ts$/.test(
      f.rel,
    ),
);

function userCopyViolations(entry: SourceEntry): boolean {
  if (EM_DASH_SANITIZER_ALLOWLIST[entry.rel]) return false;
  const stripped = entry.code
    .replace(/\bfrom\s+['"][^'"]+['"]/g, '')
    .replace(/^\s*import\s+['"][^'"]+['"]/gm, '')
    .replace(/(?:status|acceptance)\s*[!=]==\s*['"]rejected['"]/g, '')
    .replace(/\|\s*['"]rejected['"]/g, '')
    .replace(/['"]player-bridge\.js['"]|motion3d-host-bridge\.js/g, '');
  const pattern = entry.rel.endsWith('.tsx')
    ? /(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|>[^<{}]+<)/g
    : /(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)/g;
  const literals = stripped.match(pattern) ?? [];
  return literals.some((lit) => FORBIDDEN_COPY.test(lit));
}

describe('Exec desktop UI design-system, copy, and boundary guard', () => {
  it('scans the entire apps/desktop/ui source tree', () => {
    expect(allFiles.length).toBeGreaterThanOrEqual(500);
    expect(STRICT_SURFACES.length).toBeGreaterThanOrEqual(90);
  });

  it('enforces zero middle dots (· / \\u00b7) or bullet separators (• / \\u2022) across all UI code and strings', () => {
    const violations = allFiles
      .filter((f) => /[\u00b7\u2022\u2219\u22c5]|\\u00[bB]7|\\u2022|&middot;|&#183;|&bull;/.test(f.code))
      .map((f) => f.rel);
    expect(violations).toEqual([]);
  });

  it('enforces zero em dashes (— / \\u2014) across UI code and strings', () => {
    const violations = allFiles
      .filter((f) => !EM_DASH_SANITIZER_ALLOWLIST[f.rel] && /\u2014|\\u2014|&mdash;/.test(f.code))
      .map((f) => f.rel);
    expect(violations).toEqual([]);
  });

  it('enforces zero forbidden or arbitrary border radii (rounded-xs/md/lg/xl/2xl/3xl/[...])', () => {
    const violations = allFiles
      .filter((f) => /\brounded-(?:xs|md|lg|xl|2xl|3xl|\[(?!inherit\]))/.test(f.code))
      .map((f) => f.rel);
    expect(violations).toEqual([]);
  });

  it('enforces zero raw hex/rgb/rgba/hsl/oklch colors, forbidden shadows, raw durations, or direct Token imports', () => {
    const hexHits = allFiles
      .filter((f) => !RAW_COLOR_ALLOWLIST[f.rel] && /#[0-9a-fA-F]{3,8}\b(?![\w-])/.test(f.code))
      .map((f) => `${f.rel} (hex)`);
    const fnColorHits = allFiles
      .filter((f) => !RAW_COLOR_ALLOWLIST[f.rel] && /\b(?:rgba?|hsla?|oklch)\(/.test(f.code))
      .map((f) => `${f.rel} (color-fn)`);
    const shadowHits = allFiles
      .filter((f) => /\bshadow-(?:sm|md|lg|xl|2xl|\[)/.test(f.code))
      .map((f) => `${f.rel} (shadow)`);
    const durationHits = allFiles
      .filter((f) => /\bduration-(?:\[\d|\d+\b)/.test(f.code))
      .map((f) => `${f.rel} (duration)`);
    const tokenImportHits = allFiles
      .filter((f) => f.rel !== 'components/SemanticToken.tsx' && /@astryxdesign\/core\/Token\b/.test(f.code))
      .map((f) => `${f.rel} (@astryxdesign/core/Token)`);

    expect([...hexHits, ...fnColorHits, ...shadowHits, ...durationHits, ...tokenImportHits]).toEqual([]);
  });

  it('enforces zero forbidden internal jargon in user-facing copy', () => {
    const repoHits = allFiles.filter(userCopyViolations).map((f) => f.rel);
    const strictHits = STRICT_SURFACES
      .filter((f) => !f.rel.endsWith('usePlayerHandle.ts') && !EM_DASH_SANITIZER_ALLOWLIST[f.rel] && STRICT_SURFACE_COPY.test(f.code))
      .map((f) => f.rel);
    expect([...new Set([...repoHits, ...strictHits])]).toEqual([]);
  });

  it('preserves strict surface invariants and keeps UI files strictly under 300 lines', () => {
    const bracketHits = STRICT_SURFACES.filter((f) => ARBITRARY_BRACKET.test(f.code)).map((f) => f.rel);
    expect(bracketHits).toEqual([]);

    const sourceControlFiles = allFiles.filter(
      (f) =>
        f.rel.startsWith('features/workspace/source-control/') ||
        f.rel === 'features/workspace/right-panel/WorkspaceRightPanelChanges.tsx',
    );
    expect(sourceControlFiles.filter((f) => /\b(?:type-hint|uppercase)\b/.test(f.code)).map((f) => f.rel)).toEqual([]);

    const over300Hits = allFiles
      .filter((f) => !LEGACY_OVER_300_ALLOWLIST[f.rel] && f.lines >= 300)
      .map((f) => `${f.rel} (${f.lines}L)`);
    expect(over300Hits).toEqual([]);
  });

  it('enforces zero ui/components -> features|app imports and zero app|cross-feature deep barrel bypasses', () => {
    const importRegex = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
    const compViolations: string[] = [];
    const crossFeatureViolations: string[] = [];

    for (const f of allFiles) {
      const dir = dirname(f.fullPath);
      const isApp = f.rel.startsWith('app/');
      const isComponents = f.rel.startsWith('components/');
      const ownFeature = /^features\/([^/]+)\//.exec(f.rel)?.[1] ?? null;
      importRegex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = importRegex.exec(f.code)) !== null) {
        const spec = match[1] ?? match[2];
        if (!spec?.startsWith('.')) continue;
        const resolved = relative(UI_DIR, resolve(dir, spec)).split('\\').join('/').replace(/\.(js|ts|tsx)$/, '');
        if (isComponents && (resolved.startsWith('features/') || resolved.startsWith('app/'))) {
          compViolations.push(`${f.rel} -> ${resolved}`);
        }
        const targetFeature = /^features\/([^/]+)\/(.+)$/.exec(resolved);
        if ((ownFeature || isApp) && targetFeature) {
          const [, targetName, subpath = ''] = targetFeature;
          const isPublicBarrel = /(?:^|\/)(?:[\w-]+-)?public$/.test(subpath);
          const edge = `${f.rel} -> ${resolved}`;
          if (ownFeature !== targetName && !isPublicBarrel && !LEGACY_CROSS_FEATURE_ALLOWLIST[edge]) {
            crossFeatureViolations.push(edge);
          }
        }
        if (f.rel === 'features/workspace/tabs/WorkspaceTabStripIcon.tsx' && resolved.startsWith('features/conversations/')) {
          crossFeatureViolations.push(`${f.rel} -> ${resolved} (cycle)`);
        }
      }
    }

    expect(compViolations).toEqual([]);
    expect(crossFeatureViolations).toEqual([]);
  });
});
