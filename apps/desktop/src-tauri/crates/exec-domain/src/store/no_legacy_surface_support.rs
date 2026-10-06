use std::fs;
use std::path::{Path, PathBuf};

pub(super) fn legacy_module_remains(path: &Path) -> bool {
    path.exists() && (path.is_file() || directory_contains_file(path))
}

pub(super) fn assert_tokens_are_absent(files: &[PathBuf], tokens: &[&str], surface: &str) {
    assert_absent(
        files,
        tokens,
        false,
        &format!("removed operation names remain in {surface}"),
    );
}

pub(super) fn assert_phrases_are_absent(files: &[PathBuf], phrases: &[&str]) {
    assert_absent(
        files,
        phrases,
        true,
        "retired Unified Run Model vocabulary remains in live source",
    );
}

pub(in crate::store) fn collect_live_text_files(repository: &Path, roots: &[&str]) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for root in roots {
        collect_from_directory(repository, &repository.join(root), &mut files);
    }
    files
}

pub(in crate::store) fn repository_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(5)
        .expect("repository root")
        .to_path_buf()
}

fn directory_contains_file(path: &Path) -> bool {
    fs::read_dir(path)
        .unwrap_or_else(|error| panic!("read {}: {error}", path.display()))
        .any(|entry| {
            let path = entry.expect("directory entry").path();
            path.is_file() || (path.is_dir() && directory_contains_file(&path))
        })
}

fn assert_absent(files: &[PathBuf], needles: &[&str], case_insensitive: bool, description: &str) {
    let matches = files
        .iter()
        .flat_map(|path| matches_in_file(path, needles, case_insensitive))
        .collect::<Vec<_>>();
    assert!(matches.is_empty(), "{description}:\n{}", matches.join("\n"));
}

fn matches_in_file(path: &Path, needles: &[&str], case_insensitive: bool) -> Vec<String> {
    let text =
        fs::read_to_string(path).unwrap_or_else(|error| panic!("read {}: {error}", path.display()));
    let rust_source = path.extension().and_then(|extension| extension.to_str()) == Some("rs");
    let mut pending_test_module = false;
    let mut test_module_braces = None;
    let mut matches = Vec::new();

    for (index, line) in text.lines().enumerate() {
        if let Some(depth) = test_module_braces {
            let updated_depth = depth + brace_delta(line);
            test_module_braces = (updated_depth > 0).then_some(updated_depth);
            continue;
        }
        let trimmed = line.trim_start();
        if rust_source && pending_test_module {
            if trimmed.starts_with('#') {
                continue;
            }
            pending_test_module = false;
            if is_module_declaration(trimmed) {
                test_module_braces = (brace_delta(line) > 0).then_some(brace_delta(line));
                continue;
            }
        }
        if rust_source && trimmed == "#[cfg(test)]" {
            pending_test_module = true;
            continue;
        }

        let comparable = if case_insensitive {
            line.to_ascii_lowercase()
        } else {
            line.to_owned()
        };
        if let Some(needle) = needles.iter().find(|needle| comparable.contains(**needle)) {
            matches.push(format!("{}:{}: {needle}", display_path(path), index + 1));
        }
    }
    matches
}

fn is_module_declaration(line: &str) -> bool {
    line.starts_with("mod ") || line.starts_with("pub mod ") || line.starts_with("pub(crate) mod ")
}

fn brace_delta(line: &str) -> i32 {
    line.bytes().fold(0, |depth, byte| match byte {
        b'{' => depth + 1,
        b'}' => depth - 1,
        _ => depth,
    })
}

fn collect_from_directory(repository: &Path, directory: &Path, files: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(directory)
        .unwrap_or_else(|error| panic!("read {}: {error}", directory.display()))
    {
        let path = entry.expect("directory entry").path();
        if path.is_dir() {
            if !matches!(
                path.file_name().and_then(|name| name.to_str()),
                Some(".git" | "node_modules" | "target" | "__tests__")
            ) {
                collect_from_directory(repository, &path, files);
            }
        } else if is_live_text_file(repository, &path) {
            files.push(path);
        }
    }
}

fn is_live_text_file(repository: &Path, path: &Path) -> bool {
    let extension = path.extension().and_then(|value| value.to_str());
    if !matches!(extension, Some("json" | "md" | "rs" | "ts" | "tsx")) || is_test_source(path) {
        return false;
    }
    let relative = path
        .strip_prefix(repository)
        .expect("repository source path");
    !matches!(
        relative.to_str(),
        Some(
            "apps/desktop/src-tauri/crates/exec-domain/src/exec/goal/migrate.rs"
                | "apps/desktop/src-tauri/crates/exec-domain/src/store/migrations.rs"
        )
    )
}

fn is_test_source(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    name == "tests.rs"
        || name.ends_with("_tests.rs")
        || name.ends_with(".test.ts")
        || name.ends_with(".test.tsx")
}

fn display_path(path: &Path) -> String {
    path.strip_prefix(repository_root())
        .unwrap_or(path)
        .display()
        .to_string()
}
