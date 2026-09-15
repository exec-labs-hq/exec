/// Translate a foreign-key violation into a message that names the actual cause.
///
/// RCA 2026-07-31: the desktop log filled with bare
/// `workspace database error: FOREIGN KEY constraint failed` lines, which say
/// which *rule* broke but not which parent row was missing. That cost real time
/// to diagnose. SQLite does not name the constraint, so the caller supplies the
/// parent it knows it depends on.
pub fn parented_db_error(error: rusqlite::Error, parent: &str, parent_id: &str) -> String {
    if is_foreign_key_violation(&error) {
        return format!("unknown {parent} '{parent_id}'");
    }
    db_error(error)
}

pub fn is_foreign_key_violation(error: &rusqlite::Error) -> bool {
    matches!(
        error,
        rusqlite::Error::SqliteFailure(failure, _)
            if failure.code == rusqlite::ErrorCode::ConstraintViolation
                && failure.extended_code == 787 // SQLITE_CONSTRAINT_FOREIGNKEY
    )
}

pub fn db_error(error: rusqlite::Error) -> String {
    format!("workspace database error: {error}")
}

/// Report whether two worktree paths refer to the same checkout.
///
/// Paths are compared verbatim first, then canonically so a symlinked prefix
/// (such as the macOS `/tmp -> /private/tmp` alias) still matches regardless of
/// which side is stored non-canonically. Canonicalization performs blocking
/// filesystem IO and must be called off the connection lock; a missing checkout
/// simply yields no canonical match rather than an error.
pub fn worktree_paths_match(left: &str, right: &str) -> bool {
    if left == right {
        return true;
    }
    let canonical = |path: &str| {
        std::fs::canonicalize(path)
            .ok()
            .map(|resolved| resolved.to_string_lossy().into_owned())
    };
    match (canonical(left), canonical(right)) {
        (Some(left), Some(right)) => left == right,
        _ => false,
    }
}
