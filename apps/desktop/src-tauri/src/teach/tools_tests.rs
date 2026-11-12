use exec_daemon::wire::{WireToolAccount, WireToolContext, WireToolPrincipal};
use exec_domain::manifests::explanation_validate::validate_board;
use exec_mcp_protocol::tool::{Effect, ErrorCode};
use serde_json::{json, Value};

use super::*;

fn context(principal: WireToolPrincipal) -> WireToolContext {
    WireToolContext {
        call_id: "call-1".into(),
        principal,
        account: WireToolAccount {
            user_id: "u".into(),
            epoch: 1,
        },
        workspace_path: None,
        external_owner: None,
    }
}

#[test]
fn the_conversation_is_the_verified_one_and_nothing_else_is_accepted() {
    let conversation = context(WireToolPrincipal::Conversation {
        user_id: "u".into(),
        thread_id: "t".into(),
        conversation_id: "c1".into(),
        run_id: None,
        capability_id: "cap".into(),
    });
    assert_eq!(conversation_of(Some(&conversation)).unwrap(), "c1");
    for other in [
        None,
        Some(context(WireToolPrincipal::LocalUser)),
        Some(context(WireToolPrincipal::ExternalClient {
            connection_id: "x".into(),
            user_id: "u".into(),
            account_epoch: 1,
            grant_revision: 1,
            session_id: "s".into(),
            thread_id: "t".into(),
            project_id: "p".into(),
            workspace_path: "/w".into(),
            run_id: None,
        })),
    ] {
        let error = conversation_of(other.as_ref()).unwrap_err();
        assert_eq!(error.code, ErrorCode::NotAllowed);
    }
}

#[test]
fn a_refusal_reaches_the_agent_as_the_right_kind_of_error() {
    assert_eq!(refused(Refusal::NotGranted).code, ErrorCode::NotAllowed);
    assert_eq!(refused(Refusal::Stopped).code, ErrorCode::NotAllowed);
    let invalid = refused(Refusal::Invalid(
        "steps[0].ops[0]: unknown op \"spiral\".".into(),
    ));
    assert_eq!(invalid.code, ErrorCode::InvalidArguments);
    assert!(
        invalid.message.contains("spiral"),
        "the reason is passed on so the agent can fix it"
    );
}

#[test]
fn the_tools_are_listed_as_acting_outside_exec_and_take_no_extra_arguments() {
    let tools = descriptors();
    let names: Vec<_> = tools.iter().map(|tool| tool.name.as_str()).collect();
    assert_eq!(names, [STEP_TOOL, READ_TOOL, END_TOOL]);
    for tool in &tools {
        assert_eq!(
            tool.effect,
            Effect::External,
            "{}: external clients stay refused unless allowed",
            tool.name
        );
        assert_eq!(tool.input_schema["additionalProperties"], false);
        assert!(
            tool.scope.is_none(),
            "{}: the grant is the scope",
            tool.name
        );
        assert!(ExplainTools::owns(&tool.name));
    }
    assert!(!ExplainTools::owns("artifact_open"));
    assert!(INSTRUCTIONS.contains("Teaching never edits files"));
}

#[test]
fn screen_read_returns_the_picture_as_an_image_block_and_never_in_the_text() {
    use crate::screen::frames::{DisplayRect, Frame};
    use crate::screen::picture::RenderedImage;
    let reading = Reading {
        frame: Frame {
            id: "f1".into(),
            display_id: 1,
            display: DisplayRect {
                x: 0.0,
                y: 0.0,
                width: 10.0,
                height: 10.0,
            },
        },
        text: "frameId: f1".into(),
        image: RenderedImage {
            mime_type: "image/jpeg".into(),
            data: "QUJDRA==".into(),
            width: 8,
            height: 4,
        },
    };
    let result = exec_mcp_protocol::tool::call_result(&Ok(read_output(&reading)));
    let content = result["content"].as_array().unwrap();
    assert_eq!(content[1]["type"], "image");
    assert_eq!(content[1]["data"], "QUJDRA==");
    assert!(!content[0]["text"].as_str().unwrap().contains("QUJDRA"));
    assert_eq!(result["structuredContent"]["image"]["width"], 8);
    assert!(result["structuredContent"].get("data").is_none());
}

