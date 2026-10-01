//! Desktop path discovery over portable Exec path allocation rules.

use tauri::{AppHandle, Manager};

use crate::reliability::ServiceError;
pub use exec_domain::paths::{PrivateRoots, VisibleRoots};

/// Resolves the visible root from the desktop host, then delegates all path
/// construction to `exec-domain`.
pub fn visible_roots(app: &AppHandle) -> Result<VisibleRoots, ServiceError> {
    let home = crate::qa::home_root(app).map_err(|_| root_error())?;
    Ok(VisibleRoots::from_home(&home))
}

/// Resolves the private root from the desktop host and refuses any accidental
/// overlap with the visible repository tree.
pub fn private_roots(app: &AppHandle) -> Result<PrivateRoots, ServiceError> {
    let app_data = app.path().app_data_dir().map_err(|_| root_error())?;
    let home = crate::qa::home_root(app).map_err(|_| root_error())?;
    let visible = VisibleRoots::from_home(&home);
    let private = PrivateRoots::from_app_data(&app_data);
    if private
        .all()
        .iter()
        .any(|path| path.starts_with(&visible.root))
    {
        return Err(root_error());
    }
    Ok(private)
}

fn root_error() -> ServiceError {
    ServiceError::new(
        "workspace_root_unavailable",
        "Exec could not find its storage folder.",
        true,
    )
}
