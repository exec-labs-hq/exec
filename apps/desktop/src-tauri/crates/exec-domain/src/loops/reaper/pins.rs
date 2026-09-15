use std::path::PathBuf;
use std::sync::Arc;

use crate::store::Store;

use super::super::starter::PIN_NAMESPACE;
use super::workspace::git;

/// Remove report pins whose Run no longer exists.
pub async fn prune_pins(store: &Arc<Store>, user_id: &str, repository_path: &str) {
    const PINS_PER_PASS: usize = 50;
    let repository = PathBuf::from(repository_path);
    let Ok(listing) = git(
        &repository,
        vec![
            "for-each-ref".into(),
            "--format=%(refname)".into(),
            PIN_NAMESPACE.into(),
        ],
    )
    .await
    else {
        return;
    };
    let refs: Vec<String> = listing
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .take(PINS_PER_PASS)
        .map(str::to_string)
        .collect();
    if refs.is_empty() {
        return;
    }
    let run_ids: Vec<String> = refs
        .iter()
        .filter_map(|name| name.rsplit('/').next().map(str::to_string))
        .collect();
    let lookup_store = store.clone();
    let lookup_user = user_id.to_string();
    let lookup_ids = run_ids.clone();
    let Ok(Ok(existing)) = tokio::task::spawn_blocking(move || {
        lookup_store.existing_loop_runs(&lookup_user, &lookup_ids)
    })
    .await
    else {
        return;
    };
    for (name, run_id) in refs.iter().zip(run_ids) {
        if existing.contains(&run_id) {
            continue;
        }
        let _ = git(
            &repository,
            vec!["update-ref".into(), "-d".into(), name.clone().into()],
        )
        .await;
    }
}

pub async fn forget(store: &Arc<Store>, user_id: &str, loop_id: &str) -> bool {
    let store = store.clone();
    let user_id = user_id.to_string();
    let loop_id = loop_id.to_string();
    matches!(
        tokio::task::spawn_blocking(move || {
            store.forget_loop_workspace(&user_id, &loop_id, chrono::Utc::now().timestamp_millis())
        })
        .await,
        Ok(Ok(()))
    )
}
