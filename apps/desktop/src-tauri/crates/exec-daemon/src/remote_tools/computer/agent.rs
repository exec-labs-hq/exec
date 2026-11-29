//! Authenticated conversation access to the private display.
use exec_mcp_hub::{ConversationScope, Principal, Provider, ToolCall};
use exec_mcp_protocol::tool::{ErrorCode, ToolDescriptor, ToolError, ToolOutcome};
use serde_json::{json, Map, Value};

use super::actions::num_bound;
use super::policy::resolve_application;
use super::xvfb::{
    computer_descriptors, run_xdotool, spawn_private_xvfb, validate_private_display, PrivateXvfb,
    HEIGHT, MAX_TEXT_CHARS, WIDTH,
};
use super::{ComputerInner, ComputerManager, DisplayOwner};

impl ComputerManager {
    fn ensure_private_xvfb<'a>(
        &self,
        st: &'a mut ComputerInner,
    ) -> Result<&'a mut PrivateXvfb, ToolError> {
        if st.xvfb.is_none() {
            st.xvfb = Some(spawn_private_xvfb(&self.storage_root)?);
        }
        let xvfb = st.xvfb.as_mut().ok_or_else(|| {
            ToolError::new(
                ErrorCode::ProviderUnavailable,
                "Computer use is unavailable.",
            )
        })?;
        validate_private_display(&xvfb.display)
            .map_err(|m| ToolError::new(ErrorCode::NotAllowed, m))?;
        Ok(xvfb)
    }

    fn call_agent(
        &self,
        scope: &ConversationScope,
        tool: &str,
        args: &Map<String, Value>,
    ) -> ToolOutcome {
        let mut st = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if !st.opt_in_enabled {
            return Err(ToolError::new(
                ErrorCode::NotAllowed,
                "Remote Linux computer use is disabled by default.",
            ));
        }
        if st.taken_over {
            return Err(ToolError::new(
                ErrorCode::NotAllowed,
                "The person took over Computer use. Send no more input.",
            ));
        }
        match &st.owner {
            Some(owner)
                if owner.user_id != scope.user_id
                    || owner.conversation_id != scope.conversation_id =>
            {
                return Err(ToolError::new(
                    ErrorCode::NotAllowed,
                    "Another chat owns Computer use.",
                ));
            }
            None if tool != "computer_open" => {
                return Err(ToolError::new(
                    ErrorCode::NotAllowed,
                    "Call computer_open first.",
                ));
            }
            _ => {}
        }
        match tool {
            "computer_open" => {
                let app = args
                    .get("app")
                    .and_then(Value::as_str)
                    .filter(|s| {
                        !s.trim().is_empty()
                            && !s.contains('\0')
                            && !s.contains('/')
                            && !s.chars().any(char::is_whitespace)
                    })
                    .ok_or_else(|| {
                        ToolError::new(
                            ErrorCode::InvalidArguments,
                            "Provide a valid application name.",
                        )
                    })?;
                let approved = resolve_application(app)?;
                let xvfb = self.ensure_private_xvfb(&mut st)?;
                let disp = xvfb.display.clone();
                if let Err(error) = self.launch_x11_app(xvfb, approved) {
                    st.clear_display();
                    return Err(error);
                }
                st.owner = Some(DisplayOwner {
                    user_id: scope.user_id.clone(),
                    conversation_id: scope.conversation_id.clone(),
                });
                st.last_frame_png = None;
                st.target_app = Some(app.to_owned());
                Ok(
                    json!({ "opened": app, "display": disp, "width": WIDTH, "height": HEIGHT })
                        .into(),
                )
            }
            "computer_frame" => self.capture_frame(&mut st),
            "computer_click" | "computer_type" | "computer_key" => {
                let xvfb = st.xvfb.as_ref().ok_or_else(|| {
                    ToolError::new(ErrorCode::NotAllowed, "Call computer_open first.")
                })?;
                validate_private_display(&xvfb.display)
                    .map_err(|m| ToolError::new(ErrorCode::NotAllowed, m))?;
                let (disp, xauth) = (&xvfb.display, &xvfb.xauthority);
                match tool {
                    "computer_click" => {
                        let (x, y) = (num_bound(args, "x", WIDTH)?, num_bound(args, "y", HEIGHT)?);
                        run_xdotool(
                            disp,
                            xauth,
                            &[
                                "mousemove",
                                "--sync",
                                &x.to_string(),
                                &y.to_string(),
                                "click",
                                "1",
                            ],
                        )
                        .map_err(|m| ToolError::new(ErrorCode::ToolFailed, m))?;
                        Ok(json!({ "clicked": { "x": x, "y": y } }).into())
                    }
                    "computer_type" => {
                        let txt = args
                            .get("text")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty() && s.chars().count() <= MAX_TEXT_CHARS)
                            .ok_or_else(|| {
                                ToolError::new(
                                    ErrorCode::InvalidArguments,
                                    "Provide bounded 'text'.",
                                )
                            })?;
                        run_xdotool(
                            disp,
                            xauth,
                            &["type", "--clearmodifiers", "--delay", "12", "--", txt],
                        )
                        .map_err(|m| ToolError::new(ErrorCode::ToolFailed, m))?;
                        Ok(json!({ "typed": txt.chars().count() }).into())
                    }
                    _ => {
                        let key = args
                            .get("key")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                            .ok_or_else(|| {
                                ToolError::new(ErrorCode::InvalidArguments, "Provide 'key'.")
                            })?;
                        run_xdotool(disp, xauth, &["key", "--clearmodifiers", "--", key])
                            .map_err(|m| ToolError::new(ErrorCode::ToolFailed, m))?;
                        Ok(json!({ "pressed": key }).into())
                    }
                }
            }
            _ => Err(ToolError::new(
                ErrorCode::NotFound,
                "No such computer tool.",
            )),
        }
    }
}

impl Provider for ComputerManager {
    fn id(&self) -> &str {
        "remote_computer"
    }
    fn catalog(&self) -> Vec<ToolDescriptor> {
        computer_descriptors()
    }
    fn call(&self, call: ToolCall) -> ToolOutcome {
        let Principal::Conversation(scope) = call.principal else {
            return Err(ToolError::new(
                ErrorCode::NotAllowed,
                "Computer use requires an authenticated chat.",
            ));
        };
        let args = call.arguments.as_object().ok_or_else(|| {
            ToolError::new(
                ErrorCode::InvalidArguments,
                "Tool arguments must be an object.",
            )
        })?;
        self.call_agent(&scope, &call.tool, args)
    }
}
