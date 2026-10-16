//! The WebKit side of `exec-page://` (macOS): one scheme handler per artifact page.
//!
//! Each page gets a fresh WebKit configuration carrying the artifact data store and a handler
//! bound to that page's label. Registering the scheme here, rather than with Tauri, is what
//! keeps the page a remote origin to Tauri's command layer (see `page/mod.rs`).
//!
//! A request is answered off the main thread. WebKit may stop a task at any time, and calling
//! a stopped task raises an Objective-C exception, so every started task is tracked here on the
//! main thread and answered only while it is still tracked. The tracked handle keeps the task
//! alive, and a per-task number tells a new task apart from an old one at a reused address.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Arc;

use objc2::rc::Retained;
use objc2::runtime::{NSObject, ProtocolObject};
use objc2::{
    define_class, msg_send, AllocAnyThread, DeclaredClass, MainThreadMarker, MainThreadOnly,
    Message,
};
use objc2_foundation::{
    NSData, NSHTTPURLResponse, NSMutableDictionary, NSObjectProtocol, NSString, NSUUID,
};
use objc2_web_kit::{
    WKURLSchemeHandler, WKURLSchemeTask, WKWebView, WKWebViewConfiguration, WKWebsiteDataStore,
};
use tauri::http::{Request, Response, StatusCode};
use tauri::{AppHandle, Manager};

use super::{answer, respond, DATA_STORE_ID, SCHEME};
use crate::artifacts::state::ArtifactState;

pub(super) struct HandlerIvars {
    app: AppHandle,
    label: String,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "ExecArtifactPageSchemeHandler"]
    #[ivars = HandlerIvars]
    pub(super) struct PageSchemeHandler;

    unsafe impl NSObjectProtocol for PageSchemeHandler {}

    unsafe impl WKURLSchemeHandler for PageSchemeHandler {
        #[unsafe(method(webView:startURLSchemeTask:))]
        fn start(&self, _webview: &WKWebView, task: &ProtocolObject<dyn WKURLSchemeTask>) {
            // A panic must never unwind into WebKit.
            let _ = catch_unwind(AssertUnwindSafe(|| self.start_task(task)));
        }

        #[unsafe(method(webView:stopURLSchemeTask:))]
        fn stop(&self, _webview: &WKWebView, task: &ProtocolObject<dyn WKURLSchemeTask>) {
            let _ = catch_unwind(AssertUnwindSafe(|| forget(task)));
        }
    }
);

impl PageSchemeHandler {
    fn new(mtm: MainThreadMarker, ivars: HandlerIvars) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(ivars);
        unsafe { msg_send![super(this), init] }
    }

    fn start_task(&self, task: &ProtocolObject<dyn WKURLSchemeTask>) {
        let ticket = track(task);
        let ivars = self.ivars();
        let app = ivars.app.clone();
        let deliver_app = app.clone();
        let respond_later = move |response: Response<Vec<u8>>| {
            // Off the main thread here; only plain data crosses to the main thread.
            let _ = deliver_app.run_on_main_thread(move || {
                let _ = catch_unwind(AssertUnwindSafe(|| deliver(ticket, response)));
            });
        };
        let Some(request) = http_request(task) else {
            return respond_later(respond::status(StatusCode::BAD_REQUEST));
        };
        let Some(state) = app
            .try_state::<Arc<ArtifactState>>()
            .map(|state| state.inner().clone())
        else {
            return respond_later(respond::status(StatusCode::SERVICE_UNAVAILABLE));
        };
        answer(state, ivars.label.clone(), request, respond_later);
    }
}

/// The request as plain data: its URL and method. Pages never send bodies Exec reads.
fn http_request(task: &ProtocolObject<dyn WKURLSchemeTask>) -> Option<Request<Vec<u8>>> {
    // SAFETY: property reads on objects WebKit hands us on the main thread.
    let (url, method) = unsafe {
        let request = task.request();
        let url = request.URL()?.absoluteString()?.to_string();
        let method = request
            .HTTPMethod()
            .map_or_else(|| "GET".to_owned(), |method| method.to_string());
        (url, method)
    };
    Request::builder()
        .method(method.as_str())
        .uri(url)
        .body(Vec::new())
        .ok()
}

/// A started task, identified by its address and the number it was started under.
#[derive(Clone, Copy)]
struct Ticket {
    address: usize,
    number: u64,
}

