//! Desktop adapters for the portable authenticated cloud API.

pub(crate) mod gateway;

use serde::de::DeserializeOwned;
use tauri::AppHandle;

pub use exec_domain::cloud_api::Request;

use gateway::DesktopCloudGateway;

pub(crate) async fn send<T: DeserializeOwned>(
    app: &AppHandle,
    request: Request<'_>,
) -> Result<T, crate::reliability::ServiceError> {
    let gateway = DesktopCloudGateway::new(app.clone());
    exec_domain::cloud_api::send(&gateway, request).await
}
