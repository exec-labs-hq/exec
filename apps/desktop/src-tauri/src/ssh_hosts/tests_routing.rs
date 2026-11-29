//! Ed25519 runner PoP verification, canonical qualification, and cross-host conflict tests.

use base64::engine::general_purpose::STANDARD_NO_PAD;
use base64::Engine as _;
use exec_protocol::EXEC_PROTOCOL_VERSION;
use ring::rand::SystemRandom;
use ring::signature::{Ed25519KeyPair, KeyPair};
use serde_json::json;

use super::qualify::{
    parse_remote_id, parse_remote_path, qualify_id, qualify_outbound_value, qualify_path,
    resolve_and_strip_inbound, TargetHost,
};
use super::transport::{verify_ssh_ready_banner, SshReadyBanner};

#[test]
fn ed25519_runner_pop_verifies_signature_and_refuses_wrong_key_or_version() {
    let rng = SystemRandom::new();
    let pkcs8_a = Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
    let pair_a = Ed25519KeyPair::from_pkcs8(pkcs8_a.as_ref()).unwrap();
    let pkcs8_b = Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
    let pair_b = Ed25519KeyPair::from_pkcs8(pkcs8_b.as_ref()).unwrap();

    let pub_a = STANDARD_NO_PAD.encode(pair_a.public_key().as_ref());
    let pub_b = STANDARD_NO_PAD.encode(pair_b.public_key().as_ref());
    let nonce = "00112233445566778899aabbccddeeff";
    let msg = format!("exec-ssh-hello-v1:runinst_alpha:{nonce}");
    let sig_a = STANDARD_NO_PAD.encode(pair_a.sign(msg.as_bytes()).as_ref());

    let valid_banner = SshReadyBanner {
        frame_type: "exec_ssh_ready".into(),
        protocol_version: EXEC_PROTOCOL_VERSION,
        runner_instance_id: "runinst_alpha".into(),
        public_key: pub_a.clone(),
        version: Some("0.1.0".into()),
        exec_version: Some("0.1.0".into()),
        signature: Some(sig_a),
        channel_token: "a".repeat(64),
    };
    verify_ssh_ready_banner(&valid_banner, nonce, Some("runinst_alpha"), Some(&pub_a)).unwrap();

    assert_eq!(
        verify_ssh_ready_banner(&valid_banner, nonce, Some("runinst_alpha"), Some(&pub_b))
            .unwrap_err()
            .code,
        "runner_identity_mismatch"
    );
    assert_eq!(
        verify_ssh_ready_banner(&valid_banner, "deadbeef", None, None)
            .unwrap_err()
            .code,
        "runner_identity_unverified"
    );
    let mut invalid_proof = valid_banner.clone();
    invalid_proof.signature = Some(STANDARD_NO_PAD.encode([0u8; 64]));
    assert_eq!(
        verify_ssh_ready_banner(&invalid_proof, nonce, Some("runinst_other"), Some(&pub_b))
            .unwrap_err()
            .code,
        "runner_identity_unverified"
    );
    let mut wrong_ver = valid_banner;
    wrong_ver.protocol_version = EXEC_PROTOCOL_VERSION + 99;
    assert_eq!(
        verify_ssh_ready_banner(&wrong_ver, nonce, None, None)
            .unwrap_err()
            .code,
        "incompatible_version"
    );
}

