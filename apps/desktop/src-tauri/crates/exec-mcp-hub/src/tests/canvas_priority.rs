//! Canonical identification priority (contracts 12.2, docs/contracts/mcp.md):
//! on an ordinary supplied-token hello, verify_canvas runs FIRST. Some means a
//! live recheck and no conversation fallback; only None may use verify().
//! Real Hub::serve Unix sockets with bounded read/write/join, synthetic tokens.
use super::{canvas_authority as authority, canvas_support as support};
use crate::Principal;
use authority::{canvas_scope, conversation_scope, hub, GUIDANCE, TOKEN};
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use support::Peer;

fn ordinary(token: Option<&str>) -> Value {
    let mut hello = json!({"t":"hello","v":1});
    if let Some(token) = token {
        hello["token"] = json!(token);
    }
    hello
}

fn names(listed: &Value) -> Vec<&str> {
    listed["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect()
}

fn refused(peer: &mut Peer, hello: Value) {
    peer.send(hello);
    let reply = peer.receive();
    assert_eq!(reply["t"], "rejected");
    assert_eq!(reply["code"], "not_allowed");
    assert!(!reply.to_string().contains(TOKEN));
}

#[test]
fn ordinary_dual_valid_token_chooses_canvas_with_proof_catalog_guidance_and_attribution() {
    let (hub, authority, catalog) = hub(true, true, usize::MAX);
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    peer.send(ordinary(Some(TOKEN)));
    assert_eq!(
        peer.receive(),
        json!({"t":"welcome","v":1,"principal":"canvas"})
    );
    let init = peer.request(1, "initialize");
    assert_eq!(init["result"]["instructions"], EXPECTED_CANVAS_INSTRUCTIONS);
    assert!(!init["result"]["instructions"]
        .as_str()
        .unwrap()
        .contains(GUIDANCE));
    assert_eq!(names(&peer.request(2, "tools/list")), ["canvas_list"]);
    peer.send(json!({"jsonrpc":"2.0","id":3,"method":"tools/call",
        "params":{"name":"canvas_list","arguments":{}}}));
    assert_eq!(peer.receive()["result"]["isError"], false);
    peer.finish().unwrap();
    assert_eq!(
        catalog.seen.lock().unwrap().as_slice(),
        [Principal::Canvas(canvas_scope())]
    );
    assert_eq!(
        authority.verify_conversation.load(Ordering::SeqCst),
        0,
        "conversation verify ran although Canvas verified first"
    );
    assert_eq!(authority.ended.load(Ordering::SeqCst), 1);
}

#[test]
fn stale_canvas_refuses_even_when_the_same_token_is_conversation_valid() {
    let (hub, authority, catalog) = hub(true, true, 1);
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    refused(&mut peer, ordinary(Some(TOKEN)));
    peer.finish().unwrap();
    assert_eq!(authority.valid_checks.load(Ordering::SeqCst), 1);
    assert_eq!(
        authority.verify_conversation.load(Ordering::SeqCst),
        0,
        "a stale Canvas scope fell back to conversation verification"
    );
    assert!(catalog.seen.lock().unwrap().is_empty());
}

#[test]
fn canvas_revoked_between_identify_and_welcome_never_falls_back_to_conversation() {
    let (hub, authority, catalog) = hub(true, true, 2);
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    refused(&mut peer, ordinary(Some(TOKEN)));
    peer.finish().unwrap();
    assert_eq!(authority.valid_checks.load(Ordering::SeqCst), 2);
    assert_eq!(authority.verify_conversation.load(Ordering::SeqCst), 0);
    assert_eq!(authority.ended.load(Ordering::SeqCst), 1);
    assert!(catalog.seen.lock().unwrap().is_empty());
}

// Compatibility controls: these hold before and after the priority repair.

#[test]
fn conversation_only_token_still_uses_conversation_after_canvas_returns_none() {
    let (hub, authority, catalog) = hub(true, false, usize::MAX);
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    peer.send(ordinary(Some(TOKEN)));
    assert_eq!(peer.receive(), json!({"t":"welcome","v":1}));
    assert_eq!(
        peer.request(1, "initialize")["result"]["instructions"],
        GUIDANCE
    );
    peer.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/call",
        "params":{"name":"browser_open","arguments":{}}}));
    assert_eq!(peer.receive()["result"]["isError"], false);
    peer.finish().unwrap();
    assert_eq!(
        catalog.seen.lock().unwrap().as_slice(),
        [Principal::Conversation(conversation_scope())]
    );
    assert_eq!(authority.verify_conversation.load(Ordering::SeqCst), 1);
    assert_eq!(authority.valid_checks.load(Ordering::SeqCst), 0);
    assert_eq!(authority.ended.load(Ordering::SeqCst), 0);
}

