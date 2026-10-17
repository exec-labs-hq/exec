//! Shell-owned DTO goldens: Clerk session receipt, FAPI response, and the
//! organization bootstrap payload. Child of `fapi` so private fields are
//! reachable. The daemon crate's test owns every other key.

#[path = "../../crates/exec-daemon/src/dto_goldens_test/regen.rs"]
mod regen;

use std::path::PathBuf;

use exec_domain::cloud_api::organizations::{BootstrapView, OrganizationView};
use serde_json::{json, Value};

use super::ClerkFapiResponse;
use crate::auth::models::ClerkSessionReceipt;

fn goldens_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../e2e/contracts/dto-goldens.json")
}

fn organization() -> OrganizationView {
    OrganizationView {
        id: "org_acme123".into(),
        name: "Acme Engineering".into(),
        slug: "acme-engineering".into(),
        image_url: String::new(),
        verification_status: "domain_verified".into(),
        archived: false,
        current_role: "org:admin".into(),
        capabilities: [
            "organization.read",
            "organization.update",
            "organization.archive",
            "members.read",
            "members.invite",
            "members.manage",
            "invitations.read",
            "invitations.manage",
            "domains.manage",
            "usage.read_self",
            "usage.read_all",
        ]
        .map(String::from)
        .to_vec(),
    }
}

fn canonical_shell_goldens() -> Value {
    let bootstrap = BootstrapView {
        state: "ready".into(),
        active_organization: Some(organization()),
        memberships: vec![organization()],
        pending_invitations: vec![],
        suggested_name: None,
    };
    let fapi = ClerkFapiResponse {
        status: 200,
        headers: vec![("content-type".into(), "application/json".into())],
        body: "{}".into(),
    };
    let receipt = ClerkSessionReceipt {
        auth_epoch: 1,
        became_signed_in: true,
    };
    json!({
        "ClerkFapiResponse": serde_json::to_value(fapi).unwrap(),
        "ClerkSessionReceipt": serde_json::to_value(receipt).unwrap(),
        "OrganizationBootstrapPayload": serde_json::to_value(bootstrap).unwrap(),
    })
}

#[test]
fn dto_goldens_match_shell_serde_representations() {
    let path = goldens_path();
    let owned = canonical_shell_goldens();
    assert_eq!(
        regen::keys(&owned),
        regen::SHELL_KEYS.map(String::from).into_iter().collect(),
        "shell canonical serializers must back every declared companion key"
    );
    let raw = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("read dto-goldens.json at {}: {error}", path.display()));
    let mut committed: Value = serde_json::from_str(&raw).expect("valid JSON");
    if regen::regen_from_env() {
        regen::write_entries(&path, &mut committed, &owned);
        return;
    }
    regen::assert_entries_match(&committed, &owned);
}
