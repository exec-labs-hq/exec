//! Behavioral restriction proof over real Hub::serve Unix sockets.
use super::{canvas_authority as authority, canvas_support as support};
use crate::{Hub, Principal};
use authority::{canvas_scope, conversation_scope, hub, GUIDANCE, TOKEN};
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use support::Peer;

fn required(token: Option<&str>) -> Value {
    let mut hello = json!({"t":"hello","v":1,"required_principal":"canvas"});
    if let Some(token) = token {
        hello["token"] = json!(token);
    }
    hello
}
fn refused(peer: &mut Peer, hello: Value) {
    peer.send(hello);
    let reply = peer.receive();
    assert_eq!(reply["t"], "rejected");
    assert_eq!(reply["code"], "not_allowed");
    assert!(!reply.to_string().contains(TOKEN));
}

#[test]
fn required_canvas_has_no_listener_or_conversation_fallback() {
    for listener in [
        Principal::LocalUser,
        Principal::Conversation(conversation_scope()),
    ] {
        for token in [None, Some(TOKEN), Some("unknown")] {
            let (hub, _, catalog) = hub(true, false, usize::MAX);
            let mut peer = Peer::connect(hub, listener.clone());
            refused(&mut peer, required(token));
            peer.finish().unwrap();
            assert!(catalog.seen.lock().unwrap().is_empty());
        }
    }
}

#[test]
fn tokenless_canvas_listener_never_invents_a_scope_proof() {
    let (hub, _, _) = hub(false, true, usize::MAX);
    let mut peer = Peer::connect(hub, Principal::Canvas(canvas_scope()));
    refused(&mut peer, json!({"t":"hello","v":1}));
    peer.finish().unwrap();
}

#[test]
fn required_canvas_without_an_authority_is_refused() {
    let mut peer = Peer::connect(Hub::new(), Principal::LocalUser);
    refused(&mut peer, required(Some(TOKEN)));
    peer.finish().unwrap();
}

#[test]
fn required_canvas_wins_when_one_token_verifies_as_both_principals() {
    let (hub, authority, catalog) = hub(true, true, usize::MAX);
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    peer.send(required(Some(TOKEN)));
    assert_eq!(
        peer.receive(),
        json!({"t":"welcome","v":1,"principal":"canvas"})
    );
    assert_eq!(authority.verify_conversation.load(Ordering::SeqCst), 0);
    let listed = peer.request(1, "tools/list");
    let names: Vec<_> = listed["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["canvas_list"]);
    peer.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/call",
        "params":{"name":"canvas_list","arguments":{}}}));
    assert_eq!(peer.receive()["result"]["isError"], false);
    peer.finish().unwrap();
    assert_eq!(
        catalog.seen.lock().unwrap().as_slice(),
        [Principal::Canvas(canvas_scope())]
    );
    assert_eq!(authority.ended.load(Ordering::SeqCst), 1);
}

#[test]
fn canvas_guidance_is_exact_and_has_no_browser_provider_guidance() {
    let (hub, _, _) = hub(false, true, usize::MAX);
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    peer.send(required(Some(TOKEN)));
    peer.receive();
    let result = peer.request(1, "initialize");
    assert_eq!(
        result["result"]["instructions"],
        EXPECTED_CANVAS_INSTRUCTIONS
    );
    assert!(!result["result"]["instructions"]
        .as_str()
        .unwrap()
        .contains(GUIDANCE));
    peer.finish().unwrap();
}

