use super::*;

const NOW: u64 = 1_000;

fn owner(user: &str) -> Owner {
    Owner {
        user_id: user.into(),
        epoch: 1,
    }
}

fn owner_epoch(user: &str, epoch: u64) -> Owner {
    Owner {
        user_id: user.into(),
        epoch,
    }
}

#[test]
fn nobody_looks_without_a_grant_and_a_grant_names_one_conversation() {
    let mut grants = Grants::default();
    assert_eq!(grants.require("c1", NOW).unwrap_err(), Refusal::NotGranted);
    grants.begin("c1", "l1", owner("u"), NOW).unwrap();
    assert_eq!(grants.require("c1", NOW).unwrap(), owner("u"));
    assert_eq!(
        grants.require("c2", NOW).unwrap_err(),
        Refusal::NotGranted,
        "another conversation does not inherit it"
    );
}

#[test]
fn overlapping_leases_keep_the_grant_until_every_lease_ends() {
    let mut grants = Grants::default();
    grants.begin("c1", "l1", owner("u"), NOW).unwrap();
    grants.begin("c1", "l2", owner("u"), NOW).unwrap();
    grants.begin("c2", "l3", owner("u"), NOW).unwrap();

    grants.end("c1", "l2", NOW);
    assert!(
        grants.require("c1", NOW).is_ok(),
        "ending a busy-repeat lease must not revoke the active lease"
    );

    grants.end("c1", "l1", NOW);
    assert_eq!(grants.require("c1", NOW).unwrap_err(), Refusal::NotGranted);
    assert!(grants.require("c2", NOW).is_ok());
}

#[test]
fn ending_before_begin_leaves_a_bounded_tombstone_that_refuses_the_late_begin() {
    let mut grants = Grants::default();
    grants.end("c1", "fast-abort", NOW);
    assert_eq!(
        grants
            .begin("c1", "fast-abort", owner("u"), NOW + 10)
            .unwrap_err(),
        Refusal::NotGranted
    );
    assert_eq!(
        grants.require("c1", NOW + 10).unwrap_err(),
        Refusal::NotGranted
    );

    for n in 0..(MAX_TOMBSTONES + 16) {
        grants.end("c1", &format!("t{n}"), NOW + 20);
    }
    assert!(grants.tombstone_count() <= MAX_TOMBSTONES);

    let expired = NOW + 20 + TOMBSTONE_TTL_MS + 1;
    grants.begin("c1", "t0", owner("u"), expired).unwrap();
    assert!(grants.require("c1", expired).is_ok());
}

#[test]
fn clearing_all_revokes_active_grants_and_fences_in_flight_begins() {
    let mut grants = Grants::default();
    let before = grants.generation();
    grants.begin("c1", "l1", owner("u"), NOW).unwrap();
    grants.clear_all();
    assert_eq!(grants.require("c1", NOW).unwrap_err(), Refusal::NotGranted);
    assert_eq!(
        grants
            .begin_at_generation("c2", "l2", owner("u"), NOW, before)
            .unwrap_err(),
        Refusal::NotGranted
    );
}

#[test]
fn a_forgotten_grant_expires_and_use_keeps_one_alive() {
    let mut grants = Grants::default();
    grants.begin("used", "l1", owner("u"), NOW).unwrap();
    grants.begin("idle", "l2", owner("u"), NOW).unwrap();
    let almost = NOW + GRANT_TTL_MS - 1;
    assert!(grants.require("used", almost).is_ok());
    let later = almost + GRANT_TTL_MS - 1;
    assert!(
        grants.require("used", later).is_ok(),
        "use restarted its clock"
    );
    assert_eq!(
        grants.require("idle", later).unwrap_err(),
        Refusal::NotGranted
    );
}

#[test]
fn max_grants_evicts_stale_account_entries_before_refusing_the_current_account() {
    let mut grants = Grants::default();
    for n in 0..MAX_GRANTS {
        grants
            .begin(&format!("old-{n}"), "l1", owner_epoch("u1", 1), NOW)
            .unwrap();
    }
    grants
        .begin("next-account", "l2", owner_epoch("u2", 2), NOW + 1)
        .unwrap();
    assert_eq!(
        grants.require("next-account", NOW + 1).unwrap(),
        owner_epoch("u2", 2)
    );

    for n in 1..MAX_GRANTS {
        grants
            .begin(&format!("cur-{n}"), "l2", owner_epoch("u2", 2), NOW + 1)
            .unwrap();
    }
    assert_eq!(
        grants
            .begin("overflow", "l3", owner_epoch("u2", 2), NOW + 1)
            .unwrap_err(),
        Refusal::TooMany
    );
}

#[test]
fn every_refusal_is_written_for_the_agent() {
    assert!(Refusal::NotGranted.message().contains("voice"));
    assert!(Refusal::TooMany.message().contains("at once"));
}
