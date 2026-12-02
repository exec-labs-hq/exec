//! AVFoundation microphone authorization reads and first-use consent requests.

use super::PermissionState;

#[cfg(target_os = "macos")]
use std::ffi::CString;

#[cfg(target_os = "macos")]
use block2::RcBlock;
#[cfg(target_os = "macos")]
use objc2::{
    msg_send,
    runtime::{AnyClass, AnyObject, Bool},
};

#[cfg(target_os = "macos")]
#[link(name = "AVFoundation", kind = "framework")]
extern "C" {
    static AVMediaTypeAudio: *const AnyObject;
}

/// Read just the microphone grant at voice admission, without probing unrelated OS grants.
pub(super) fn microphone_state() -> PermissionState {
    #[cfg(target_os = "macos")]
    {
        microphone_authorization().state()
    }
    #[cfg(not(target_os = "macos"))]
    {
        PermissionState::Unknown
    }
}

#[cfg(target_os = "macos")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum MicrophoneAuthorization {
    NotDetermined,
    Restricted,
    Denied,
    Granted,
    Unknown,
}

#[cfg(target_os = "macos")]
impl MicrophoneAuthorization {
    pub(super) fn from_raw(raw: isize) -> Self {
        match raw {
            0 => Self::NotDetermined,
            1 => Self::Restricted,
            2 => Self::Denied,
            3 => Self::Granted,
            _ => Self::Unknown,
        }
    }

    pub(super) fn state(self) -> PermissionState {
        match self {
            Self::Granted => PermissionState::Granted,
            Self::NotDetermined | Self::Restricted | Self::Denied => PermissionState::NotGranted,
            Self::Unknown => PermissionState::Unknown,
        }
    }
}

/// Resolve the `AVCaptureDevice` class and the audio media-type constant.
///
/// Both microphone entry points need this pair. `None` means AVFoundation is
/// unavailable, which every caller maps to `Unknown` rather than a false denial.
#[cfg(target_os = "macos")]
fn av_capture_device_audio() -> Option<(&'static AnyClass, &'static AnyObject)> {
    let class_name = CString::new("AVCaptureDevice").ok()?;
    let class = AnyClass::get(class_name.as_c_str())?;
    // SAFETY: AVFoundation owns this non-null constant for the process lifetime.
    let media_type = unsafe { AVMediaTypeAudio.as_ref() }?;
    Some((class, media_type))
}

/// Read the AVFoundation authorization status without opening a prompt.
#[cfg(target_os = "macos")]
pub(super) fn microphone_authorization() -> MicrophoneAuthorization {
    let Some((class, media_type)) = av_capture_device_audio() else {
        return MicrophoneAuthorization::Unknown;
    };
    // SAFETY: `+[AVCaptureDevice authorizationStatusForMediaType:] -> NSInteger`;
    // objc2 derives the exact Objective-C ABI from this typed selector.
    let raw: isize = unsafe { msg_send![class, authorizationStatusForMediaType: media_type] };
    MicrophoneAuthorization::from_raw(raw)
}

/// Ask AVFoundation for first-use microphone consent.
///
/// The completion block intentionally does no application work so no panic,
/// lock, allocation, or I/O can escape an OS-owned callback.
#[cfg(target_os = "macos")]
pub(super) fn request_microphone() {
    let Some((class, media_type)) = av_capture_device_audio() else {
        return;
    };
    let completion: RcBlock<dyn Fn(Bool)> = RcBlock::new(|_granted: Bool| {});
    // SAFETY: `+[AVCaptureDevice requestAccessForMediaType:completionHandler:]`
    // copies the completion block before returning, and `RcBlock` keeps it alive.
    unsafe {
        let _: () = msg_send![class,
            requestAccessForMediaType: media_type,
            completionHandler: &*completion
        ];
    }
}
