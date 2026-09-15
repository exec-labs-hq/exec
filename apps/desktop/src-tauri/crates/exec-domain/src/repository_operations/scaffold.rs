use super::*;

pub async fn start_scaffold(
    operations: Arc<dyn Operations>,
    name: String,
    parent: String,
    template: String,
    store: Arc<Store>,
    user_id: String,
) -> Result<OperationSnapshot, ServiceError> {
    let name = validate_repository_name(&name)?;
    if !supported_template(&template) {
        return Err(safe_error(
            "invalid_input",
            "Choose a supported repository template.",
            false,
        ));
    }
    validate_template_repository_name(&template, &name)?;
    let parent = PathBuf::from(parent)
        .canonicalize()
        .map_err(|_| io_error("The parent folder is unavailable."))?;
    let target = parent.join(&name);
    if target.exists() {
        return Err(safe_error(
            "conflict",
            "A folder with this repository name already exists here.",
            false,
        ));
    }
    let nextjs = if template == "nextjs" {
        require_developer_tool(
            "node",
            "Next.js requires Node.js 20.9 or later. Install Node.js from nodejs.org, then restart Exec.",
        )?;
        Some(require_developer_tool(
            "npx",
            "Next.js requires Node.js 20.9 or later. Install Node.js from nodejs.org, then restart Exec.",
        )?)
    } else {
        None
    };
    let python = if template == "fastapi" {
        Some(require_developer_tool(
            "python3",
            "FastAPI requires Python 3.10 or later. Install Python from python.org, then restart Exec.",
        )?)
    } else {
        None
    };
    let (snapshot, cancellation) = accept(
        operations.as_ref(),
        OperationKind::ScaffoldRepository,
        Some(target.to_string_lossy().into_owned()),
        "Starting repository creation…",
    )?;
    let id = snapshot.id.clone();
    let task_operations = operations.clone();
    let task_store = store;
    tokio::spawn(async move {
        let scaffold_result: Result<(), ServiceError> = match template.as_str() {
            "empty" => {
                let create_target = target.clone();
                tokio::task::spawn_blocking(move || create_empty_repository(&create_target))
                    .await
                    .map_err(|_| ServiceError::internal())
                    .and_then(|result| result)
            }
            "nextjs" => tool_command(
                &task_operations,
                &id,
                nextjs.expect("Next.js tool preflight must provide npx").into_os_string(),
                vec![
                    "--yes".into(), "create-next-app@latest".into(), name.clone().into(),
                    "--typescript".into(), "--tailwind".into(), "--eslint".into(),
                    "--app".into(), "--use-npm".into(),
                ],
                &parent,
                cancellation.clone(),
            )
            .await
            .map(|_| ())
            .map_err(|failure| {
                scaffold_setup_failure(
                    failure,
                    "Couldn't create the Next.js repository. Check your internet connection and try again.",
                )
            }),
            "fastapi" => async {
                tokio::fs::create_dir(&target)
                    .await
                    .map_err(|_| io_error("The FastAPI repository folder could not be created."))?;
                let python = python.expect("FastAPI tool preflight must provide Python");
                tool_command(
                    &task_operations,
                    &id,
                    python.into_os_string(),
                    vec!["-m".into(), "venv".into(), ".venv".into()],
                    &target,
                    cancellation.clone(),
                )
                .await
                .map_err(|failure| {
                    scaffold_setup_failure(
                        failure,
                        "Couldn't set up Python for this FastAPI repository. Install Python 3.10 or later, then try again.",
                    )
                })?;
                tool_command(
                    &task_operations,
                    &id,
                    target.join(".venv/bin/python").into_os_string(),
                    vec!["-m".into(), "pip".into(), "install".into(), "fastapi".into(), "uvicorn".into()],
                    &target,
                    cancellation.clone(),
                )
                .await
                .map_err(|failure| {
                    scaffold_setup_failure(
                        failure,
                        "Couldn't install the FastAPI dependencies. Check your internet connection and try again.",
                    )
                })?;
                let main_path = target.join("main.py");
                let requirements_path = target.join("requirements.txt");
                let ignore_path = target.join(".gitignore");
                tokio::task::spawn_blocking(move || {
                    std::fs::write(main_path, "from fastapi import FastAPI\n\napp = FastAPI()\n\n\n@app.get(\"/\")\ndef read_root() -> dict[str, str]:\n    return {\"message\": \"Hello from Exec\"}\n")?;
                    std::fs::write(requirements_path, "fastapi\nuvicorn\n")?;
                    std::fs::write(ignore_path, ".venv/\n__pycache__/\n")
                })
                .await
                .map_err(|_| ServiceError::internal())?
                .map_err(|_| io_error("The FastAPI starter files could not be written."))
            }
            .await,
            _ => unreachable!(),
        };
        if let Err(error) = scaffold_result {
            let cleaned = cleanup_owned(&target, policy::SCAFFOLD.cleanup_timeout).await;
            let state = if error.code == "cancelled" {
                OperationState::Cancelled
            } else if error.code.contains("timed_out") {
                OperationState::TimedOut
            } else {
                OperationState::Failed
            };
            finish_failure(
                task_operations.as_ref(),
                &id,
                state,
                if cleaned {
                    error
                } else {
                    cleanup_warning(&target)
                },
            );
            return;
        }
        match register_path(
            &task_operations,
            &id,
            task_store,
            user_id,
            target.clone(),
            "scaffold",
            None,
            cancellation,
        )
        .await
        {
            Ok(repository) => finish_success(
                task_operations.as_ref(),
                &id,
                &repository,
                "Repository created.",
            ),
            Err(error) => {
                let cleaned = cleanup_owned(&target, policy::SCAFFOLD.cleanup_timeout).await;
                let state = if error.code == "cancelled" {
                    OperationState::Cancelled
                } else if error.code.contains("timed_out") {
                    OperationState::TimedOut
                } else {
                    OperationState::Failed
                };
                finish_failure(
                    task_operations.as_ref(),
                    &id,
                    state,
                    if cleaned {
                        error
                    } else {
                        cleanup_warning(&target)
                    },
                );
            }
        }
    });
    Ok(snapshot)
}
