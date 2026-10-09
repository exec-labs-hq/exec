//! A bounded, disposable authorized corpus with SQLite's built-in BM25.
//! Sync and every query share a write transaction, including across scope switches.
use super::{
    lexical::Document,
    plan::{QueryAttempt, QueryMode},
};
use crate::db::note_runtime::internal;
use exec_memory_protocol::MemoryProtocolError;
use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use std::collections::{HashMap, HashSet};

const SCHEMA: &str = include_str!("../../migrations/0002_note_search.sql");

pub(super) struct Snapshot<'a> {
    tx: Transaction<'a>,
    documents: HashMap<i64, usize>,
}

impl<'a> Snapshot<'a> {
    pub fn synchronize(
        conn: &'a Connection,
        docs: &[Document],
    ) -> Result<Self, MemoryProtocolError> {
        let tx =
            Transaction::new_unchecked(conn, TransactionBehavior::Immediate).map_err(internal)?;
        // A dropped derived table is rebuilt independently of the migration ledger.
        tx.execute_batch(SCHEMA).map_err(internal)?;
        let mut stored = {
            let mut stmt = tx
                .prepare("SELECT rowid,path,fingerprint FROM memory_note_search")
                .map_err(internal)?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(1)?,
                        (r.get::<_, i64>(0)?, r.get::<_, String>(2)?),
                    ))
                })
                .map_err(internal)?;
            rows.collect::<Result<HashMap<_, _>, _>>()
                .map_err(internal)?
        };
        let mut documents = HashMap::new();
        let selected = docs
            .iter()
            .filter_map(|doc| doc.memory.path.as_deref())
            .collect::<HashSet<_>>();
        for (path, (rowid, _)) in &stored {
            if !selected.contains(path.as_str()) {
                tx.execute("DELETE FROM memory_note_search WHERE rowid=?1", [rowid])
                    .map_err(internal)?;
            }
        }
        for (index, doc) in docs.iter().enumerate() {
            let path = doc.memory.path.as_deref().ok_or_else(|| {
                MemoryProtocolError::Internal("Missing search document path".into())
            })?;
            let fingerprint = doc.fingerprint();
            let rowid = if let Some((rowid, old)) = stored.remove(path) {
                if old != fingerprint {
                    let fields = doc.fields();
                    tx.execute(
                        "UPDATE memory_note_search SET fingerprint=?1,memory_id=?2,
                        title=?3,labels=?4,applies_when=?5,refs=?6,body=?7 WHERE rowid=?8",
                        params![
                            fingerprint,
                            doc.memory.id,
                            fields[0],
                            fields[1],
                            fields[2],
                            fields[3],
                            fields[4],
                            rowid
                        ],
                    )
                    .map_err(internal)?;
                }
                rowid
            } else {
                let fields = doc.fields();
                tx.execute(
                    "INSERT INTO memory_note_search(path,fingerprint,memory_id,
                    title,labels,applies_when,refs,body) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
                    params![
                        path,
                        fingerprint,
                        doc.memory.id,
                        fields[0],
                        fields[1],
                        fields[2],
                        fields[3],
                        fields[4]
                    ],
                )
                .map_err(internal)?;
                tx.last_insert_rowid()
            };
            documents.insert(rowid, index);
        }
        Ok(Self { tx, documents })
    }

    pub fn document_count(&self) -> usize {
        self.documents.len()
    }

    pub fn frequency(&self, term: &str) -> Result<usize, MemoryProtocolError> {
        self.tx
            .query_row(
                "SELECT COUNT(*) FROM memory_note_search WHERE memory_note_search MATCH ?1",
                [literal(term)],
                |row| row.get(0),
            )
            .map_err(internal)
    }

    pub fn search(
        &self,
        attempt: &QueryAttempt,
        limit: usize,
    ) -> Result<Vec<(usize, f64)>, MemoryProtocolError> {
        if attempt.terms.is_empty() {
            return Ok(Vec::new());
        }
        // User input never becomes FTS syntax, even for operators or identifier punctuation.
        let separator = match attempt.mode {
            QueryMode::And => " AND ",
            QueryMode::Or => " OR ",
        };
        let query = attempt
            .terms
            .iter()
            .map(|term| literal(term))
            .collect::<Vec<_>>()
            .join(separator);
        let mut stmt = self
            .tx
            .prepare(
                "SELECT rowid,bm25(memory_note_search,0,0,0,3,3,2,1,1)
            FROM memory_note_search WHERE memory_note_search MATCH ?1
            ORDER BY bm25(memory_note_search,0,0,0,3,3,2,1,1),memory_id,path LIMIT ?2",
            )
            .map_err(internal)?;
        let rows = stmt
            .query_map(params![query, limit as i64], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, f64>(1)?))
            })
            .map_err(internal)?;
        rows.map(|row| {
            let (rowid, score) = row.map_err(internal)?;
            let index = self.documents.get(&rowid).ok_or_else(|| {
                MemoryProtocolError::Internal(
                    "Search index is outside the authorized snapshot".into(),
                )
            })?;
            // SQLite scores are negative: lower is better. Existing scoring uses positive relevance.
            Ok((*index, -score))
        })
        .collect()
    }

    pub fn commit(self) -> Result<(), MemoryProtocolError> {
        self.tx.commit().map_err(internal)
    }
}

fn literal(term: &str) -> String {
    format!("\"{}\"", term.replace('"', "\"\""))
}
