use super::*;

pub fn check_scaffold_requirements(template: String) -> Result<ScaffoldRequirements, ServiceError> {
    if !supported_template(&template) {
        return Err(safe_error(
            "invalid_input",
            "Choose a supported repository template.",
            false,
        ));
    }
    Ok(ScaffoldRequirements {
        node_available: resolve_developer_tool("node").is_some()
            && resolve_developer_tool("npx").is_some(),
        python_available: resolve_developer_tool("python3").is_some(),
        installer: available_runtime_installer(),
    })
}

pub async fn start_install_scaffold_requirement(
    operations: Arc<dyn Operations>,
    requirement: String,
    installer: String,
) -> Result<OperationSnapshot, ServiceError> {
    if !matches!(requirement.as_str(), "node" | "python") {
        return Err(safe_error(
            "invalid_input",
            "Choose a supported installation action.",
            false,
        ));
    }
    if available_runtime_installer().as_deref() != Some(installer.as_str()) {
        return Err(safe_error(
            "installer_unavailable",
            "The selected installer is no longer available.",
            false,
        ));
    }
    let (program, args) = runtime_install_command(&requirement, &installer)?;
    let (snapshot, cancellation) = accept(
        operations.as_ref(),
        OperationKind::InstallRuntime,
        None,
        if requirement == "node" {
            "Installing Node.js…"
        } else {
            "Installing Python…"
        },
    )?;
    let id = snapshot.id.clone();
    let task_operations = operations.clone();
    tokio::spawn(async move {
        let result = tool_command(
            &task_operations,
            &id,
            program.into_os_string(),
            args,
            Path::new("/"),
            cancellation,
        )
        .await;
        match result {
            Ok(_) => finish_success(task_operations.as_ref(), &id, &serde_json::json!({}), "Installation complete."),
            Err(failure) => finish_failure(
                task_operations.as_ref(),
                &id,
                process_terminal(&failure),
                scaffold_setup_failure(
                    failure,
                    "The installation could not be completed. Check your internet connection and try again.",
                ),
            ),
        }
    });
    Ok(snapshot)
}
