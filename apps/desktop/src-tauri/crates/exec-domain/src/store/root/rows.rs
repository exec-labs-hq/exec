use super::super::*;

pub fn repository_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Repository> {
    Ok(Repository {
        id: row.get(0)?,
        name: row.get(1)?,
        path: row.get(2)?,
        base_branch: row.get(3)?,
        origin: row.get(4)?,
        remote_url: row.get(5)?,
        color: row.get(6)?,
        avatar_url: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

pub fn thread_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Thread> {
    Ok(Thread {
        loop_info: None,
        id: row.get(0)?,
        repository_id: row.get(1)?,
        kind: thread_kind_from_sql(row.get::<_, String>(12)?)?,
        title: row.get(2)?,
        branch: row.get(3)?,
        worktree_path: row.get(4)?,
        last_active: row.get(5)?,
        pinned: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        state: row.get(9)?,
        archive_commit: row.get(10)?,
        archived_at: row.get(11)?,
    })
}

pub fn thread_kind_from_sql(value: String) -> rusqlite::Result<ThreadKind> {
    match value.as_str() {
        "repository" => Ok(ThreadKind::Repository),
        "task" => Ok(ThreadKind::Task),
        _ => Err(rusqlite::Error::FromSqlConversionFailure(
            12,
            rusqlite::types::Type::Text,
            format!("unknown thread kind: {value}").into(),
        )),
    }
}
