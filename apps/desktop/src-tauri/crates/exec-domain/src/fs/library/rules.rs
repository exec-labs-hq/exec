use std::path::Path;

const EXCLUDED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".cache",
    "vendor",
    ".venv",
    "__pycache__",
];
const IMPORTANT_STEMS: &[&str] = &[
    "readme",
    "agents",
    "claude",
    "gemini",
    "contributing",
    "architecture",
    "changelog",
    "license",
    "security",
    "makefile",
    "dockerfile",
];
const IMPORTANT_ROOT: &[&str] = &[
    "package.json",
    "cargo.toml",
    "pyproject.toml",
    "go.mod",
    "tsconfig.json",
    "docker-compose.yml",
    "docker-compose.yaml",
    "tauri.conf.json",
];

pub(super) fn relative_label(path: &Path) -> String {
    #[cfg(windows)]
    {
        path.to_string_lossy().replace('\\', "/")
    }
    #[cfg(not(windows))]
    {
        path.to_string_lossy().into_owned()
    }
}

pub(super) fn excluded(relative: &Path) -> bool {
    let name = relative.file_name().unwrap_or_default().to_string_lossy();
    if EXCLUDED_DIRS.contains(&name.as_ref()) || (name.starts_with('.') && name != ".exec") {
        return true;
    }
    [
        ".exec/design",
        ".exec/editor",
        ".exec/artifacts",
        ".exec/local",
        ".exec/runtime",
        ".exec/.cache",
        ".exec/.drafts",
    ]
    .iter()
    .any(|prefix| relative.starts_with(prefix))
}

pub(super) fn is_library_file(relative: &Path) -> bool {
    if relative.starts_with(".exec") {
        return true;
    }
    let name = relative
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    let ext = relative
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if matches!(ext.as_str(), "md" | "mdx" | "exe") {
        return true;
    }
    let label = relative_label(relative);
    if matches!(name.as_str(), "artifact.json" | "canvas.json")
        && (label.starts_with("artifacts/") || label.starts_with("canvases/"))
    {
        return true;
    }
    let stem = name.split('.').next().unwrap_or_default();
    if IMPORTANT_STEMS.contains(&stem) {
        return true;
    }
    relative.parent().is_none_or(|p| p.as_os_str().is_empty())
        && IMPORTANT_ROOT.contains(&name.as_str())
}
