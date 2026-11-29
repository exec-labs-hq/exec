//! Recognize the two SSH test schemas that used these migration numbers first.

use rusqlite::{Error, Transaction};

use super::super::migration_sql::v81;
use super::Migration;

pub(super) fn sql_for(
    transaction: &Transaction<'_>,
    migration: &Migration,
) -> Result<&'static str, Error> {
    if !matches!(migration.version, 82 | 83) {
        return Ok(migration.sql);
    }
    let (has_organizations, has_loop_sandboxes, has_worker_sandboxes): (bool, bool, bool) =
        transaction.query_row(
            "SELECT
               EXISTS(SELECT 1 FROM pragma_table_info('loops') WHERE name='organization_id'),
               (SELECT count(*) FROM pragma_table_info('loops')
                  WHERE name IN ('isolation_mode','sandbox_profile'))=2
               AND (SELECT count(*) FROM pragma_table_info('runs')
                  WHERE name IN ('isolation_mode','sandbox_profile','sandbox_image_digest',
                                 'sandbox_container_id','sandbox_export_state','sandbox_patch_path'))=6
               AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='loop_mcp_grants'),
               EXISTS(SELECT 1 FROM pragma_table_info('orchestration_worker_attempts')
                      WHERE name='sandbox_workspace_path')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
    if !has_organizations {
        return Ok(migration.sql);
    }
    if !has_loop_sandboxes || has_worker_sandboxes != (migration.version == 83) {
        return Err(Error::InvalidQuery);
    }

    // The sandbox SQL already ran under the previous numbering. Apply the
    // missing organization removal in the same transaction as the next version.
    Ok(v81::SQL)
}