#[test]
fn canonical_qualification_avoids_colons_and_rejects_cross_host_conflicts() {
    let (h_a, h_b) = ("ssh_0123456789abcdef", "ssh_fedcba9876543210");
    let q_id = qualify_id(h_a, "loop-1");
    assert_eq!(q_id, "ssh_0123456789abcdef__loop-1");
    assert!(
        !q_id.contains(':'),
        "qualified IDs must contain zero colons for Console routes"
    );
    assert_eq!(parse_remote_id(&q_id), Some((h_a, "loop-1")));
    assert_eq!(
        parse_remote_id("ssh_0123456789abcdef~loop-1"),
        Some((h_a, "loop-1"))
    );
    assert_eq!(
        parse_remote_id("ssh_0123456789abcdef::loop-1"),
        Some((h_a, "loop-1"))
    );

    let q_path = qualify_path(h_a, "/home/ubuntu/app");
    assert_eq!(q_path, "/__exec_ssh__/ssh_0123456789abcdef/home/ubuntu/app");
    assert_eq!(
        parse_remote_path(&q_path),
        Some((h_a, "/home/ubuntu/app".into()))
    );

    let err_ab = resolve_and_strip_inbound(
        None,
        &json!({ "repository_id": format!("{h_b}__repo-1"), "plan_ref": format!("{h_a}__EXE-1-plan") }),
    )
    .unwrap_err();
    assert_eq!(err_ab.code, "cross_host_conflict");

    let err_local = resolve_and_strip_inbound(
        None,
        &json!({ "repository_id": "repo-1", "plan_ref": format!("{h_a}__EXE-1-plan") }),
    )
    .unwrap_err();
    assert_eq!(err_local.code, "cross_host_conflict");

    let (target, stripped) = resolve_and_strip_inbound(
        None,
        &json!({ "repository_id": format!("{h_a}__repo-1"), "plan_ref": format!("{h_a}__EXE-1-plan") }),
    )
    .unwrap();
    assert_eq!(target, TargetHost::Remote(h_a.into()));
    assert_eq!(stripped["repository_id"], "repo-1");
    assert_eq!(stripped["plan_ref"], "EXE-1-plan");

    let out = qualify_outbound_value(
        h_a,
        None,
        &json!({ "id": "repo-1", "path": "/home/ubuntu/app", "models": [{ "id": "gpt-5.2-codex" }] }),
    );
    assert_eq!(out["id"], format!("{h_a}__repo-1"));
    assert_eq!(out["path"], format!("/__exec_ssh__/{h_a}/home/ubuntu/app"));
    assert_eq!(out["models"][0]["id"], "gpt-5.2-codex");
}

#[test]
fn unicode_paths_and_ids_preserve_their_host_scope() {
    let local_path = "/Users/margaret/café/project";
    let payload = json!({ "path": local_path });
    let (target, unchanged) = resolve_and_strip_inbound(None, &payload).unwrap();
    assert_eq!(target, TargetHost::Local);
    assert_eq!(unchanged, payload);

    let host = "ssh_0123456789abcdef";
    let qualified = qualify_path(host, "/home/ubuntu/日本語");
    assert_eq!(
        parse_remote_path(&qualified),
        Some((host, "/home/ubuntu/日本語".into())),
    );
    assert_eq!(
        parse_remote_id(&qualify_id(host, "discussion-café")),
        Some((host, "discussion-café")),
    );
}

#[test]
fn loop_plan_folder_references_match_the_remote_project_plan_board() {
    let host = "ssh_0123456789abcdef";
    let folder = "EXE-1-ship";
    let loop_view = qualify_outbound_value(
        host,
        None,
        &json!({ "loopId": "loop-1", "repositoryId": "repo-1", "planRef": folder, "plan_ref": folder }),
    );
    let board = qualify_outbound_value(
        host,
        None,
        &json!({ "items": [{ "folder": folder, "workspaceThreadId": "thread-1" }] }),
    );

    assert_eq!(loop_view["planRef"], board["items"][0]["folder"]);
    assert_eq!(loop_view["plan_ref"], board["items"][0]["folder"]);
    assert_eq!(
        board["items"][0]["workspaceThreadId"],
        "ssh_0123456789abcdef__thread-1"
    );

    let (target, payload) = resolve_and_strip_inbound(
        None,
        &json!({ "repository_id": loop_view["repositoryId"], "plan_ref": loop_view["planRef"] }),
    )
    .unwrap();
    assert_eq!(target, TargetHost::Remote(host.into()));
    assert_eq!(payload["repository_id"], "repo-1");
    assert_eq!(payload["plan_ref"], folder);

    let err = resolve_and_strip_inbound(
        None,
        &json!({
            "repository_id": loop_view["repositoryId"],
            "plan_ref": "ssh_fedcba9876543210__EXE-1-ship",
        }),
    )
    .unwrap_err();
    assert_eq!(err.code, "cross_host_conflict");
}
