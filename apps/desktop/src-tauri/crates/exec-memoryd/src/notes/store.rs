use super::{
    atomic_replace, content_hash, index, read_ref::ReadTokens, Catalog, Lane, Note, NoteError,
    RecoveryFiles, RecoverySpool, Result,
};
use exec_memory_protocol::NoteReadRef;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
#[derive(Debug, Clone)]
pub struct NoteRead {
    pub note: Note,
    pub path: PathBuf,
    pub read_ref: NoteReadRef,
    pub recovery_files: Option<RecoveryFiles>,
}
pub struct NoteStore {
    notes_root: super::dir::Dir,
    pub(crate) spool: RecoverySpool,
    pub(crate) tokens: ReadTokens,
    pub(crate) writes: Mutex<()>,
    parsed: Mutex<HashMap<PathBuf, (String, Note)>>,
    scan_budget_ms: AtomicU64,
}
type Stores = HashMap<(PathBuf, PathBuf), (Arc<NoteStore>, Instant)>;
static STORES: OnceLock<Mutex<Stores>> = OnceLock::new();
impl NoteStore {
    pub fn new(notes_root: &Path, recovery_root: &Path) -> Result<Self> {
        let root = super::dir::Dir::open(notes_root, true, true)?;
        Ok(Self {
            notes_root: root,
            spool: RecoverySpool::new(recovery_root)?,
            tokens: ReadTokens::default(),
            writes: Mutex::new(()),
            parsed: Mutex::new(HashMap::new()),
            scan_budget_ms: AtomicU64::new(super::catalog::SCAN_BUDGET.as_millis() as u64),
        })
    }
    pub fn shared(notes_root: &Path, recovery_root: &Path) -> Result<Arc<Self>> {
        let root = super::dir::Dir::open(notes_root, true, true)?;
        let recovery = super::dir::Dir::open(recovery_root, true, true)?;
        let key = (root.path, recovery.path);
        let mut stores = STORES
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .map_err(|_| NoteError::Limit)?;
        if let Some((store, used)) = stores.get_mut(&key) {
            *used = Instant::now();
            return Ok(store.clone());
        }
        if stores.len() >= 32 {
            let evict = stores
                .iter()
                .filter(|(_, (store, _))| Arc::strong_count(store) == 1)
                .min_by_key(|(_, (_, used))| *used)
                .map(|(key, _)| key.clone())
                .ok_or(NoteError::Limit)?;
            stores.remove(&evict); // Retired-profile tokens become stale; active owners cannot be evicted.
        }
        let store = Arc::new(Self::new(&key.0, &key.1)?);
        stores.insert(key, (store.clone(), Instant::now()));
        Ok(store)
    }
    pub fn personal_lane(&self) -> Result<Lane> {
        self.notes_root.revalidate()?;
        Lane::personal(&self.notes_root.path)
    }
    pub fn project_lane(&self, validated_checkout: &Path) -> Result<Lane> {
        Lane::project(validated_checkout)
    }
    pub fn catalog(&self, lane: &Lane) -> Result<Catalog> {
        let mut cache = self.parsed.lock().map_err(|_| NoteError::Limit)?;
        let budget = Duration::from_millis(self.scan_budget_ms.load(Ordering::Relaxed));
        Catalog::scan_cached(lane, &mut cache, budget)
    }
    /// Overrides the catalog scan bound for this store. Tests that check capacity, not speed, widen it so a slow disk cannot fail them.
    pub fn set_scan_budget(&self, budget: Duration) {
        self.scan_budget_ms
            .store(budget.as_millis() as u64, Ordering::Relaxed);
    }
    pub fn get(&self, lane: &Lane, id: &str) -> Result<NoteRead> {
        super::format::valid_id(id)?;
        let catalog = self.catalog(lane)?;
        let entry = catalog
            .entries
            .into_iter()
            .find(|e| e.note.id == id)
            .ok_or_else(|| NoteError::Invalid("memory not found or unreadable".into()))?;
        let filename = entry
            .path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| NoteError::Invalid("bad filename".into()))?;
        self.read_path(lane, filename)
    }
    /// Internal version markers have no authority and must be hydrated before output.
    pub(crate) fn snapshot_catalog_entries(
        &self,
        lane: &Lane,
        entries: &[super::CatalogEntry],
    ) -> Result<Vec<NoteRead>> {
        lane.dir.revalidate()?;
        let reads = entries
            .iter()
            .map(|entry| self.catalog_entry_snapshot(lane, entry))
            .collect::<Result<_>>()?;
        lane.dir.revalidate()?;
        Ok(reads)
    }
    fn catalog_entry_snapshot(&self, lane: &Lane, entry: &super::CatalogEntry) -> Result<NoteRead> {
        let filename = entry
            .path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| NoteError::Invalid("bad filename".into()))?;
        if entry.path != lane.absolute_path(filename)? || entry.note.scope != lane.scope() {
            return Err(NoteError::Invalid("catalog entry outside its lane".into()));
        }
        let read_ref = Self::snapshot_ref(entry);
        Ok(NoteRead {
            note: entry.note.clone(),
            path: entry.path.clone(),
            read_ref,
            recovery_files: None,
        })
    }
    fn snapshot_ref(entry: &super::CatalogEntry) -> NoteReadRef {
        NoteReadRef {
            read_token: String::new(),
            revision: entry.note.revision,
            content_hash: entry.content_hash.clone(),
        }
    }
    /// Freshly verify selected snapshot bytes before creating an externally usable token.
    pub(crate) fn read_snapshot(
        &self,
        lane: &Lane,
        path: &Path,
        id: &str,
        expected: &NoteReadRef,
        status: exec_memory_protocol::MemoryStatus,
    ) -> Result<NoteRead> {
        lane.dir.revalidate()?;
        let filename = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| NoteError::Invalid("bad filename".into()))?;
        if path != lane.absolute_path(filename)? {
            return Err(NoteError::Invalid("snapshot outside its lane".into()));
        }
        let bytes = lane.dir.read(filename, super::format::MAX_NOTE_BYTES)?;
        let note = super::parse(&bytes, filename, lane.scope())?;
        let hash = content_hash(&bytes);
        if note.id != id
            || note.revision != expected.revision
            || hash != expected.content_hash
            || note.status != status
        {
            return Err(super::conflict("changed_snapshot"));
        }
        let read_ref = self
            .tokens
            .issue(lane, filename, id, note.revision, &hash)?;
        lane.dir.revalidate()?;
        Ok(NoteRead {
            note,
            path: path.into(),
            read_ref,
            recovery_files: None,
        })
    }
    /// File-level read only. Caller must apply its requested status and authorization.
    pub fn read_path(&self, lane: &Lane, filename: &str) -> Result<NoteRead> {
        lane.dir.revalidate()?;
        let bytes = lane.dir.read(filename, super::format::MAX_NOTE_BYTES)?;
        let note = super::parse(&bytes, filename, lane.scope())?;
        let hash = content_hash(&bytes);
        let read_ref = self
            .tokens
            .issue(lane, filename, &note.id, note.revision, &hash)?;
        Ok(NoteRead {
            note,
            path: lane.absolute_path(filename)?,
            read_ref,
            recovery_files: None,
        })
    }
    /// Recover the original root from a process-issued reference; never select a union winner.
    pub fn resolve_read(&self, read_ref: &NoteReadRef) -> Result<(Lane, NoteRead)> {
        let target = self.tokens.resolve(read_ref)?;
        let lane = Lane::reopen(&target.lane_path, target.scope)?;
        if lane.dir.identity()? != target.identity {
            return Err(super::conflict("changed_root"));
        }
        let current = self.read_path(&lane, &target.filename)?;
        if current.note.id != target.id
            || current.note.revision != target.revision
            || current.read_ref.content_hash != target.hash
        {
            return Err(super::conflict("stale_content"));
        }
        Ok((lane, current))
    }
    pub fn rebuild_index(&self, lane: &Lane) -> Result<PathBuf> {
        let catalog = self.catalog(lane)?;
        let bytes = index::generated(lane, &catalog);
        if bytes.len() > 4 * 1024 * 1024 {
            return Err(NoteError::Limit);
        }
        let existing = match lane.dir.read("MEMORY.md", 4 * 1024 * 1024) {
            Ok(old) if old == bytes => return lane.absolute_path("MEMORY.md"),
            Ok(old) => Some(content_hash(&old)),
            Err(NoteError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e),
        };
        let operation = format!("index-{}", uuid::Uuid::new_v4());
        let files = atomic_replace::publish(
            &lane.dir,
            "MEMORY.md",
            &bytes,
            existing.as_deref(),
            &self.spool,
            &operation,
        )?;
        self.spool.complete(&files.operation_id)?;
        lane.absolute_path("MEMORY.md")
    }
    pub fn complete_operation(&self, operation_id: &str) -> Result<()> {
        self.spool.complete(operation_id)
    }
    pub fn recovery_spool(&self) -> &RecoverySpool {
        &self.spool
    }
}
