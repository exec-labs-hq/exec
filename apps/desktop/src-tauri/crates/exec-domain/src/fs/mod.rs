use crate::reliability::ServiceError;

const MARKDOWN_EXTENSION: &str = "md";

mod agent_instructions;
mod agent_instructions_format;
mod agent_instructions_io;
mod agent_instructions_scope;
mod directory;
mod entries;
mod handle;
mod inspection;
mod library;
mod managed;
mod markdown;
mod markdown_name;
mod markdown_restore;
mod pinned;
mod read;
mod readable;
mod scoped_files;
mod task_files;
mod types;
mod workspace;
mod write;

pub use agent_instructions::{
    read_agent_instructions, read_agent_instructions_in, read_bounded_style_instructions,
    save_agent_instructions, save_agent_instructions_in, AgentInstructions, BoundedStyleRead,
    SaveInstructionsOptions, MAX_INSTRUCTIONS_BYTES,
};
pub use agent_instructions_scope::{
    studio_folder, studio_folder_pinned, PinnedFolder, StudioSurface, MAX_STYLE_BYTES,
};
pub use directory::{ensure_registered_path, read_registered_directory};
pub use entries::{
    create_workspace_entry_in_directory, has_windows_reserved_stem,
    rename_workspace_entry_in_place, workspace_file_entry,
};
pub use handle::{read_regular_file, sha256_hex, HandleRead};
pub use inspection::{inspect_file, language_for_path, EDITABLE_LIMIT};
pub(crate) use library::directory::Directory;
pub use library::{
    library_root, list_library_files, list_library_generations, LibraryFile, LibraryFiles,
    LibraryGeneration, LibraryGenerations,
};
pub use managed::{is_managed_resource_path, refuse_managed_resource};
pub use markdown::{
    create_markdown_file_in_worktree, markdown_worktree, rename_markdown_file_in_thread,
};
pub use markdown_name::{create_rename_destination, markdown_file_name};
pub use markdown_restore::restore_markdown_file_in_worktree;
pub use pinned::{pin_regular_file, try_pin_regular_file, PinnedFile};
pub use read::{read_file_contents, read_file_range_contents, search_large_file_contents};
pub(crate) use readable::{relative_file_is_readable, relative_regular_file};
pub use scoped_files::{
    scoped_directory_names, scoped_open_directory, scoped_remove_file, scoped_rename_directory,
    scoped_write, scoped_write_with,
};
pub use task_files::{list_task_files, TaskFile, TaskFiles, TASK_FILES_MAX};
pub use types::{
    ContentKind, FileChunk, FileContents, FileEntry, FileEntryKind, FileMetadata, FileMode,
    FileSearchMatch, FileSearchPage,
};
pub use workspace::{
    workspace_directory_path, workspace_entry_path, workspace_file_link_entry, workspace_worktree,
};
pub use write::{replace_file_atomically, save_file_atomically, sync_parent_directory};

fn fs_error(message: impl Into<String>) -> ServiceError {
    ServiceError::new("io_failed", message, true)
}
