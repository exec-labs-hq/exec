//! User links leave the sandbox only through a channel in an isolated script world.
//! Native navigation always refuses external URLs. No page-world activation flag is trusted.
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Arc;

use objc2::rc::Retained;
use objc2::runtime::{NSObject, ProtocolObject};
use objc2::{define_class, msg_send, DeclaredClass, MainThreadMarker, MainThreadOnly};
use objc2_foundation::{NSObjectProtocol, NSString};
use objc2_web_kit::{
    WKContentWorld, WKScriptMessage, WKScriptMessageHandler, WKUserContentController, WKUserScript,
    WKUserScriptInjectionTime, WKWebViewConfiguration,
};
use tauri::{AppHandle, Manager, Url};

use super::{Viewer, SCHEME};
use crate::artifacts::events::emit_page_link;
use crate::artifacts::state::ArtifactState;

const WORLD: &str = "exec-artifact-links";
const CHANNEL: &str = "execArtifactLink";
const SCRIPT: &str = include_str!("links.js");
const MAX_URL_BYTES: usize = 8192;

pub(super) struct LinkIvars {
    app: AppHandle,
    label: String,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "ExecArtifactTrustedLinkHandler"]
    #[ivars = LinkIvars]
    struct LinkHandler;
    unsafe impl NSObjectProtocol for LinkHandler {}
    unsafe impl WKScriptMessageHandler for LinkHandler {
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        fn receive(&self, _controller: &WKUserContentController, message: &WKScriptMessage) {
            let _ = catch_unwind(AssertUnwindSafe(|| self.forward(message)));
        }
    }
);

impl LinkHandler {
    fn forward(&self, message: &WKScriptMessage) {
        // SAFETY: WebKit supplies these objects on its main-thread callback.
        let (frame, body) = unsafe { (message.frameInfo(), message.body()) };
        if !unsafe { frame.isMainFrame() } {
            return;
        }
        let Ok(body) = body.downcast::<NSString>() else {
            return;
        };
        // Bound NSString before allocating its UTF-8 representation.
        if body.length() > MAX_URL_BYTES {
            return;
        }
        let text = body.to_string();
        if text.len() > MAX_URL_BYTES {
            return;
        }
        let Ok(url) = Url::parse(&text) else {
            return;
        };
        if !matches!(url.scheme(), "http" | "https") {
            return;
        }
        let ivars = self.ivars();
        let Some(state) = ivars.app.try_state::<Arc<ArtifactState>>() else {
            return;
        };
        let Some(page) = state.pages.page(&ivars.label) else {
            return;
        };
        if page.viewer != Viewer::Person {
            return;
        }
        let origin = unsafe { frame.securityOrigin() };
        let (scheme, host) = unsafe { (origin.protocol().to_string(), origin.host().to_string()) };
        if scheme == SCHEME && host == page.key {
            emit_page_link(&ivars.app, &ivars.label, url.as_str());
        }
    }
}

pub(super) fn install(
    app: &AppHandle,
    label: &str,
    config: &WKWebViewConfiguration,
    mtm: MainThreadMarker,
) {
    // SAFETY: configuration setup is main-thread-only, before its webview exists.
    unsafe {
        let world = WKContentWorld::worldWithName(&NSString::from_str(WORLD), mtm);
        let controller = config.userContentController();
        let script = WKUserScript::initWithSource_injectionTime_forMainFrameOnly_inContentWorld(
            WKUserScript::alloc(mtm),
            &NSString::from_str(SCRIPT),
            WKUserScriptInjectionTime::AtDocumentStart,
            true,
            &world,
        );
        controller.addUserScript(&script);
        let handler = LinkHandler::alloc(mtm).set_ivars(LinkIvars {
            app: app.clone(),
            label: label.to_owned(),
        });
        let handler: Retained<LinkHandler> = msg_send![super(handler), init];
        controller.addScriptMessageHandler_contentWorld_name(
            ProtocolObject::from_ref(&*handler),
            &world,
            &NSString::from_str(CHANNEL),
        );
    }
}

pub(super) fn detach(webview: &tauri::Webview) {
    let _ = crate::browser::native_view::with_native_view(webview, |view| {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        // SAFETY: native-view helper runs on the main thread with retained objects.
        unsafe {
            let world = WKContentWorld::worldWithName(&NSString::from_str(WORLD), mtm);
            view.configuration()
                .userContentController()
                .removeScriptMessageHandlerForName_contentWorld(
                    &NSString::from_str(CHANNEL),
                    &world,
                );
        }
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn isolated_link_script_refuses_synthetic_clicks_and_non_web_urls() {
        let script = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src/artifacts/page/links_tests.js");
        let result = std::process::Command::new("node")
            .arg(script)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
}
