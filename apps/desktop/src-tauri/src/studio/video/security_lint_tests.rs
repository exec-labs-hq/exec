//! Source-level security lints for the video module (`10-performance-tests-acceptance.md` section 4):
//! argument arrays only (no shell, no command-line strings), strict IPC argument structs, and no paths
//! in the IPC argument surface the UI can reach.
use std::fs;
use std::path::{Path, PathBuf};

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(path);
        }
    }
}

fn is_test_file(path: &Path) -> bool {
    let name = path.file_name().unwrap().to_string_lossy();
    name.contains("test") || name.starts_with("run_test_fixture") || name.contains("fixture")
}

fn studio_sources() -> Vec<(PathBuf, String)> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/studio");
    let mut files = Vec::new();
    for sub in [
        "video",
        "mcp",
        "media_scheme",
        "media_registry",
        "generation",
    ] {
        rust_files(&root.join(sub), &mut files);
    }
    files
        .into_iter()
        .filter(|p| !is_test_file(p))
        .map(|p| {
            let text = fs::read_to_string(&p).unwrap();
            (p, text)
        })
        .collect()
}

#[test]
fn no_shell_and_no_command_line_strings_in_production_video_code() {
    let banned = [
        "\"sh\"",
        "\"bash\"",
        "\"zsh\"",
        "\"/bin/sh\"",
        "\"/bin/bash\"",
        "\"-c\"",
        "sh -c",
        "bash -c",
        "arg(format!(",
        "args([&format!(",
        "shell(true)",
    ];
    for (path, text) in studio_sources() {
        // An inline `mod tests` block is test code; everything else in a non-test file is production.
        let production = text.split("#[cfg(test)]\nmod tests").next().unwrap();
        for needle in banned {
            assert!(
                !production.contains(needle),
                "{} uses {needle}: spawn with discrete argument arrays only",
                path.display()
            );
        }
    }
}

#[test]
fn every_ipc_deserialize_struct_in_video_commands_denies_unknown_fields() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/studio/video/commands");
    let mut files = Vec::new();
    rust_files(&root, &mut files);
    for path in files.into_iter().filter(|p| !is_test_file(p)) {
        let text = fs::read_to_string(&path).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        for (i, line) in lines.iter().enumerate() {
            if !(line.contains("derive(") && line.contains("Deserialize")) {
                continue;
            }
            let attrs: String = lines[i..(i + 4).min(lines.len())].join(" ");
            let head = attrs.split("struct ").next().unwrap_or("");
            if !attrs.contains("struct ") {
                continue; // an enum or helper alias, not an argument struct
            }
            // `Host*` structs parse results of our own bundled Studio host, which adds derived fields; they
            // never carry caller input. Everything the UI or an agent can send must be strict.
            let name = attrs.split("struct ").nth(1).unwrap_or("").trim_start();
            if name.starts_with("Host") {
                continue;
            }
            assert!(
                head.contains("deny_unknown_fields"),
                "{}:{} IPC argument struct must deny unknown fields",
                path.display(),
                i + 1
            );
        }
    }
}

/// Every `*Args` struct anywhere under `studio/` that deserializes IPC input is strict.
#[test]
fn every_studio_args_struct_denies_unknown_fields() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/studio");
    let mut files = Vec::new();
    rust_files(&root, &mut files);
    let mut loose = Vec::new();
    let mut seen = 0;
    for path in files.into_iter().filter(|p| !is_test_file(p)) {
        let text = fs::read_to_string(&path).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        for (i, line) in lines.iter().enumerate() {
            let Some(name) = line
                .trim_start()
                .strip_prefix("pub(crate) struct ")
                .or_else(|| line.trim_start().strip_prefix("pub struct "))
                .or_else(|| line.trim_start().strip_prefix("struct "))
            else {
                continue;
            };
            let name = name
                .split(|c: char| !c.is_alphanumeric())
                .next()
                .unwrap_or("");
            if !name.ends_with("Args") {
                continue;
            }
            let attrs = lines[i.saturating_sub(4)..i].join(" ");
            seen += usize::from(attrs.contains("Deserialize"));
            if attrs.contains("Deserialize") && !attrs.contains("deny_unknown_fields") {
                loose.push(format!("{}:{} {name}", path.display(), i + 1));
            }
        }
    }
    assert!(
        seen >= 5,
        "the lint must actually see the Args structs, saw {seen}"
    );
    assert!(
        loose.is_empty(),
        "IPC Args structs that accept unknown fields: {loose:#?}"
    );
}
