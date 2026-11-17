//! Scene clipboard (contracts 8.5.1): Copy writes Figma-compatible HTML and plain text, Paste adopts
//! scene HTML through the media owner and defers a pasteboard image to the existing import owner.
mod adopt;
mod copy;
mod fig_import;
#[cfg(test)]
mod fig_import_tests;
mod paste;
#[cfg(test)]
mod paste_tests;
pub(in crate::studio) mod pasteboard;
#[cfg(all(test, target_os = "macos"))]
mod pasteboard_route_tests;
mod port;
mod replies;
mod run;
#[cfg(test)]
mod tests;

use std::future::Future;
use std::time::Duration;

use exec_domain::reliability::ServiceError;

use super::{deadline::Deadline, host::errors};

pub(crate) use fig_import::run_import_fig;
pub(crate) use run::{run_copy, run_paste};

pub(super) const MAX_NODE_IDS: usize = 1_000;
pub(super) const MAX_HTML: usize = 268_435_456;
pub(super) const MAX_PLAIN: usize = 8 * 1024 * 1024;
pub(super) const MAX_IMAGES: usize = super::media_registry::MAX_IMPORT_FILES;
pub(super) const MAX_IMAGE_BYTES: usize = super::media_registry::MAX_FILE_BYTES;
pub(super) const MAX_TOTAL_BYTES: usize = 268_435_456;
pub(super) const MAX_PASTED_NODES: usize = 10_000;

/// Every step is bounded by the original command deadline, whatever the owner under it does.
pub(super) async fn bounded<T>(
    deadline: Deadline,
    work: impl Future<Output = Result<T, ServiceError>>,
) -> Result<T, ServiceError> {
    let remaining = deadline.remaining(Duration::from_secs(42))?;
    tokio::time::timeout(remaining, work)
        .await
        .map_err(|_| errors::timeout())?
}

pub(crate) fn validate_node_ids(ids: &[String]) -> Result<(), ServiceError> {
    let unique: std::collections::HashSet<&String> = ids.iter().collect();
    if ids.is_empty()
        || ids.len() > MAX_NODE_IDS
        || unique.len() != ids.len()
        || ids.iter().any(|id| super::validation::id(id).is_err())
    {
        return Err(errors::invalid());
    }
    Ok(())
}