#[test]
fn tokenless_local_user_requires_explicit_approval() {
    let (hub, authority, catalog) = hub(true, true, usize::MAX);
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    peer.send(ordinary(None));
    assert_eq!(peer.receive(), json!({"t":"welcome","v":1}));
    assert!(peer.request(1, "initialize")["result"]["instructions"]
        .as_str()
        .unwrap()
        .contains("MCP connections"));
    peer.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/call",
        "params":{"name":"browser_open","arguments":{}}}));
    assert_eq!(
        peer.receive()["result"]["structuredContent"]["code"],
        "not_allowed"
    );
    peer.finish().unwrap();
    assert!(catalog.seen.lock().unwrap().is_empty());
    assert_eq!(authority.verify_conversation.load(Ordering::SeqCst), 0);
}

#[test]
fn canvas_only_valid_token_on_an_ordinary_hello_is_canvas() {
    let (hub, _, catalog) = hub(false, true, usize::MAX);
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    peer.send(ordinary(Some(TOKEN)));
    assert_eq!(
        peer.receive(),
        json!({"t":"welcome","v":1,"principal":"canvas"})
    );
    peer.send(json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
        "params":{"name":"canvas_list","arguments":{}}}));
    assert_eq!(peer.receive()["result"]["isError"], false);
    peer.finish().unwrap();
    assert_eq!(
        catalog.seen.lock().unwrap().as_slice(),
        [Principal::Canvas(canvas_scope())]
    );
}

#[test]
fn unknown_token_consults_conversation_only_after_canvas_declines_and_is_refused() {
    let (hub, authority, catalog) = hub(true, true, usize::MAX);
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    refused(&mut peer, ordinary(Some("unknown")));
    peer.finish().unwrap();
    assert_eq!(authority.verify_conversation.load(Ordering::SeqCst), 1);
    assert_eq!(authority.valid_checks.load(Ordering::SeqCst), 0);
    assert!(catalog.seen.lock().unwrap().is_empty());
}

#[test]
fn required_canvas_path_is_unchanged_for_a_dual_valid_token() {
    let (hub, authority, _) = hub(true, true, usize::MAX);
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    peer.send(json!({"t":"hello","v":1,"token":TOKEN,"required_principal":"canvas"}));
    assert_eq!(
        peer.receive(),
        json!({"t":"welcome","v":1,"principal":"canvas"})
    );
    peer.finish().unwrap();
    assert_eq!(authority.verify_conversation.load(Ordering::SeqCst), 0);
}

// Exact copied section 3 text; fixture does not import the implementation constant.
const EXPECTED_CANVAS_INSTRUCTIONS: &str = r#"canvas_* tools edit Exec Canvas, a design canvas shown to the person beside the chat. Files live in canvases/<slug>/.
Call canvas_list or canvas_open first and pass the canvas id to every other tool.
Design with canvas_render_jsx (design JSX: <Frame>, <Text>, <Rect>, auto layout props), then canvas_screenshot to check, then fix with canvas_update, canvas_set_layout, canvas_set_text, canvas_set_fill.
Generate images with canvas_generate_image; it returns placeholders at once. Wait with canvas_generation_status, never by polling other tools.
With nothing selected, omit target; images are placed in a new group in view. Pass target to fill a frame or shape.
If a call returns busy, another run holds that part of the canvas; work elsewhere or wait.
video_* tools edit the Exec video editor, a separate surface. For a video, open it with video_open, read the exec-video-guide skill, and use only video_* tools on it."#;
