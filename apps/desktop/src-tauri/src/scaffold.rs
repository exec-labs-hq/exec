use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::auth::AuthService;
use crate::git::register_project_at;
use crate::store::{Project, Store};

const SCAFFOLD_OUTPUT_EVENT: &str = "scaffold:output";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScaffoldOutput {
    operation_id: String,
    stream: &'static str,
    line: String,
}

fn emit_line(app: &AppHandle, operation_id: &str, stream: &'static str, line: impl Into<String>) {
    let _ = app.emit(
        SCAFFOLD_OUTPUT_EVENT,
        ScaffoldOutput {
            operation_id: operation_id.into(),
            stream,
            line: line.into(),
        },
    );
}

fn run_streaming(
    app: &AppHandle,
    operation_id: &str,
    program: &str,
    args: &[&str],
    cwd: &Path,
) -> Result<(), String> {
    emit_line(
        app,
        operation_id,
        "system",
        format!("$ {program} {}", args.join(" ")),
    );
    let mut child = Command::new(program)
        .args(args)
        .current_dir(cwd)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                format!("{program} is required for this template but is not installed")
            } else {
                error.to_string()
            }
        })?;

    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    let out_app = app.clone();
    let out_id = operation_id.to_string();
    let stdout_reader = std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            emit_line(&out_app, &out_id, "stdout", line);
        }
    });
    let err_app = app.clone();
    let err_id = operation_id.to_string();
    let stderr_reader = std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            emit_line(&err_app, &err_id, "stderr", line);
        }
    });
    let status = child.wait().map_err(|error| error.to_string())?;
    let _ = stdout_reader.join();
    let _ = stderr_reader.join();
    if status.success() {
        Ok(())
    } else {
        Err(format!("{program} exited with status {status}"))
    }
}

fn validate_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    let valid = !name.is_empty()
        && name.len() <= 80
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
    if valid {
        Ok(name)
    } else {
        Err("project name may contain only letters, numbers, '-' and '_'".into())
    }
}

fn create_empty(target: &Path) -> Result<(), String> {
    std::fs::create_dir(target).map_err(|error| error.to_string())?;
    std::fs::write(
        target.join("README.md"),
        format!(
            "# {}\n\nCreated with Vox Quick start.\n",
            target
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("Project")
        ),
    )
    .map_err(|error| error.to_string())?;
    std::fs::write(
        target.join(".gitignore"),
        ".DS_Store\n.env\n.env.local\nnode_modules/\n__pycache__/\n.venv/\n",
    )
    .map_err(|error| error.to_string())
}

fn scaffold_at(
    app: &AppHandle,
    operation_id: &str,
    name: &str,
    parent: &Path,
    template: &str,
) -> Result<PathBuf, String> {
    let name = validate_name(name)?;
    if !parent.is_dir() {
        return Err("parent folder does not exist".into());
    }
    let target = parent.join(name);
    if target.exists() {
        return Err(format!("a folder named \"{name}\" already exists here"));
    }

    let result = match template {
        "empty" => {
            emit_line(app, operation_id, "system", "Creating an empty project");
            create_empty(&target)
        }
        "nextjs" => run_streaming(
            app,
            operation_id,
            "npx",
            &[
                "--yes",
                "create-next-app@latest",
                name,
                "--typescript",
                "--tailwind",
                "--eslint",
                "--app",
                "--use-npm",
                "--yes",
            ],
            parent,
        ),
        "fastapi" => {
            // `uv init` owns the Python project metadata; Vox only replaces the
            // generated entry point with the minimal FastAPI app users asked for.
            // Example run command: `uv run fastapi dev main.py`.
            run_streaming(app, operation_id, "uv", &["init", "--app", name], parent)?;
            let target_arg = target.to_string_lossy().into_owned();
            run_streaming(
                app,
                operation_id,
                "uv",
                &["add", "--project", &target_arg, "fastapi", "uvicorn"],
                parent,
            )?;
            std::fs::write(
                target.join("main.py"),
                "from fastapi import FastAPI\n\napp = FastAPI()\n\n\n@app.get(\"/\")\ndef read_root() -> dict[str, str]:\n    return {\"message\": \"Hello from Vox\"}\n",
            )
            .map_err(|error| error.to_string())
        }
        _ => Err("unknown project template".into()),
    };

    if let Err(error) = result {
        // Only a path proven absent above is removed, so a failed scaffolder can
        // never delete pre-existing user work.
        let _ = std::fs::remove_dir_all(&target);
        return Err(error);
    }
    Ok(target)
}

#[tauri::command]
pub async fn scaffold_project(
    app: AppHandle,
    name: String,
    parent: String,
    template: String,
    operation_id: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Project, String> {
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| "signed_out".to_string())?;
    let store = store.inner().clone();
    let operation_id = if operation_id.trim().is_empty() {
        uuid::Uuid::new_v4().to_string()
    } else {
        operation_id
    };
    let work_app = app.clone();
    let event_operation_id = operation_id.clone();
    let project = tauri::async_runtime::spawn_blocking(move || {
        let target = scaffold_at(
            &work_app,
            &operation_id,
            &name,
            Path::new(&parent),
            &template,
        )?;
        register_project_at(&store, &user_id, &target, "scaffold", None)
    })
    .await
    .map_err(|error| error.to_string())??;
    emit_line(&app, &event_operation_id, "system", "Project created");
    Ok(project)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_safe_single_folder_names() {
        assert_eq!(validate_name("my-app").unwrap(), "my-app");
        for value in ["", ".hidden", "../escape", "two words", "a/b"] {
            assert!(validate_name(value).is_err(), "accepted {value}");
        }
    }

    #[test]
    fn empty_template_creates_only_inside_target() {
        let parent = std::env::temp_dir().join(format!("vox-scaffold-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&parent).unwrap();
        let target = parent.join("demo");
        create_empty(&target).unwrap();
        assert!(target.join("README.md").exists());
        assert!(target.join(".gitignore").exists());
        std::fs::remove_dir_all(parent).unwrap();
    }
}
