//! Opt-in Linux private-display `computer_*` provider (`Xvfb` `:99`..`:199` + `0600` Xauthority).
//! Disabled by default; refuses `:0` and physical X11/Wayland displays unconditionally.

mod actions;
mod agent;
mod launch;
mod policy;
mod xvfb;

#[cfg(test)]
mod tests;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use base64::Engine;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

pub use self::xvfb::{computer_descriptors, prerequisite_error};
use self::xvfb::{validate_private_display, PrivateXvfb, HEIGHT, WIDTH};

struct DisplayOwner {
    user_id: String,
    conversation_id: String,
}

#[derive(Default)]
pub(super) struct ComputerInner {
    pub opt_in_enabled: bool,
    pub taken_over: bool,
    owner: Option<DisplayOwner>,
    pub target_app: Option<String>,
    pub(in crate::remote_tools::computer) xvfb: Option<PrivateXvfb>,
    pub last_frame_png: Option<Vec<u8>>,
}

impl ComputerInner {
    fn clear_display(&mut self) {
        drop(self.take_display());
    }

    fn take_display(&mut self) -> Option<PrivateXvfb> {
        self.taken_over = false;
        self.owner = None;
        self.target_app = None;
        self.last_frame_png = None;
        self.xvfb.take()
    }

    fn authorize_user(&self, user_id: &str) -> Result<(), ServiceError> {
        if self
            .owner
            .as_ref()
            .is_some_and(|owner| owner.user_id != user_id)
        {
            return Err(ServiceError::new(
                "not_allowed",
                "Computer use belongs to another account.",
                false,
            ));
        }
        Ok(())
    }

    fn authorize_user_access(
        &self,
        user_id: &str,
        conversation_id: Option<&str>,
    ) -> Result<(), ServiceError> {
        self.authorize_user(user_id)?;
        if self.owner.as_ref().is_some_and(|owner| {
            !self.taken_over && conversation_id != Some(owner.conversation_id.as_str())
        }) {
            return Err(ServiceError::new(
                "not_allowed",
                "Open the owning chat or take over Computer use first.",
                false,
            ));
        }
        Ok(())
    }
}

pub struct ComputerManager {
    pub(super) storage_root: PathBuf,
    pub(super) inner: Mutex<ComputerInner>,
}

impl ComputerManager {
    pub fn new(storage_root: &Path) -> Arc<Self> {
        Arc::new(Self {
            storage_root: storage_root.to_path_buf(),
            inner: Mutex::new(ComputerInner::default()),
        })
    }

    pub(crate) fn prepare_account_retirement(
        &self,
        user_id: &str,
    ) -> impl FnOnce() + Send + 'static {
        let mut state = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        let display = state
            .owner
            .as_ref()
            .is_some_and(|owner| owner.user_id == user_id)
            .then(|| state.take_display())
            .flatten();
        move || drop(display)
    }

    pub fn validate_private_display(display: &str) -> Result<u16, String> {
        validate_private_display(display)
    }

    pub fn public_state(&self, include_screenshot: bool) -> Value {
        let st = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        Self::display_state(&st, include_screenshot)
    }

    pub fn public_state_for_user(
        &self,
        user_id: &str,
        conversation_id: Option<&str>,
        include_screenshot: bool,
    ) -> Result<Value, ServiceError> {
        let st = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if include_screenshot {
            st.authorize_user_access(user_id, conversation_id)?;
        } else {
            st.authorize_user(user_id)?;
        }
        Ok(Self::display_state(&st, include_screenshot))
    }

    fn display_state(st: &ComputerInner, include_screenshot: bool) -> Value {
        let shot = include_screenshot
            .then(|| {
                st.last_frame_png
                    .as_ref()
                    .map(|b| base64::engine::general_purpose::STANDARD.encode(b))
            })
            .flatten();
        let reason = prerequisite_error();
        json!({
            "ready": reason.is_none(),
            "unavailableReason": reason,
            "optInEnabled": st.opt_in_enabled,
            "active": st.xvfb.is_some(),
            "display": st.xvfb.as_ref().map(|x| x.display.as_str()),
            "takenOver": st.taken_over,
            "targetApp": st.target_app,
            "width": WIDTH,
            "height": HEIGHT,
            "screenshotBase64": shot,
        })
    }

    fn private_env(st: &ComputerInner) -> Result<(&str, &Path), ServiceError> {
        let xvfb = st.xvfb.as_ref().ok_or_else(|| {
            ServiceError::new(
                "not_allowed",
                "Private virtual display is not running.",
                false,
            )
        })?;
        validate_private_display(&xvfb.display)
            .map_err(|m| ServiceError::new("not_allowed", m, false))?;
        Ok((&xvfb.display, &xvfb.xauthority))
    }
}