#[test]
fn ordinary_conversation_remains_supported_while_local_requires_approval() {
    for token in [None, Some(TOKEN)] {
        // Conversation-only: a token valid as both principals chooses Canvas
        // (canvas_priority.rs). Original dual-valid bytes: before/priority-baseline.
        let (hub, authority, catalog) = hub(true, false, usize::MAX);
        let mut peer = Peer::connect(hub, Principal::LocalUser);
        let mut hello = json!({"t":"hello","v":1});
        if let Some(token) = token {
            hello["token"] = json!(token);
        }
        peer.send(hello);
        assert_eq!(peer.receive(), json!({"t":"welcome","v":1}));
        let guidance = peer.request(1, "initialize");
        if token.is_some() {
            assert_eq!(guidance["result"]["instructions"], GUIDANCE);
        } else {
            assert!(guidance["result"]["instructions"]
                .as_str()
                .unwrap()
                .contains("MCP connections"));
        }
        peer.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/call",
            "params":{"name":"browser_open","arguments":{}}}));
        assert_eq!(peer.receive()["result"]["isError"], token.is_none());
        peer.finish().unwrap();
        let expected = token
            .map(|_| Principal::Conversation(conversation_scope()))
            .into_iter()
            .collect::<Vec<_>>();
        assert_eq!(*catalog.seen.lock().unwrap(), expected);
        assert_eq!(authority.ended.load(Ordering::SeqCst), 0);
    }
}

#[test]
fn stale_canvas_scope_is_refused_during_identification() {
    let (hub, authority, _) = hub(false, true, 1);
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    refused(&mut peer, required(Some(TOKEN)));
    peer.finish().unwrap();
    assert_eq!(authority.valid_checks.load(Ordering::SeqCst), 1);
}

#[test]
fn revocation_between_identify_and_welcome_never_emits_proof() {
    let (hub, authority, _) = hub(false, true, 2);
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    refused(&mut peer, required(Some(TOKEN)));
    peer.finish().unwrap();
    assert_eq!(authority.valid_checks.load(Ordering::SeqCst), 2);
    assert_eq!(authority.ended.load(Ordering::SeqCst), 1);
}

#[test]
fn failed_welcome_write_releases_verified_canvas_authority() {
    let (hub, authority, _) = hub(false, true, usize::MAX);
    let mut peer = Peer::fail_welcome(hub);
    peer.send(required(Some(TOKEN)));
    assert!(peer.settled().is_err());
    assert_eq!(authority.ended.load(Ordering::SeqCst), 1);
}

#[test]
fn malformed_restriction_is_refused_before_any_mcp() {
    for restriction in [json!(null), json!("conversation"), json!(true), json!({})] {
        let (hub, _, catalog) = hub(true, true, usize::MAX);
        let mut peer = Peer::connect(hub, Principal::LocalUser);
        peer.send(json!({"t":"hello","v":1,"token":TOKEN,"required_principal":restriction}));
        let reply = peer.receive();
        assert_eq!(reply["t"], "rejected");
        assert_eq!(reply["code"], "invalid_arguments");
        peer.finish().unwrap();
        assert!(catalog.seen.lock().unwrap().is_empty());
    }
}

// Exact copied section 3 text; fixture does not import the implementation constant.
const EXPECTED_CANVAS_INSTRUCTIONS: &str = r#"canvas_* tools edit Exec Canvas, a design canvas shown to the person beside the chat. Files live in canvases/<slug>/.
Call canvas_list or canvas_open first and pass the canvas id to every other tool.
Design with canvas_render_jsx (design JSX: <Frame>, <Text>, <Rect>, auto layout props), then canvas_screenshot to check, then fix with canvas_update, canvas_set_layout, canvas_set_text, canvas_set_fill.
Generate images with canvas_generate_image; it returns placeholders at once. Wait with canvas_generation_status, never by polling other tools.
With nothing selected, omit target; images are placed in a new group in view. Pass target to fill a frame or shape.
If a call returns busy, another run holds that part of the canvas; work elsewhere or wait.
video_* tools edit the Exec video editor, a separate surface. For a video, open it with video_open, read the exec-video-guide skill, and use only video_* tools on it."#;

#[test]
fn a_canvas_principal_may_call_every_listed_canvas_tool_including_the_discovery_doors() {
    for name in exec_mcp_protocol::canvas::CANVAS_TOOLS {
        let descriptor = super::support::tool(name, None, None);
        assert!(
            crate::dispatch::permits(&Principal::Canvas(canvas_scope()), &descriptor),
            "{name} is advertised but the hub would refuse it"
        );
    }
}
