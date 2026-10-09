use super::{
    atomic_replace,
    model::{actor_text, now},
    Lane, Note, NoteError, NoteRead, NoteScope, NoteStore, Result,
};
use exec_memory_protocol::{Actor, MemoryDraft, MemoryStatus, NoteReadRef, Via};
impl NoteStore {
    pub fn create(
        &self,
        lane: &Lane,
        draft: &MemoryDraft,
        actor: &Actor,
        via: Via,
        id: Option<&str>,
    ) -> Result<NoteRead> {
        let time = now();
        let mut note = Note {
            id: id
                .map(str::to_string)
                .unwrap_or_else(|| format!("mem_{}", uuid::Uuid::new_v4())),
            scope: lane.scope(),
            title: draft.title.clone(),
            status: MemoryStatus::Active,
            labels: draft.labels.clone(),
            applies_when: draft.applies_when.clone(),
            refs: draft.refs.clone(),
            revision: 1,
            created: time.clone(),
            updated: time,
            created_by: actor_text(actor),
            updated_by: actor_text(actor),
            archived_at: None,
            superseded_by: None,
            body: draft.body(),
            revisions: vec![],
            unknown_fields: vec![],
        };
        if NoteScope::from_kind(draft.scope_kind) != lane.scope() {
            return Err(NoteError::Invalid("wrong draft lane".into()));
        }
        note.add_revision(actor, via, "created");
        self.publish_note(lane, &note, None)
    }
    pub fn update(
        &self,
        lane: &Lane,
        read_ref: &NoteReadRef,
        draft: &MemoryDraft,
        actor: &Actor,
        via: Via,
    ) -> Result<NoteRead> {
        let (original, current) = self.resolve_read(read_ref)?;
        if original.path() != lane.path() || NoteScope::from_kind(draft.scope_kind) != lane.scope()
        {
            return Err(super::conflict("wrong_lane"));
        }
        let mut note = current.note;
        note.title = draft.title.clone();
        note.body = draft.body();
        note.labels = draft.labels.clone();
        note.applies_when = draft.applies_when.clone();
        note.refs = draft.refs.clone();
        note.revision = note.revision.checked_add(1).ok_or(NoteError::Limit)?;
        note.add_revision(actor, via, "edited");
        self.publish_note(lane, &note, Some(read_ref))
    }
    pub fn set_status(
        &self,
        lane: &Lane,
        read_ref: &NoteReadRef,
        status: MemoryStatus,
        superseded_by: Option<&str>,
        actor: &Actor,
        via: Via,
    ) -> Result<NoteRead> {
        let (original, current) = self.resolve_read(read_ref)?;
        if original.path() != lane.path() {
            return Err(super::conflict("wrong_lane"));
        }
        if current.note.status == status {
            return Ok(current);
        }
        let mut note = current.note;
        note.status = status;
        note.superseded_by = superseded_by.map(str::to_string);
        note.archived_at = if status == MemoryStatus::Archived {
            Some(now())
        } else {
            None
        };
        note.revision = note.revision.checked_add(1).ok_or(NoteError::Limit)?;
        note.add_revision(
            actor,
            via,
            match status {
                MemoryStatus::Active => "restored",
                MemoryStatus::Archived => "archived",
                MemoryStatus::Superseded => "superseded",
            },
        );
        self.publish_note(lane, &note, Some(read_ref))
    }
    /// The SQL coordinator must persist a move intent before removal, then finalize its receipt.
    pub fn remove_with_operation(
        &self,
        lane: &Lane,
        read_ref: &NoteReadRef,
        operation_id: &str,
    ) -> Result<super::RecoveryFiles> {
        let _guard = self.writes.lock().map_err(|_| NoteError::Limit)?;
        let (original, current) = self.resolve_read(read_ref)?;
        if original.path() != lane.path() {
            return Err(super::conflict("wrong_lane"));
        }
        let target = self.tokens.resolve(read_ref)?;
        let files = atomic_replace::remove(
            &lane.dir,
            &target.filename,
            &current.read_ref.content_hash,
            &self.spool,
            operation_id,
        )?;
        self.rebuild_index(lane)?;
        Ok(files)
    }
    pub fn publish_note(
        &self,
        lane: &Lane,
        note: &Note,
        expected: Option<&NoteReadRef>,
    ) -> Result<NoteRead> {
        self.publish_with_operation(lane, note, expected, &uuid::Uuid::new_v4().to_string())
    }
    /// SQLite owner persists its intent before calling this, and commits its receipt before cleanup.
    pub fn publish_with_operation(
        &self,
        lane: &Lane,
        note: &Note,
        expected: Option<&NoteReadRef>,
        operation_id: &str,
    ) -> Result<NoteRead> {
        let _guard = self.writes.lock().map_err(|_| NoteError::Limit)?;
        if note.scope != lane.scope() {
            return Err(NoteError::Invalid("wrong lane".into()));
        }
        let filename = if let Some(read_ref) = expected {
            let target = self.tokens.resolve(read_ref)?;
            let (original, current) = self.resolve_read(read_ref)?;
            if original.path() != lane.path()
                || current.note.id != note.id
                || note.revision
                    != current
                        .note
                        .revision
                        .checked_add(1)
                        .ok_or(NoteError::Limit)?
            {
                return Err(super::conflict("wrong_target_or_revision"));
            }
            target.filename
        } else {
            let catalog = self.catalog(lane)?;
            if !catalog.complete {
                return Err(NoteError::IncompleteCatalog);
            }
            if catalog.entries.iter().any(|e| e.note.id == note.id) {
                return Err(super::conflict("duplicate_id"));
            }
            note.filename()
        };
        let bytes = super::render(note)?;
        let files = atomic_replace::publish(
            &lane.dir,
            &filename,
            &bytes,
            expected.map(|r| r.content_hash.as_str()),
            &self.spool,
            operation_id,
        )?;
        let mut result = self.read_path(lane, &filename)?;
        result.recovery_files = Some(files);
        self.rebuild_index(lane)?;
        Ok(result)
    }
}
