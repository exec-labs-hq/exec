use super::*;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScaffoldRequirements {
    pub node_available: bool,
    pub python_available: bool,
    pub installer: Option<String>,
}

pub(super) fn supported_template(template: &str) -> bool {
    matches!(template, "empty" | "nextjs" | "fastapi")
}
pub(super) fn create_empty_repository(target: &Path) -> Result<(), ServiceError> {
    std::fs::create_dir(target)
        .map_err(|_| io_error("The repository folder could not be created."))?;
    let name = target
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("Repository");
    std::fs::write(
        target.join("README.md"),
        format!("# {name}\n\nCreated with Exec Quick start.\n"),
    )
    .map_err(|_| io_error("The repository README could not be written."))?;
    std::fs::write(
        target.join(".gitignore"),
        ".DS_Store\n.env\n.env.local\nnode_modules/\n__pycache__/\n.venv/\n",
    )
    .map_err(|_| io_error("The repository ignore file could not be written."))
}
