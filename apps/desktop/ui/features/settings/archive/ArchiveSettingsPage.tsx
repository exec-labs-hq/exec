import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { ArchiveGlyph } from '../../../components/icons/index.js';
import {
  SettingsButton,
  SettingsEmpty,
  SettingsError,
  SettingsGroup,
  SettingsHeader,
  SettingsSegmented,
} from '../primitives/public.js';
import { ArchiveTable } from './ArchiveTable.js';
import { useArchiveItems } from './useArchiveItems.js';

/** Archived trees are deliberately separate from active worktree controls. */
export function ArchiveSettingsPage(): React.JSX.Element {
  const archive = useArchiveItems();
  const count = archive.confirming.length;
  const noun = archive.confirming.every((item) => item.kind === 'project')
    ? 'work tree'
    : archive.confirming.every((item) => item.kind === 'task' && item.subtitle === 'Bot')
      ? 'bot'
      : archive.confirming.every((item) => item.kind === 'task') ? 'task'
      : 'item';
  const emptyTitle =
    archive.filter === 'task'
      ? 'No archived bots or earlier tasks'
      : archive.filter === 'project'
        ? 'No archived work trees'
        : 'No archived items';
  return (
    <div className="mx-auto w-full max-w-3xl">
      <SettingsHeader
        id="settings-section-heading"
        title="Archive"
        description="Manage archived bots, earlier tasks and project work trees."
        icon={ArchiveGlyph}
      />
      <fieldset
        disabled={archive.busy || archive.loadingMore}
        className="mt-6 w-fit min-w-0 border-0 p-0 [&_button:disabled]:opacity-50"
      >
        <legend className="sr-only">Archive filter</legend>
        <SettingsSegmented
          ariaLabel="Archive filter"
          value={archive.filter}
          options={[
            { value: 'all', label: 'All' },
            { value: 'project', label: 'Projects' },
            { value: 'task', label: 'Bots' },
          ]}
          onChange={archive.changeFilter}
        />
      </fieldset>
      {archive.error && <SettingsError message={archive.error} />}
      {!archive.workspace ? (
        archive.error ? (
          <div className="mt-3">
            <SettingsButton label="Try again" onClick={archive.retry} />
          </div>
        ) : (
          <p role="status" className="mt-6 type-caption text-muted-foreground">
            Loading archived items...
          </p>
        )
      ) : !archive.items.length ? (
        <SettingsGroup>
          <SettingsEmpty
            title={emptyTitle}
            description="Archive a bot or work tree from the sidebar to see it here."
          />
        </SettingsGroup>
      ) : (
        <ArchiveTable
          items={archive.items}
          hasMore={archive.hasMore}
          selected={archive.selected}
          busy={archive.busy || archive.loadingMore}
          toggle={archive.toggle}
          selectAll={archive.selectAll}
          requestDelete={archive.requestDelete}
          restoringKey={archive.restoringKey}
          unarchive={archive.unarchive}
        />
      )}
      {archive.hasMore && (
        <div className="mt-3">
          <SettingsButton
            label="Load more bots"
            busy={archive.loadingMore}
            disabled={archive.busy}
            onClick={() => {
              void archive.loadMore();
            }}
          />
        </div>
      )}
      <AlertDialog
        isOpen={count > 0}
        onOpenChange={(open) => {
          if (!open) archive.cancelDelete();
        }}
        title={`Delete ${count > 1 ? `${count} ` : ''}archived ${noun}${count > 1 ? 's' : ''}?`}
        description="Permanently delete the selected items and their Exec files and chat history. Shared agent histories are kept. This cannot be undone."
        actionLabel={`Delete ${noun}${count > 1 ? 's' : ''}`}
        cancelLabel="Cancel"
        onAction={() => {
          void archive.confirmDelete();
        }}
      />
    </div>
  );
}