type TrackedTask = (u64, Retained<ProtocolObject<dyn WKURLSchemeTask>>);

thread_local! {
    // Main thread only: WebKit calls the handler there, and answers are delivered there.
    static TASKS: RefCell<HashMap<usize, TrackedTask>> = RefCell::new(HashMap::new());
    static NEXT_NUMBER: Cell<u64> = const { Cell::new(0) };
}

fn address(task: &ProtocolObject<dyn WKURLSchemeTask>) -> usize {
    std::ptr::from_ref(task).cast::<()>() as usize
}

fn track(task: &ProtocolObject<dyn WKURLSchemeTask>) -> Ticket {
    let number = NEXT_NUMBER.with(|next| {
        let number = next.get();
        next.set(number.wrapping_add(1));
        number
    });
    let address = address(task);
    TASKS.with(|tasks| {
        tasks.borrow_mut().insert(address, (number, task.retain()));
    });
    Ticket { address, number }
}

fn forget(task: &ProtocolObject<dyn WKURLSchemeTask>) {
    let address = address(task);
    TASKS.with(|tasks| tasks.borrow_mut().remove(&address));
}

/// Answer the task behind `ticket` if WebKit has not stopped it.
fn deliver(ticket: Ticket, response: Response<Vec<u8>>) {
    let task = TASKS.with(|tasks| {
        let mut tasks = tasks.borrow_mut();
        match tasks.get(&ticket.address) {
            Some((number, _)) if *number == ticket.number => {
                tasks.remove(&ticket.address).map(|(_, task)| task)
            }
            _ => None,
        }
    });
    let Some(task) = task else {
        return;
    };
    // A task WebKit has torn down raises an exception; it must not cross into Rust.
    let _ = objc2::exception::catch(AssertUnwindSafe(|| unsafe { send(&task, &response) }));
}

/// # Safety
/// Main thread only, on a task WebKit has not stopped.
unsafe fn send(task: &ProtocolObject<dyn WKURLSchemeTask>, response: &Response<Vec<u8>>) {
    let Some(url) = (unsafe { task.request().URL() }) else {
        return;
    };
    let headers = NSMutableDictionary::<NSString, NSString>::new();
    for (name, value) in response.headers() {
        if let Ok(value) = value.to_str() {
            headers.insert(
                &*NSString::from_str(name.as_str()),
                &*NSString::from_str(value),
            );
        }
    }
    let Some(http) = NSHTTPURLResponse::initWithURL_statusCode_HTTPVersion_headerFields(
        NSHTTPURLResponse::alloc(),
        &url,
        isize::try_from(response.status().as_u16()).unwrap_or(500),
        Some(&NSString::from_str("HTTP/1.1")),
        Some(&headers),
    ) else {
        return;
    };
    unsafe {
        task.didReceiveResponse(&http);
        task.didReceiveData(&NSData::with_bytes(response.body()));
        task.didFinish();
    }
}

/// A fresh WebKit configuration for artifact page `label`: the artifact data store and this
/// page's own `exec-page` handler. `None` off the main thread.
pub(super) fn page_configuration(
    app: &AppHandle,
    label: &str,
) -> Option<Retained<WKWebViewConfiguration>> {
    let mtm = MainThreadMarker::new()?;
    let handler = PageSchemeHandler::new(
        mtm,
        HandlerIvars {
            app: app.clone(),
            label: label.to_owned(),
        },
    );
    // SAFETY: WebKit setup on the main thread (checked above) with objects we own.
    unsafe {
        let configuration = WKWebViewConfiguration::new(mtm);
        configuration.setWebsiteDataStore(&data_store(mtm));
        super::links_mac::install(app, label, &configuration, mtm);
        configuration.setURLSchemeHandler_forURLScheme(
            Some(ProtocolObject::from_ref(&*handler)),
            &NSString::from_str(SCHEME),
        );
        Some(configuration)
    }
}

/// The artifact store on macOS 14+, where WebKit offers named persistent stores. Before that,
/// the default store; pages still keep their storage apart from the Console's by origin.
unsafe fn data_store(mtm: MainThreadMarker) -> Retained<WKWebsiteDataStore> {
    if objc2::available!(macos = 14.0) {
        unsafe {
            WKWebsiteDataStore::dataStoreForIdentifier(&NSUUID::from_bytes(DATA_STORE_ID), mtm)
        }
    } else {
        unsafe { WKWebsiteDataStore::defaultDataStore(mtm) }
    }
}
