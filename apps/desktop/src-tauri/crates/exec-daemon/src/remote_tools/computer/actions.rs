//! Owner remote actions (`computer_set_opt_in`, `takeover`, `resume`, `stop`, input) and capture.

use std::fs;

use base64::Engine;
use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::{ErrorCode, ToolError, ToolImage, ToolOutcome, ToolOutput};
use serde_json::{json, Map, Value};

use super::xvfb::{
    prerequisite_error, run_bound_display, run_xdotool, validate_private_display, HEIGHT, WIDTH,
};
use super::{ComputerInner, ComputerManager};
use crate::linux_media::resolve_bin;

impl ComputerManager {
    pub fn handle_action(
        &self,
        user_id: &str,
        conversation_id: Option<&str>,
        action: &str,
        args: &Value,
    ) -> Result<Value, ServiceError> {
        let mut st = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        st.authorize_user(user_id)?;
        match action {
            "computer_set_opt_in" => {
                let enabled = args
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .ok_or_else(|| {
                        ServiceError::new("invalid_request", "Provide 'enabled' boolean.", false)
                    })?;
                let consent = args
                    .get("consent")
                    .or_else(|| args.get("user_consent"))
                    .or_else(|| args.get("userConsent"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if enabled && !consent {
                    return Err(ServiceError::new(
                        "not_allowed",
                        "Enabling Linux computer use requires explicit user consent.",
                        false,
                    ));
                }
                st.opt_in_enabled = enabled;
                if !enabled {
                    st.clear_display();
                }
                Ok(Self::display_state(&st, false))
            }
            "computer_takeover" | "computer_resume" => {
                st.taken_over = action == "computer_takeover" && st.owner.is_some();
                Ok(Self::display_state(&st, false))
            }
            "computer_stop" => {
                st.clear_display();
                Ok(Self::display_state(&st, false))
            }
            "computer_screenshot" => {
                st.authorize_user_access(user_id, conversation_id)?;
                let out = self
                    .capture_frame(&mut st)
                    .map_err(|e| ServiceError::new("unavailable", e.message, false))?;
                Ok(json!({
                    "width": WIDTH,
                    "height": HEIGHT,
                    "screenshotBase64": out.image.map(|i| i.data),
                }))
            }
            "computer_move" | "computer_click" | "computer_type" | "computer_key" => {
                st.authorize_user_access(user_id, conversation_id)?;
                let (disp, xauth) = Self::private_env(&st)?;
                let res = match action {
                    "computer_move" => run_xdotool(
                        disp,
                        xauth,
                        &[
                            "mousemove",
                            "--sync",
                            &coord(args, "x", WIDTH)?,
                            &coord(args, "y", HEIGHT)?,
                        ],
                    ),
                    "computer_click" => run_xdotool(
                        disp,
                        xauth,
                        &[
                            "mousemove",
                            "--sync",
                            &coord(args, "x", WIDTH)?,
                            &coord(args, "y", HEIGHT)?,
                            "click",
                            "1",
                        ],
                    ),
                    "computer_type" => {
                        let text = args.get("text").and_then(Value::as_str).ok_or_else(|| {
                            ServiceError::new("invalid_request", "Provide 'text'.", false)
                        })?;
                        run_xdotool(
                            disp,
                            xauth,
                            &["type", "--clearmodifiers", "--delay", "12", "--", text],
                        )
                    }
                    _ => {
                        let key = args.get("key").and_then(Value::as_str).ok_or_else(|| {
                            ServiceError::new("invalid_request", "Provide 'key'.", false)
                        })?;
                        run_xdotool(disp, xauth, &["key", "--clearmodifiers", "--", key])
                    }
                };
                res.map(|_| json!({ "ok": true }))
                    .map_err(|m| ServiceError::new("unavailable", m, false))
            }
            _ => Err(ServiceError::new(
                "invalid_request",
                "Unsupported computer action.",
                false,
            )),
        }
    }

    pub(super) fn capture_frame(&self, st: &mut ComputerInner) -> ToolOutcome {
        if !st.opt_in_enabled {
            return Err(ToolError::new(
                ErrorCode::NotAllowed,
                "Remote Linux computer use is disabled.",
            ));
        }
        if let Some(reason) = prerequisite_error() {
            return Err(ToolError::new(ErrorCode::ProviderUnavailable, reason));
        }
        let xvfb = st
            .xvfb
            .as_ref()
            .ok_or_else(|| ToolError::new(ErrorCode::NotAllowed, "Call computer_open first."))?;
        validate_private_display(&xvfb.display)
            .map_err(|m| ToolError::new(ErrorCode::NotAllowed, m))?;
        let shot_path = xvfb.home.path().join("frame.png");
        let _ = fs::remove_file(&shot_path);
        let (disp, xauth) = (xvfb.display.clone(), xvfb.xauthority.clone());
        let png_bytes = resolve_bin("EXEC_IMAGEMAGICK_IMPORT_BIN", &["import"])
            .ok()
            .and_then(|bin| {
                run_bound_display(
                    &bin,
                    &disp,
                    &xauth,
                    &["-window", "root", &format!("png:{}", shot_path.display())],
                )
                .ok()?;
                fs::read(&shot_path).ok()
            })
            .filter(|b| !b.is_empty())
            .or_else(|| {
                let ff = resolve_bin("EXEC_FFMPEG_BIN", &["ffmpeg"]).ok()?;
                let size = format!("{WIDTH}x{HEIGHT}");
                let dst = shot_path.to_string_lossy().into_owned();
                run_bound_display(
                    &ff,
                    &disp,
                    &xauth,
                    &[
                        "-y",
                        "-nostdin",
                        "-loglevel",
                        "error",
                        "-f",
                        "x11grab",
                        "-video_size",
                        &size,
                        "-i",
                        &disp,
                        "-frames:v",
                        "1",
                        &dst,
                    ],
                )
                .ok()?;
                fs::read(&shot_path).ok()
            })
            .filter(|b| !b.is_empty())
            .ok_or_else(|| {
                ToolError::new(
                    ErrorCode::ProviderUnavailable,
                    "Could not capture private Xvfb display frame (neither import nor ffmpeg x11grab succeeded).",
                )
            })?;
        st.last_frame_png = Some(png_bytes.clone());
        Ok(ToolOutput {
            value: json!({ "width": WIDTH, "height": HEIGHT, "display": disp }),
            image: Some(ToolImage {
                mime_type: "image/png".to_owned(),
                data: base64::engine::general_purpose::STANDARD.encode(png_bytes),
            }),
        })
    }
}

pub(super) fn num_bound(args: &Map<String, Value>, k: &str, max: u32) -> Result<u32, ToolError> {
    args.get(k)
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite() && *n >= 0.0 && *n < max as f64)
        .map(|v| v.round() as u32)
        .ok_or_else(|| {
            ToolError::new(
                ErrorCode::InvalidArguments,
                format!("Coordinate '{k}' out of bounds."),
            )
        })
}

fn coord(args: &Value, k: &str, max: u32) -> Result<String, ServiceError> {
    args.get(k)
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite() && *n >= 0.0 && *n < max as f64)
        .map(|v| (v.round() as u32).to_string())
        .ok_or_else(|| {
            ServiceError::new(
                "invalid_request",
                format!("Coordinate '{k}' out of bounds."),
                false,
            )
        })
}
