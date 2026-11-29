//! V82 additive Loop/Run sandbox isolation columns and custom Loop MCP grants.

use super::*;

fn seeded_v80() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    db.pragma_update(None, "foreign_keys", "ON").unwrap();
    run_through(&db, 80).unwrap();
    db.execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
           VALUES('repo','u','Exec','local','/tmp/exec','main',1,1);
         INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms)
           VALUES('loop-1','u','','repo','nightly','Nightly','Keep CI green',1,1);
         INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                          phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms,pursuit_id)
           VALUES('run-1','loop-1',1,'u','','repo',1,'manual','running','Keep CI green',60,1,1,1,'run-1');",
    )
    .unwrap();

    db
}

#[test]
fn v82_adds_loop_and_run_isolation_columns_without_altering_existing_rows() {
    let db = seeded_v80();
    assert_eq!(run_through(&db, 81).unwrap(), [81]);
    assert_eq!(run_through(&db, 82).unwrap(), [82]);

    let loop_iso: (String, Option<String>) = db
        .query_row(
            "SELECT isolation_mode, sandbox_profile FROM loops WHERE id='loop-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(loop_iso, ("project_worktree".into(), None));

    type RunSandboxRow = (
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    );
    let run_iso: RunSandboxRow = db
        .query_row(
            "SELECT isolation_mode, sandbox_profile, sandbox_image_digest, sandbox_container_id,
                    sandbox_export_state, sandbox_patch_path
             FROM runs WHERE id='run-1'",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(
        run_iso,
        ("project_worktree".into(), None, None, None, None, None)
    );

    assert!(db
        .execute(
            "UPDATE loops SET isolation_mode='bogus' WHERE id='loop-1'",
            []
        )
        .is_err());
    assert!(db
        .execute(
            "UPDATE runs SET isolation_mode='bogus' WHERE id='run-1'",
            []
        )
        .is_err());
    assert!(db
        .execute(
            "UPDATE runs SET sandbox_export_state='bogus' WHERE id='run-1'",
            []
        )
        .is_err());
    for state in ["pending", "exported", "failed", "not_applicable"] {
        db.execute(
            "UPDATE runs SET sandbox_export_state=?1 WHERE id='run-1'",
            [state],
        )
        .unwrap();
    }

    db.execute(
        "INSERT INTO loop_mcp_grants(
           id,user_id,loop_id,server_id,transport,endpoint_or_command,created_at_ms,updated_at_ms
         ) VALUES('g1','u','loop-1','linear','http','https://mcp.linear.app',1,1)",
        [],
    )
    .unwrap();
    assert!(db
        .execute(
            "INSERT INTO loop_mcp_grants(
               id,user_id,loop_id,server_id,transport,endpoint_or_command,created_at_ms,updated_at_ms
             ) VALUES('g2','u','loop-1','linear','stdio','npx',1,1)",
            []
        )
        .is_err());
    assert!(db
        .execute(
            "INSERT INTO loop_mcp_grants(
               id,user_id,loop_id,server_id,transport,endpoint_or_command,created_at_ms,updated_at_ms
             ) VALUES('g3','u','loop-1','other','sse','https://example.test',1,1)",
            []
        )
        .is_err());

    let fk_errors: i64 = db
        .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(fk_errors, 0);
}

#[test]
fn draft_ssh_migrations_converge_without_losing_sandbox_state() {
    use crate::store::migration_sql::{v82, v83};

    for previous_version in [81, 82] {
        let db = seeded_v80();
        // The pre-merge SSH test builds used these same SQL bodies one version earlier.
        db.execute_batch(v82::SQL).unwrap();
        db.execute_batch(
            "INSERT INTO schema_migrations(version,applied_at) VALUES(81,0);
             UPDATE loops SET isolation_mode='sandbox_per_run' WHERE id='loop-1';
             UPDATE runs SET isolation_mode='sandbox_per_run', sandbox_export_state='pending'
               WHERE id='run-1';
             INSERT INTO loop_mcp_grants(
               id,user_id,loop_id,server_id,transport,endpoint_or_command,created_at_ms,updated_at_ms
             ) VALUES('g1','u','loop-1','linear','http','https://example.test',1,1);
             INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,
                title,task,state,current_generation,created_at_ms,updated_at_ms)
               VALUES('worker','run-1','reviewer','Review',0,'read_only','Review','Inspect','active',1,1,1);
             INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,
                interface_mode,harness_id,state,may_have_mutated,started_at_ms)
               VALUES('worker',1,0,'managed','pi','running',0,1);",
        )
        .unwrap();
        if previous_version == 82 {
            db.execute_batch(v83::SQL).unwrap();
            db.execute_batch(
                "INSERT INTO schema_migrations(version,applied_at) VALUES(82,0);
                 UPDATE orchestration_worker_attempts SET sandbox_workspace_path='/tmp/retained'
                   WHERE worker_id='worker';",
            )
            .unwrap();
        }

        assert_eq!(
            run(&db).unwrap(),
            (previous_version + 1..=83).collect::<Vec<_>>()
        );
        assert!(run(&db).unwrap().is_empty());
        for table in [
            "mcp_clients",
            "runs",
            "loops",
            "notifications",
            "usage_events",
        ] {
            assert_eq!(
                db.query_row(
                    "SELECT count(*) FROM pragma_table_info(?1) WHERE name='organization_id'",
                    [table],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                0,
                "{table}"
            );
        }
        assert_eq!(
            db.query_row(
                "SELECT loops.isolation_mode,runs.sandbox_export_state,loop_mcp_grants.server_id
                 FROM runs JOIN loops ON loops.id=runs.loop_id
                 JOIN loop_mcp_grants ON loop_mcp_grants.loop_id=loops.id WHERE runs.id='run-1'",
                [],
                |row| Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?
                )),
            )
            .unwrap(),
            ("sandbox_per_run".into(), "pending".into(), "linear".into())
        );
        assert_eq!(
            db.query_row(
                "SELECT sandbox_workspace_path FROM orchestration_worker_attempts WHERE worker_id='worker'",
                [],
                |row| row.get::<_, Option<String>>(0),
            )
            .unwrap()
            .as_deref(),
            (previous_version == 82).then_some("/tmp/retained")
        );
    }
}
