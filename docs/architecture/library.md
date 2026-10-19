# Library

Library brings a project's files, artifacts, and canvases into one clean 4-tab knowledge base surface (`Overview`, `Files`, `Artifacts`, `Canvases`).
It uses the existing workspace viewers and preserves the person's chat beside the selected item when opened in a workspace.

## Navigation and scope

- Library is a fixed sidebar and command-palette destination.
- First visit opens on `Overview` across all projects (`repositoryId: null`).
- Four tabs switch between `Overview`, `Files`, `Artifacts`, and `Canvases`.
- `Overview` shows summary stat cards, up to four recent project cards with a `Show all (N)` toggle, and recently updated items.
- `Files` provides an independent 2-pane file tree (`Important files`, `Documentation`, `.exec`) and document preview with an `Open in Workspace` action.
- `Artifacts` and `Canvases` group items into collapsible project sections with a single-row toolbar (`LibraryProjectPicker`, search input, and `All | Saved | Drafts` filter).
- Returning to Library retains the catalogue, selected project, tab, search query, file selection, and scroll positions.

## Content and identity

- File discovery includes Markdown documents (`.md`, `.mdx`), `.exec` project outputs, `.exe` files, and key root/project files (`README.md`, `AGENTS.md`, `CLAUDE.md`, `package.json`, `Cargo.toml`, etc.).
- Saved and retained draft canvases and artifacts use their native object identity.
- Open untitled Markdown drafts and unsaved file edits across all active threads sharing a checkout merge with the native catalogue and retain their owning thread.
- Identical files across worktrees of the same project deduplicate cleanly, preferring open or modified tabs and the active worktree.

## Boundaries and limits

- React supplies owned repository and worktree IDs, never a raw filesystem root for scanning.
- Native discovery is read-only and never follows symlinks or creates files, chats, or worktrees.
- Three catalogue requests run concurrently. Native scans bound entries (`30,000`), files (`500`), directory depth (`4`), serialized response bytes (`4 MiB`), and duration (`3s`).
