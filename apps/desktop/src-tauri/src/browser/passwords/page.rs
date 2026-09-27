//! The WebKit side of saved passwords (macOS).
//!
//! Every browser tab is created with its own WebKit configuration that carries:
//! the browser's isolated data store, and the password helper script plus its
//! message channel, both in a named script world. A script world shares the
//! page's DOM but not its JavaScript, so page code can neither read the helper
//! nor post to its channel. Installing both before the webview exists means
//! the helper is present from the very first page, with no race.
//!
//! Lifetime: the configuration belongs to the webview, the content controller
//! to the configuration, and the handler to the controller. The handler holds
//! only the tab label and an app handle, never the webview, so there is no
//! retain cycle and all of it is freed when the tab's webview closes.

use std::panic::{catch_unwind, AssertUnwindSafe};

use objc2::rc::Retained;
use objc2::runtime::{NSObject, ProtocolObject};
use objc2::{define_class, msg_send, DeclaredClass, MainThreadMarker, MainThreadOnly};
use objc2_foundation::{NSObjectProtocol, NSString, NSUUID};
use objc2_web_kit::{
    WKContentWorld, WKScriptMessage, WKScriptMessageHandler, WKUserContentController, WKUserScript,
    WKUserScriptInjectionTime, WKWebViewConfiguration, WKWebsiteDataStore,
};
use tauri::AppHandle;

use super::capture;
use super::origin::origin_from_parts;

const WORLD_NAME: &str = "exec-passwords";
const CHANNEL_NAME: &str = "execPasswords";
const PAGE_SCRIPT: &str = include_str!("page_script.js");
/// Messages larger than this are not from the helper script.
const MAX_MESSAGE_BYTES: usize = 8 * 1024;

pub(crate) struct HandlerIvars {
    app: AppHandle,
    label: String,
    /// The profile the tab was opened for; its messages are for that one only.
    profile_id: String,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "ExecBrowserPasswordHandler"]
    #[ivars = HandlerIvars]
    pub(crate) struct PasswordHandler;

    unsafe impl NSObjectProtocol for PasswordHandler {}

    unsafe impl WKScriptMessageHandler for PasswordHandler {
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        fn did_receive(&self, _controller: &WKUserContentController, message: &WKScriptMessage) {
            // A panic must never unwind into WebKit.
            let _ = catch_unwind(AssertUnwindSafe(|| self.receive(message)));
        }
    }
);

impl PasswordHandler {
    fn new(mtm: MainThreadMarker, ivars: HandlerIvars) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(ivars);
        unsafe { msg_send![super(this), init] }
    }

    fn receive(&self, message: &WKScriptMessage) {
        // SAFETY: plain property reads on objects WebKit hands us on the main thread.
        let (body, frame) = unsafe { (message.body(), message.frameInfo()) };
        if !unsafe { frame.isMainFrame() } {
            return;
        }
        let Ok(body) = body.downcast::<NSString>() else {
            return;
        };
        let body = body.to_string();
        if body.len() > MAX_MESSAGE_BYTES {
            return;
        }
        // The site comes from WebKit, never from the message, so a page can
        // only ever report sign-ins for itself.
        let security = unsafe { frame.securityOrigin() };
        let (scheme, host, port) = unsafe {
            (
                security.protocol().to_string(),
                security.host().to_string(),
                security.port(),
            )
        };
        let Some(origin) = origin_from_parts(&scheme, &host, u16::try_from(port).ok()) else {
            return;
        };
        let ivars = self.ivars();
        capture::on_page_message(&ivars.app, &ivars.label, &ivars.profile_id, origin, &body);
    }
}

/// A fresh WebKit configuration for one browser tab of profile `profile_id`,
/// on its WebKit data store. `None` off the main thread; the caller then
/// builds the tab without saved passwords.
pub(crate) fn tab_configuration(
    app: &AppHandle,
    label: &str,
    profile_id: &str,
    data_store: [u8; 16],
) -> Option<Retained<WKWebViewConfiguration>> {
    let mtm = MainThreadMarker::new()?;
    // SAFETY: WebKit setup on the main thread (checked above) with objects we own.
    unsafe {
        let configuration = WKWebViewConfiguration::new(mtm);
        configuration.setWebsiteDataStore(&browser_data_store(mtm, data_store));

        let world = WKContentWorld::worldWithName(&NSString::from_str(WORLD_NAME), mtm);
        let controller = configuration.userContentController();
        let script = WKUserScript::initWithSource_injectionTime_forMainFrameOnly_inContentWorld(
            WKUserScript::alloc(mtm),
            &NSString::from_str(PAGE_SCRIPT),
            WKUserScriptInjectionTime::AtDocumentStart,
            true,
            &world,
        );
        controller.addUserScript(&script);
        let handler = PasswordHandler::new(
            mtm,
            HandlerIvars {
                app: app.clone(),
                label: label.to_owned(),
                profile_id: profile_id.to_owned(),
            },
        );
        controller.addScriptMessageHandler_contentWorld_name(
            ProtocolObject::from_ref(&*handler),
            &world,
            &NSString::from_str(CHANNEL_NAME),
        );
        Some(configuration)
    }
}

/// Unregister the sign-in helper before its tab's page closes. WebKit keeps a
/// content-world message handler, and the controller holding it, alive after
/// the page is gone unless the handler is removed. A no-op for a tab built
/// without the helper.
pub(crate) fn detach(webview: &tauri::Webview) {
    let _ = crate::browser::native_view::with_native_view(webview, |view| {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        // SAFETY: WebKit calls on the main thread (checked above) with objects we own.
        unsafe {
            let world = WKContentWorld::worldWithName(&NSString::from_str(WORLD_NAME), mtm);
            view.configuration()
                .userContentController()
                .removeScriptMessageHandlerForName_contentWorld(
                    &NSString::from_str(CHANNEL_NAME),
                    &world,
                );
        }
    });
}

/// The same store wry picks for `data_store_identifier(identifier)`: that
/// persistent store on macOS 14+, the default store before that.
pub(crate) unsafe fn browser_data_store(
    mtm: MainThreadMarker,
    identifier: [u8; 16],
) -> Retained<WKWebsiteDataStore> {
    if objc2::available!(macos = 14.0) {
        let identifier = NSUUID::from_bytes(identifier);
        WKWebsiteDataStore::dataStoreForIdentifier(&identifier, mtm)
    } else {
        WKWebsiteDataStore::defaultDataStore(mtm)
    }
}

/// Fill a sign-in into the tab's page, inside the helper's script world.
/// `login_json` is serde-encoded, so it is a safe JavaScript literal.
pub(crate) fn fill(
    webview: &tauri::Webview,
    login_json: zeroize::Zeroizing<String>,
) -> Result<(), String> {
    crate::browser::native_view::with_native_view(webview, move |view| {
        let _ = catch_unwind(AssertUnwindSafe(|| {
            let Some(mtm) = MainThreadMarker::new() else {
                return;
            };
            let source =
                zeroize::Zeroizing::new(format!("window.__execFill({})", login_json.as_str()));
            unsafe {
                let world = WKContentWorld::worldWithName(&NSString::from_str(WORLD_NAME), mtm);
                view.evaluateJavaScript_inFrame_inContentWorld_completionHandler(
                    &NSString::from_str(&source),
                    None,
                    &world,
                    None,
                );
            }
        }));
    })
    .map_err(|error| error.to_string())
}
