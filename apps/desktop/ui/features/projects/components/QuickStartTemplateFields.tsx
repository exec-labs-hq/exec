import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';

import type { ScaffoldTemplate } from '../../../entities/workspace/model/scaffold.js';

const templates: ReadonlyArray<{ id: ScaffoldTemplate; name: string; detail: string; isNew?: boolean }> = [
  { id: 'empty', name: 'Empty', detail: 'Blank git repo' },
  { id: 'nextjs', name: 'Next.js', detail: 'TypeScript, Tailwind, App Router. Requires Node.js 20.9+' },
  { id: 'fastapi', name: 'FastAPI server', detail: 'Python API. Requires Python 3.10+', isNew: true },
];

export interface QuickStartRuntimePromptProps {
  requiredRuntime: 'node' | 'python';
  runtimeInstaller: 'homebrew' | 'winget' | null;
  isRemote: boolean;
  onCancel: () => void;
  onOpenInstallerPage: (runtime: 'node' | 'python') => void;
  onInstallRuntime: (runtime: 'node' | 'python', installer: 'homebrew' | 'winget') => void;
}

export function QuickStartRuntimePrompt({
  requiredRuntime,
  runtimeInstaller,
  isRemote,
  onCancel,
  onOpenInstallerPage,
  onInstallRuntime,
}: QuickStartRuntimePromptProps): React.JSX.Element {
  return (
    <div
      role="region"
      aria-label="Runtime installation required"
      className="rounded-sm border border-border-strong bg-muted px-3 py-3 text-xs text-foreground"
    >
      <p className="font-medium">
        {requiredRuntime === 'node' ? 'Node.js is required for Next.js.' : 'Python is required for FastAPI.'}
      </p>
      <p className="mt-1 text-muted-foreground">
        {isRemote
          ? 'Install it on the selected SSH host to continue, or choose the Empty template.'
          : 'Install it now to continue, or cancel without creating any repository files.'}
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <Button label="No, cancel" variant="secondary" size="sm" onClick={onCancel} />
        {!isRemote && (
          <Button
            label="Download installer"
            variant="secondary"
            size="sm"
            onClick={() => onOpenInstallerPage(requiredRuntime)}
          />
        )}
        {!isRemote && runtimeInstaller && (
          <Button
            label={`Yes, install with ${runtimeInstaller === 'winget' ? 'winget' : 'Homebrew'}`}
            variant="primary"
            size="sm"
            onClick={() => onInstallRuntime(requiredRuntime, runtimeInstaller)}
          />
        )}
      </div>
    </div>
  );
}

export function QuickStartTemplatePicker({
  template,
  onSelect,
}: {
  template: ScaffoldTemplate;
  onSelect: (template: ScaffoldTemplate) => void;
}): React.JSX.Element {
  return (
    <fieldset>
      <legend className="mb-2 text-xs font-medium text-foreground">Template</legend>
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3" role="radiogroup" aria-label="Repository template">
        {templates.map((item) => {
          const selected = template === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onSelect(item.id)}
              className={`flex flex-col items-start rounded-card border px-3 py-2.5 text-left outline-none transition-colors duration-(--duration-fast) ${selected ? 'border-foreground/40 bg-muted focus-visible:border-foreground/40' : 'interactive-card border-border'}`}
            >
              <span className="flex w-full items-center justify-between gap-2">
                <strong className="text-xs font-medium text-foreground">{item.name}</strong>
                {item.isNew && <Badge label="New" variant="neutral" />}
              </span>
              <span className="mt-1 text-xs text-muted-foreground">{item.detail}</span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
