//! Local store — WAL + snapshot persistence for the node/edge graph (feature
//! spec T7 "Build local store v1 in execm").
//!
//! Every mutation is appended to a checksummed WAL line before being applied
//! in memory, so a crash mid-write can only lose the tail of an unflushed
//! line, never corrupt earlier state (checked at replay via the checksum).
//! `compact()` folds the current in-memory state into a snapshot file and
//! truncates the WAL — the maintenance path from technical PRD "Segments" /
//! feature spec "max segment count before compact".

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::model::{now_ms, MemoryEdge, MemoryNode};
use crate::vault::Vault;

const WAL_FILE: &str = "wal.log";
const SNAPSHOT_FILE: &str = "snapshot.json";
/// After this many WAL lines accumulate since the last snapshot, fold them in
/// automatically (technical PRD "max segment count before compact").
pub const AUTO_COMPACT_THRESHOLD: usize = 200;
/// Hard cap on a single `export` response (feature spec T15 bound).
const EXPORT_MAX_NODES: usize = 5000;

#[derive(Debug, Clone, Serialize, Deserialize)]
enum WalOp {
    // Boxed: `MemoryNode` is much larger than the other variants, and this
    // enum is copied around on every WAL append/replay.
    PutNode(Box<MemoryNode>),
    PutEdge(MemoryEdge),
    Forget(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct WalLine {
    seq: u64,
    op: WalOp,
    checksum: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Snapshot {
    nodes: Vec<MemoryNode>,
    edges: Vec<MemoryEdge>,
}

fn checksum_of(op: &WalOp) -> Result<String> {
    let bytes = serde_json::to_vec(op)?;
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    Ok(format!("{:x}", hasher.finalize()))
}

pub struct Store {
    data_dir: PathBuf,
    vault: Arc<dyn Vault>,
    nodes: HashMap<String, MemoryNode>,
    edges: Vec<MemoryEdge>,
    next_seq: u64,
    lines_since_snapshot: usize,
    wal_file: File,
}

impl Store {
    pub fn open(data_dir: &Path, vault: Arc<dyn Vault>) -> Result<Self> {
        fs::create_dir_all(data_dir).context("creating execm data dir")?;
        let snapshot = load_snapshot(data_dir, vault.as_ref())?;
        let mut nodes = HashMap::new();
        for n in snapshot.nodes {
            nodes.insert(n.id.clone(), n);
        }
        let mut store = Store {
            data_dir: data_dir.to_path_buf(),
            vault,
            nodes,
            edges: snapshot.edges,
            next_seq: 0,
            lines_since_snapshot: 0,
            wal_file: OpenOptions::new()
                .create(true)
                .append(true)
                .open(data_dir.join(WAL_FILE))
                .context("opening WAL for append")?,
        };
        store.replay_wal()?;
        Ok(store)
    }

    fn wal_path(&self) -> PathBuf {
        self.data_dir.join(WAL_FILE)
    }

    fn snapshot_path(&self) -> PathBuf {
        self.data_dir.join(SNAPSHOT_FILE)
    }

    fn replay_wal(&mut self) -> Result<()> {
        let path = self.wal_path();
        if !path.exists() {
            return Ok(());
        }
        let file = File::open(&path)?;
        let reader = BufReader::new(file);
        let mut max_seq = 0u64;
        let mut count = 0usize;
        for line in reader.lines() {
            let line = line?;
            if line.trim().is_empty() {
                continue;
            }
            let decoded = decode_line(&line, self.vault.as_ref())?;
            let wal_line: WalLine = serde_json::from_str(&decoded)?;
            let expect = checksum_of(&wal_line.op)?;
            if expect != wal_line.checksum {
                bail!(
                    "WAL checksum mismatch at seq {} — refusing to replay",
                    wal_line.seq
                );
            }
            apply_op(&mut self.nodes, &mut self.edges, wal_line.op);
            max_seq = max_seq.max(wal_line.seq);
            count += 1;
        }
        self.next_seq = max_seq + if count > 0 { 1 } else { 0 };
        self.lines_since_snapshot = count;
        Ok(())
    }

    fn append(&mut self, op: WalOp) -> Result<()> {
        let seq = self.next_seq;
        self.next_seq += 1;
        let checksum = checksum_of(&op)?;
        let line = WalLine { seq, op, checksum };
        let json = serde_json::to_string(&line)?;
        let encoded = encode_line(&json, self.vault.as_ref())?;
        self.wal_file.write_all(encoded.as_bytes())?;
        self.wal_file.write_all(b"\n")?;
        self.wal_file.flush()?;
        apply_op(&mut self.nodes, &mut self.edges, line.op);
        self.lines_since_snapshot += 1;
        if self.lines_since_snapshot >= AUTO_COMPACT_THRESHOLD {
            self.compact()?;
        }
        Ok(())
    }

    pub fn put_node(&mut self, node: MemoryNode) -> Result<()> {
        self.append(WalOp::PutNode(Box::new(node)))
    }

    pub fn put_edge(&mut self, edge: MemoryEdge) -> Result<()> {
        self.append(WalOp::PutEdge(edge))
    }

    pub fn forget(&mut self, id: &str) -> Result<()> {
        self.append(WalOp::Forget(id.to_string()))
    }

    pub fn nodes(&self) -> impl Iterator<Item = &MemoryNode> {
        self.nodes.values()
    }

    pub fn node(&self, id: &str) -> Option<&MemoryNode> {
        self.nodes.get(id)
    }

    pub fn edges(&self) -> &[MemoryEdge] {
        &self.edges
    }

    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    /// Run the layered extraction pass (feature spec T9). Kept as its own
    /// entry point — decoupled from `compact()`'s WAL-size trigger — so
    /// callers (today: `main.rs`, on its own write-count cadence) can't
    /// recurse into `compact()` while already inside it.
    pub fn extract(&mut self) -> Result<()> {
        crate::extraction::run(self)
    }

    /// Current on-disk WAL size in bytes — a resource-visibility signal
    /// (feature spec "max write queue disk bytes" / T15 telemetry). 0 if the
    /// file can't be stat'd for any reason (never fatal).
    pub fn wal_bytes(&self) -> u64 {
        fs::metadata(self.wal_path()).map(|m| m.len()).unwrap_or(0)
    }

    /// Current on-disk snapshot size in bytes, 0 if none exists yet.
    pub fn snapshot_bytes(&self) -> u64 {
        fs::metadata(self.snapshot_path())
            .map(|m| m.len())
            .unwrap_or(0)
    }

    /// Export nodes/edges, optionally filtered to one user (feature spec T15
    /// "forget/export"). Bounded to `EXPORT_MAX_NODES` so a runaway local
    /// store can't produce an unbounded export payload; `truncated` tells the
    /// caller more nodes exist than were returned.
    pub fn export(&self, user_id: Option<&str>) -> (Vec<MemoryNode>, Vec<MemoryEdge>, bool) {
        let mut nodes: Vec<MemoryNode> = self
            .nodes
            .values()
            .filter(|n| user_id.map(|u| n.scope.user_id == u).unwrap_or(true))
            .cloned()
            .collect();
        let truncated = nodes.len() > EXPORT_MAX_NODES;
        nodes.truncate(EXPORT_MAX_NODES);
        let exported_ids: std::collections::HashSet<&String> =
            nodes.iter().map(|n| &n.id).collect();
        let edges = self
            .edges
            .iter()
            .filter(|e| exported_ids.contains(&e.from) && exported_ids.contains(&e.to))
            .cloned()
            .collect();
        (nodes, edges, truncated)
    }

    /// Import previously exported nodes/edges (feature spec T15 restore
    /// path). Each node/edge goes through the normal WAL-appended write path
    /// — an import is indistinguishable from any other write for replay/
    /// crash-safety purposes. Returns the number of nodes imported.
    pub fn import(&mut self, nodes: Vec<MemoryNode>, edges: Vec<MemoryEdge>) -> Result<usize> {
        let count = nodes.len();
        for n in nodes {
            self.put_node(n)?;
        }
        for e in edges {
            self.put_edge(e)?;
        }
        Ok(count)
    }

    /// Fold current in-memory state into a snapshot and truncate the WAL.
    /// Also runs TTL expiry + importance decay (feature spec "Maintenance And
    /// Resource Controls" / technical PRD compaction step).
    pub fn compact(&mut self) -> Result<()> {
        let now = now_ms();
        self.nodes.retain(|_, n| match n.ttl {
            Some(ttl) => n.created_at + ttl > now,
            None => true,
        });
        for n in self.nodes.values_mut() {
            n.importance = decay_importance(n.importance, now - n.updated_at);
        }
        let live_ids: std::collections::HashSet<&String> = self.nodes.keys().collect();
        self.edges
            .retain(|e| live_ids.contains(&e.from) && live_ids.contains(&e.to));

        let snapshot = Snapshot {
            nodes: self.nodes.values().cloned().collect(),
            edges: self.edges.clone(),
        };
        let json = serde_json::to_vec(&snapshot)?;
        let ciphertext = self.vault.encrypt(&json)?;
        let tmp = self.snapshot_path().with_extension("json.tmp");
        fs::write(&tmp, &ciphertext)?;
        fs::rename(&tmp, self.snapshot_path())?;

        // Truncate WAL: reopen for write(truncate) then reopen the append handle.
        File::create(self.wal_path())?;
        self.wal_file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.wal_path())?;
        self.lines_since_snapshot = 0;
        Ok(())
    }
}

fn decay_importance(importance: f64, age_ms: i64) -> f64 {
    // Half-life-ish decay: importance halves roughly every 30 days of no
    // updates. Deliberately simple/deterministic (feature spec explicitly
    // defers real scoring strategy work).
    const HALF_LIFE_MS: f64 = 30.0 * 24.0 * 60.0 * 60.0 * 1000.0;
    if age_ms <= 0 {
        return importance;
    }
    let decay = 0.5f64.powf(age_ms as f64 / HALF_LIFE_MS);
    (importance * decay).max(0.0)
}

fn apply_op(nodes: &mut HashMap<String, MemoryNode>, edges: &mut Vec<MemoryEdge>, op: WalOp) {
    match op {
        WalOp::PutNode(n) => {
            nodes.insert(n.id.clone(), *n);
        }
        WalOp::PutEdge(e) => edges.push(e),
        WalOp::Forget(id) => {
            nodes.remove(&id);
            edges.retain(|e| e.from != id && e.to != id);
        }
    }
}

fn load_snapshot(data_dir: &Path, vault: &dyn Vault) -> Result<Snapshot> {
    let path = data_dir.join(SNAPSHOT_FILE);
    if !path.exists() {
        return Ok(Snapshot::default());
    }
    let ciphertext = fs::read(&path)?;
    let plaintext = vault.decrypt(&ciphertext)?;
    Ok(serde_json::from_slice(&plaintext)?)
}

fn encode_line(json: &str, vault: &dyn Vault) -> Result<String> {
    let ciphertext = vault.encrypt(json.as_bytes())?;
    Ok(base64_encode(&ciphertext))
}

fn decode_line(line: &str, vault: &dyn Vault) -> Result<String> {
    let bytes = base64_decode(line)?;
    let plaintext = vault.decrypt(&bytes)?;
    Ok(String::from_utf8(plaintext)?)
}

// Minimal base64 (no external dep): WAL lines must stay newline-free even
// when the vault produces raw ciphertext bytes.
const B64_ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);
        let n = ((b0 as u32) << 16) | ((b1 as u32) << 8) | (b2 as u32);
        out.push(B64_ALPHABET[((n >> 18) & 0x3f) as usize] as char);
        out.push(B64_ALPHABET[((n >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            B64_ALPHABET[((n >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            B64_ALPHABET[(n & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn base64_decode(s: &str) -> Result<Vec<u8>> {
    fn val(c: u8) -> Option<u32> {
        match c {
            b'A'..=b'Z' => Some((c - b'A') as u32),
            b'a'..=b'z' => Some((c - b'a' + 26) as u32),
            b'0'..=b'9' => Some((c - b'0' + 52) as u32),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let bytes: Vec<u8> = s.bytes().filter(|b| *b != b'=').collect();
    let mut out = Vec::with_capacity(bytes.len() * 3 / 4 + 3);
    let mut buf = 0u32;
    let mut bits = 0u32;
    for b in bytes {
        let v = val(b).context("invalid base64 byte")?;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{MemoryScope, MemoryScopeKind, MemorySource, MemorySourceKind};
    use crate::vault::PlaintextVault;
    use std::sync::Arc;
    use tempfile::tempdir;

    fn sample_node(id: &str) -> MemoryNode {
        MemoryNode {
            id: id.to_string(),
            kind: crate::model::MemoryKind::Fact,
            text: "user prefers concise answers".into(),
            summary: None,
            embedding: None,
            created_at: now_ms(),
            updated_at: now_ms(),
            source: MemorySource {
                kind: MemorySourceKind::User,
                id: None,
            },
            scope: MemoryScope {
                kind: MemoryScopeKind::User,
                user_id: "u1".into(),
                workspace_id: None,
                session_id: None,
            },
            entities: vec![],
            tags: vec![],
            importance: 1.0,
            ttl: None,
            refs: vec![],
            provenance: HashMap::new(),
        }
    }

    #[test]
    fn base64_round_trips_arbitrary_bytes() {
        for len in [0usize, 1, 2, 3, 4, 16, 31] {
            let data: Vec<u8> = (0..len as u8).collect();
            let enc = base64_encode(&data);
            let dec = base64_decode(&enc).unwrap();
            assert_eq!(dec, data, "len={len}");
        }
    }

    #[test]
    fn put_node_persists_across_reopen_without_compaction() {
        let dir = tempdir().unwrap();
        let vault: Arc<dyn Vault> = Arc::new(PlaintextVault);
        {
            let mut store = Store::open(dir.path(), vault.clone()).unwrap();
            store.put_node(sample_node("m1")).unwrap();
        }
        let store2 = Store::open(dir.path(), vault).unwrap();
        assert_eq!(store2.len(), 1);
        assert!(store2.node("m1").is_some());
    }

    #[test]
    fn compact_survives_reopen() {
        let dir = tempdir().unwrap();
        let vault: Arc<dyn Vault> = Arc::new(PlaintextVault);
        {
            let mut store = Store::open(dir.path(), vault.clone()).unwrap();
            store.put_node(sample_node("m1")).unwrap();
            store.compact().unwrap();
            store.put_node(sample_node("m2")).unwrap();
        }
        let store2 = Store::open(dir.path(), vault).unwrap();
        assert_eq!(store2.len(), 2);
    }

    #[test]
    fn forget_removes_node_and_its_edges() {
        let dir = tempdir().unwrap();
        let vault: Arc<dyn Vault> = Arc::new(PlaintextVault);
        let mut store = Store::open(dir.path(), vault).unwrap();
        store.put_node(sample_node("m1")).unwrap();
        store.put_node(sample_node("m2")).unwrap();
        store
            .put_edge(MemoryEdge {
                from: "m1".into(),
                to: "m2".into(),
                relation: "mentions".into(),
                weight: 1.0,
                created_at: now_ms(),
            })
            .unwrap();
        store.forget("m1").unwrap();
        assert!(store.node("m1").is_none());
        assert!(store.edges().is_empty());
    }

    #[test]
    fn encrypted_vault_round_trips_through_reopen() {
        use crate::vault::LocalKeyVault;
        let dir = tempdir().unwrap();
        let key_path = crate::vault::default_key_path(dir.path());
        let vault: Arc<dyn Vault> = Arc::new(LocalKeyVault::open_or_create(&key_path).unwrap());
        {
            let mut store = Store::open(dir.path(), vault.clone()).unwrap();
            store.put_node(sample_node("m1")).unwrap();
        }
        let vault2: Arc<dyn Vault> = Arc::new(LocalKeyVault::open_or_create(&key_path).unwrap());
        let store2 = Store::open(dir.path(), vault2).unwrap();
        assert_eq!(store2.len(), 1);
    }
}
