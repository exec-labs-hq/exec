//! Internal component of the usage projection.

use super::*;

#[derive(Clone)]
pub struct Target {
    pub repository_id: String,
    pub repository_name: String,
    pub identity: Option<RepositoryIdentity>,
}

/// A deterministic opaque key for one physical Git identity in this account.
///
/// This is a display-projection key, never an authorization credential. It is
/// minted only after native code resolves a trusted source directory to exact
/// Git identity. The renderer receives neither that identity nor a path, and
/// a later native command cannot turn this key back into a filesystem target.
pub fn local_observation_project_id(user_id: &str, identity: RepositoryIdentity) -> String {
    let mut hash = Sha256::new();
    hash.update(b"exec-local-observation-project-v1\0");
    hash.update(user_id.as_bytes());
    hash.update(identity.device.to_le_bytes());
    hash.update(identity.inode.to_le_bytes());
    let digest = hash.finalize();
    let suffix = digest[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    format!("observation_{suffix}")
}

pub fn targets(repositories: Vec<Repository>) -> Vec<Target> {
    repositories
        .into_iter()
        .map(|repository| Target {
            identity: repository_match::resolve_identity(Path::new(&repository.path)),
            repository_id: repository.id,
            repository_name: repository.name,
        })
        .collect()
}
