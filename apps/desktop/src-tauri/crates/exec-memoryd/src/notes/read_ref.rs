use super::{conflict, Lane, NoteError, NoteScope, Result};
use exec_memory_protocol::NoteReadRef;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};
const MAX_TOKENS: usize = 10_000;
const TTL: Duration = Duration::from_secs(3600);
const PURGE_INTERVAL: Duration = Duration::from_secs(60);
#[derive(Clone)]
pub(crate) struct ReadTarget {
    pub lane_path: PathBuf,
    pub scope: NoteScope,
    pub identity: (u64, u64),
    pub filename: String,
    pub id: String,
    pub revision: u32,
    pub hash: String,
    expires: Instant,
}
type FileKey = (PathBuf, String, (u64, u64));
struct TokenIndex {
    targets: HashMap<String, ReadTarget>,
    latest: HashMap<FileKey, String>,
    next_purge: Instant,
}
impl Default for TokenIndex {
    fn default() -> Self {
        Self {
            targets: HashMap::new(),
            latest: HashMap::new(),
            next_purge: Instant::now() + PURGE_INTERVAL,
        }
    }
}
impl TokenIndex {
    fn purge(&mut self, now: Instant) {
        self.targets.retain(|_, target| target.expires > now);
        self.latest
            .retain(|_, token| self.targets.contains_key(token));
        self.next_purge = now + PURGE_INTERVAL;
    }
}
#[derive(Default)]
pub(crate) struct ReadTokens {
    index: Mutex<TokenIndex>,
}
impl ReadTokens {
    pub fn issue(
        &self,
        lane: &Lane,
        filename: &str,
        id: &str,
        revision: u32,
        hash: &str,
    ) -> Result<NoteReadRef> {
        let identity = lane.dir.identity()?;
        let key = (lane.path().to_path_buf(), filename.into(), identity);
        let now = Instant::now();
        let mut index = self.index.lock().map_err(|_| NoteError::Limit)?;
        if now >= index.next_purge {
            index.purge(now);
        }
        if let Some(token) = index.latest.get(&key) {
            if index.targets.get(token).is_some_and(|target| {
                target.expires > now
                    && target.id == id
                    && target.scope == lane.scope()
                    && target.revision == revision
                    && target.hash == hash
            }) {
                return Ok(NoteReadRef {
                    read_token: token.clone(),
                    revision,
                    content_hash: hash.into(),
                });
            }
        }
        if index.targets.len() >= MAX_TOKENS {
            index.purge(now);
        }
        if index.targets.len() >= MAX_TOKENS {
            return Err(NoteError::Limit);
        }
        let token = uuid::Uuid::new_v4().to_string();
        index.targets.insert(
            token.clone(),
            ReadTarget {
                lane_path: lane.path().into(),
                scope: lane.scope(),
                identity,
                filename: filename.into(),
                id: id.into(),
                revision,
                hash: hash.into(),
                expires: now + TTL,
            },
        );
        index.latest.insert(key, token.clone());
        Ok(NoteReadRef {
            read_token: token,
            revision,
            content_hash: hash.into(),
        })
    }
    pub fn resolve(&self, read: &NoteReadRef) -> Result<ReadTarget> {
        let index = self.index.lock().map_err(|_| NoteError::Limit)?;
        let target = index
            .targets
            .get(&read.read_token)
            .filter(|target| target.expires > Instant::now())
            .ok_or_else(|| conflict("invalid_read_token"))?;
        if read.revision != target.revision || read.content_hash != target.hash {
            return Err(conflict("changed_read_reference"));
        }
        Ok(target.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tokens_dedupe_by_file_identity_expire_and_reject_forged_versions() {
        let root = tempfile::tempdir().unwrap();
        let lane = Lane::personal(root.path()).unwrap();
        let tokens = ReadTokens::default();
        let reference = tokens.issue(&lane, "note.md", "id", 1, "digest").unwrap();
        assert_eq!(
            reference,
            tokens.issue(&lane, "note.md", "id", 1, "digest").unwrap()
        );
        let mut forged = reference.clone();
        forged.content_hash = "forged".into();
        assert!(tokens.resolve(&forged).is_err());
        tokens
            .index
            .lock()
            .unwrap()
            .targets
            .get_mut(&reference.read_token)
            .unwrap()
            .expires = Instant::now();
        assert!(tokens.resolve(&reference).is_err());
        assert_ne!(
            reference.read_token,
            tokens
                .issue(&lane, "note.md", "id", 1, "digest")
                .unwrap()
                .read_token
        );
    }
}
