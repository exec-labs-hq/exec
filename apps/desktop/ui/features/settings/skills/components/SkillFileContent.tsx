import { showErrorToast } from '../../../../components/toast.js';
import { openExternalUrl } from '../../../../platform/tauri/window.js';
import { MarkdownPreview } from '../../../workspace/public.js';
import { stripFrontmatter } from '../model/skill-files.js';

/** Rendered Markdown with external links routed through the native browser adapter. */
export function SkillMarkdown({ body }: { body: string }): React.JSX.Element {
  return (
    <div className="px-6 py-5 text-foreground">
      <MarkdownPreview
        content={stripFrontmatter(body)}
        onOpenLink={(href) => {
          void openExternalUrl(href).catch(() => {
            showErrorToast("Couldn't open link in your browser. Try again.", 'skills:open-url');
          });
        }}
      />
    </div>
  );
}
