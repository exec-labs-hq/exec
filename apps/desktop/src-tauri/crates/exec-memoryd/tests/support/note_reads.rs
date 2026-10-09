//! Isolated note-tool fixtures shared by retrieval and overview regressions.
#[path = "memory_v2.rs"]
pub(crate) mod memory_v2;
use exec_memory_protocol::*;
use exec_memoryd::{
    db::{queries_memory::insert_memory_text, DbHandle},
    health::HealthTracker,
    server::dispatch::dispatch_op,
};
use std::sync::Arc;
pub fn fixture() -> (
    tempfile::TempDir,
    Arc<DbHandle>,
    CheckoutContext,
    MemoryRecord,
    MemoryRecord,
) {
    let root = tempfile::tempdir().unwrap();
    let config = memory_v2::daemon_config(root.path());
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    let (context, project, personal) = db.with_writer(|conn| {
        memory_v2::configure(conn, root.path());
        let context = memory_v2::project(conn, "selected");
        let project = insert_memory_text(
            conn,
            MemoryScopeKind::Project,
            Some(&context.project_id),
            "Project setup",
            "Use the project command.\nstatus: active",
            &["setup"],
        )
        .unwrap();
        let personal = insert_memory_text(
            conn,
            MemoryScopeKind::UserGlobal,
            None,
            "Personal setup",
            "Use my preferred defaults.",
            &["personal"],
        )
        .unwrap();
        (context, project, personal)
    });
    (root, db, context, project, personal)
}
#[allow(dead_code)] // Overview tests share the fixture without calling retrieval.
pub async fn retrieve(
    db: &Arc<DbHandle>,
    request: RetrieveRequest,
    checkout: Option<CheckoutContext>,
) -> Result<RetrievePage, MemoryProtocolError> {
    match dispatch_op(
        db,
        &Arc::new(HealthTracker::new()),
        MemoryOp::Retrieve { request, checkout },
    )
    .await?
    {
        MemoryResult::Retrieve(page) => Ok(page),
        _ => panic!("wrong result"),
    }
}