fn step_schema() -> Value {
    descriptors()[0].input_schema["properties"]["step"].clone()
}

#[test]
fn the_step_descriptor_spells_out_every_op_field_the_validator_accepts() {
    let step = step_schema();
    let op = &step["properties"]["ops"]["items"];
    let props = op["properties"]
        .as_object()
        .expect("ops.items needs properties so the agent sees the geometry fields");
    for key in [
        "op", "at", "from", "to", "vertex", "rect", "points", "text", "label", "side", "target",
        "id", "cue", "durMs",
    ] {
        assert!(props.contains_key(key), "ops.items.properties.{key}");
    }
    assert_eq!(op["required"], json!(["op"]));
    assert_eq!(props["at"]["minItems"], 2);
    assert_eq!(props["at"]["maxItems"], 2);
    assert_eq!(props["rect"]["minItems"], 4);
    assert_eq!(props["rect"]["maxItems"], 4);
    assert_eq!(step["properties"]["ops"]["maxItems"], 24);
    // Only the native validator's names are offered, and every one of them is known to it.
    for name in props["op"]["enum"].as_array().unwrap() {
        let bytes = serde_json::to_vec(&json!({"schema":1,"steps":[{
            "id":"s","say":"x","anchor":{"type":"board"},"ops":[{"op":name}]}]}))
        .unwrap();
        let error = validate_board(&bytes).err().unwrap_or_default();
        assert!(!error.contains("unknown op"), "{name}: {error}");
    }
    assert_eq!(props["op"]["enum"].as_array().unwrap().len(), 21);
}

#[test]
fn the_canonical_examples_in_the_description_pass_the_real_validator() {
    let examples = crate::teach::schemas::example_steps();
    assert!(examples.len() >= 2);
    for step in examples {
        let bytes = serde_json::to_vec(&json!({"schema":1,"steps":[step]})).unwrap();
        validate_board(&bytes).unwrap_or_else(|error| panic!("{step}: {error}"));
        assert!(descriptors()[0]
            .description
            .contains(&serde_json::to_string(&step).unwrap()));
    }
}

#[test]
fn the_invented_shapes_the_agent_tried_are_still_refused() {
    for op in [
        json!({"type":"ellipse","x":0.1,"y":0.1,"w":0.2,"h":0.2}),
        json!({"op":"ellipse","x":0.1,"y":0.1,"w":0.2,"h":0.2}),
        json!({"op":"label","x":0.5,"y":0.5,"text":"hi"}),
    ] {
        let bytes = serde_json::to_vec(&json!({"schema":1,"steps":[{
            "id":"s","say":"x","anchor":{"type":"board"},"ops":[op]}]}))
        .unwrap();
        assert!(validate_board(&bytes).is_err(), "{op}");
    }
}

#[test]
fn a_board_request_means_a_board_anchor_even_when_the_screen_was_read() {
    let step = &descriptors()[0].description;
    assert!(step.contains("asks for the board"));
    assert!(step.contains("only when the person asks for marks directly on their screen"));
    assert!(INSTRUCTIONS.contains("asks for the board"));
    assert!(!INSTRUCTIONS.contains("anchor steps to the frameId it returns"));
    assert!(!descriptors()[1]
        .description
        .contains("anchor explain_step marks to"));
}

#[test]
fn agents_are_told_to_teach_in_spoken_words_and_keep_arrows_off_words() {
    assert!(INSTRUCTIONS.contains("warm, patient tutor"));
    assert!(INSTRUCTIONS.contains("never through words"));
}
