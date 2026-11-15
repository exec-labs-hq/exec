use exec_daemon::wire::{WireToolAccount, WireToolContext, WireToolPrincipal};
use exec_mcp_protocol::tool::{Effect, ErrorCode};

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
fn a_refusal_reaches_the_agent_as_not_allowed_with_the_reason_to_read() {
    for refusal in [Refusal::NotGranted, Refusal::TooMany] {
        let message = refusal.message();
        let error = refused(refusal);
        assert_eq!(error.code, ErrorCode::NotAllowed);
        assert_eq!(error.message, message);
    }
}

#[test]
fn the_tool_is_listed_as_acting_outside_exec_and_takes_no_arguments() {
    let tools = descriptors();
    let names: Vec<_> = tools.iter().map(|tool| tool.name.as_str()).collect();
    assert_eq!(names, [READ_TOOL]);
    let tool = &tools[0];
    assert_eq!(
        tool.effect,
        Effect::External,
        "external clients stay refused unless allowed"
    );
    assert_eq!(tool.input_schema["additionalProperties"], false);
    assert!(tool.scope.is_none(), "the grant is the scope");
    assert!(ScreenTools::owns(&tool.name));
    assert!(!ScreenTools::owns("artifact_open"));
    assert!(!ScreenTools::owns("explain_step"));
}

#[test]
fn what_the_agent_is_told_leaves_out_everything_about_drawing_on_the_screen() {
    for text in [INSTRUCTIONS, &descriptors()[0].description] {
        for word in [
            "explain_step",
            "explain_end",
            "frameId",
            "anchor",
            "marks",
            "board",
        ] {
            assert!(!text.contains(word), "{word}");
        }
    }
    assert!(INSTRUCTIONS.contains("only when the person asked you something by voice"));
}

#[test]
fn screen_read_returns_the_picture_as_an_image_block_and_never_in_the_text() {
    use crate::screen::picture::RenderedImage;
    let reading = Reading {
        text: "Display 10x10 points.".into(),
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
    assert!(result["structuredContent"].get("frameId").is_none());
}

#[test]
fn screen_read_rechecks_the_grant_after_capture_and_discards_pixels_and_text_when_revoked() {
    use crate::screen::picture::RenderedImage;
    use std::cell::Cell;

    let valid = Cell::new(true);
    let outcome = run_guarded_capture(
        || {
            if valid.get() {
                Ok(())
            } else {
                Err(refused(Refusal::NotGranted))
            }
        },
        || {
            // Simulate hangup / screen_grant_end / reload revoking the grant while ScreenCaptureKit ran.
            valid.set(false);
            Ok(Reading {
                text: "Sensitive OCR text".into(),
                image: RenderedImage {
                    mime_type: "image/png".into(),
                    data: "U0VDUkVU".into(),
                    width: 100,
                    height: 100,
                },
            })
        },
    );
    let err = outcome.expect_err("revoked grant must discard captured pixels and OCR");
    assert_eq!(err.code, ErrorCode::NotAllowed);
    assert!(!err.message.contains("Sensitive"));
    assert!(!err.message.contains("U0VDUkVU"));
}

#[cfg(target_os = "macos")]
#[test]
fn screen_read_tool_timeout_composes_enforced_phase_bounds() {
    let phase_sum =
        2 * crate::screen::ax::deadline::TOTAL + 2 * crate::screen::capture::STEP_TIMEOUT;
    let ocr_margin = Duration::from_secs(2);
    let tool_timeout = Duration::from_millis(TOOL_TIMEOUT_MS);
    assert!(
        tool_timeout >= phase_sum + ocr_margin,
        "F7 violation: screen_read TOOL_TIMEOUT_MS ({tool_timeout:?}) < phase sum ({phase_sum:?}) + margin ({ocr_margin:?})"
    );
}
