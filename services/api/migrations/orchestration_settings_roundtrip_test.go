package migrations_test

import (
	"database/sql"
	"testing"
)

func tableColumnExists(t *testing.T, db *sql.DB, tableName, name string) bool {
	t.Helper()
	var exists bool
	if err := db.QueryRow(`SELECT EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_name = $1 AND column_name = $2)`, tableName, name).Scan(&exists); err != nil {
		t.Fatal(err)
	}
	return exists
}

func orchestrationSettingsColumn(t *testing.T, db *sql.DB, name string) bool {
	return tableColumnExists(t, db, "orchestration_settings", name)
}

// Worker concurrency is a product constant. The pinned columns must disappear
// on the way up, keep every real preference, add rsi_swarm_enabled / can_delegate /
// client_request_id, and restore cleanly on the way down.
func TestOrchestrationConcurrencyColumnsAreRetiredAndRestored(t *testing.T) {
	db := migrationDB(t)
	migrateUpTo(t, db, 28)
	t.Cleanup(func() {
		migrate(t, db, "up")
		exec(t, db, `DELETE FROM organizations WHERE id='org_orchsettings'`)
		exec(t, db, `DELETE FROM users WHERE id='user_orchsettings'`)
	})
	exec(t, db, `INSERT INTO users(id,email,email_verified,display_name,given_name)
		VALUES('user_orchsettings','orch-settings@acme.test',true,'Orch','Settings')`)
	exec(t, db, `INSERT INTO organizations(id,name,slug,created_by_user_id)
		VALUES('org_orchsettings','Orch Settings','orch-settings','user_orchsettings')`)
	exec(t, db, `INSERT INTO orchestration_settings(
		organization_id, max_active_workers, max_active_mutation_workers,
		open_tabs_in_background, delegation_enabled)
		VALUES('org_orchsettings', 4, 1, false, true)`)

	migrateUpTo(t, db, 29)
	for _, column := range []string{"max_active_workers", "max_active_mutation_workers"} {
		if orchestrationSettingsColumn(t, db, column) {
			t.Fatalf("%s must be dropped", column)
		}
	}
	if !orchestrationSettingsColumn(t, db, "rsi_swarm_enabled") {
		t.Fatal("rsi_swarm_enabled must be added on 29")
	}
	for _, column := range []string{"can_delegate", "client_request_id"} {
		if !tableColumnExists(t, db, "orchestration_roles", column) {
			t.Fatalf("orchestration_roles.%s must be added on 29", column)
		}
	}
	var tabs, delegation, rsiSwarm bool
	if err := db.QueryRow(`SELECT open_tabs_in_background, delegation_enabled, rsi_swarm_enabled
		FROM orchestration_settings WHERE organization_id='org_orchsettings'`).Scan(&tabs, &delegation, &rsiSwarm); err != nil {
		t.Fatal(err)
	}
	if tabs || !delegation || rsiSwarm {
		t.Fatalf("preferences were not preserved: tabs=%v delegation=%v rsiSwarm=%v", tabs, delegation, rsiSwarm)
	}
	exec(t, db, `UPDATE orchestration_settings SET delegation_enabled=false, rsi_swarm_enabled=true
		WHERE organization_id='org_orchsettings'`)

	migrateDownTo(t, db, 28)
	for _, column := range []string{"max_active_workers", "max_active_mutation_workers"} {
		if !orchestrationSettingsColumn(t, db, column) {
			t.Fatalf("%s must be restored on rollback", column)
		}
	}
	if orchestrationSettingsColumn(t, db, "rsi_swarm_enabled") {
		t.Fatal("rsi_swarm_enabled must be dropped on rollback")
	}
	for _, column := range []string{"can_delegate", "client_request_id"} {
		if tableColumnExists(t, db, "orchestration_roles", column) {
			t.Fatalf("orchestration_roles.%s must be dropped on rollback", column)
		}
	}
	var workers, writers int
	if err := db.QueryRow(`SELECT max_active_workers, max_active_mutation_workers
		FROM orchestration_settings WHERE organization_id='org_orchsettings'`).Scan(&workers, &writers); err != nil {
		t.Fatal(err)
	}
	if workers != 4 || writers != 1 {
		t.Fatalf("restored columns must carry the product defaults, got %d and %d", workers, writers)
	}
}
