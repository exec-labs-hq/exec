use super::*;

const NOW: u64 = 1_000;

fn owner(user: &str) -> Owner {
    Owner {
        user_id: user.into(),
        epoch: 1,
    }
}

#[test]
fn nobody_looks_without_a_grant_and_a_grant_names_one_conversation() {
    let mut grants = Grants::default();
    assert_eq!(grants.require("c1", NOW).unwrap_err(), Refusal::NotGranted);
    grants.begin("c1", owner("u"), NOW).unwrap();
    assert_eq!(grants.require("c1", NOW).unwrap(), owner("u"));
    assert_eq!(
        grants.require("c2", NOW).unwrap_err(),
        Refusal::NotGranted,
        "another conversation does not inherit it"
    );
}

#[test]
fn ending_a_request_takes_its_grant_back_and_leaves_the_others() {
    let mut grants = Grants::default();
    grants.begin("c1", owner("u"), NOW).unwrap();
    grants.begin("c2", owner("u"), NOW).unwrap();
    grants.end("c1");
    grants.end("never-granted");
    assert_eq!(grants.require("c1", NOW).unwrap_err(), Refusal::NotGranted);
    assert!(grants.require("c2", NOW).is_ok());
}

#[test]
fn a_forgotten_grant_expires_and_use_keeps_one_alive() {
    let mut grants = Grants::default();
    grants.begin("used", owner("u"), NOW).unwrap();
    grants.begin("idle", owner("u"), NOW).unwrap();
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
fn only_so_many_conversations_may_look_at_once_but_one_may_begin_again() {
    let mut grants = Grants::default();
    for n in 0..MAX_GRANTS {
        grants.begin(&format!("c{n}"), owner("u"), NOW).unwrap();
    }
    assert_eq!(
        grants.begin("extra", owner("u"), NOW).unwrap_err(),
        Refusal::TooMany
    );
    grants.begin("c0", owner("v"), NOW).unwrap();
    assert_eq!(grants.require("c0", NOW).unwrap(), owner("v"));
    grants.end("c1");
    grants.begin("extra", owner("u"), NOW).unwrap();
}

#[test]
fn every_refusal_is_written_for_the_agent() {
    assert!(Refusal::NotGranted.message().contains("voice"));
    assert!(Refusal::TooMany.message().contains("at once"));
}
