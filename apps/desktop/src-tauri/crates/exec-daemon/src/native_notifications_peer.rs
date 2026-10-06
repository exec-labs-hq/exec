use std::os::unix::net::UnixStream;
use std::path::Path;

use super::NativeNotificationError;

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, c_void, CStr, CString};
    use std::os::fd::AsRawFd;
    use std::ptr;

    use super::*;
    type Ref = *const c_void;

    #[link(name = "Security", kind = "framework")]
    extern "C" {
        static kSecGuestAttributePid: Ref;
        static kSecCodeInfoTeamIdentifier: Ref;
        fn SecCodeCopySelf(flags: u32, code: *mut Ref) -> i32;
        fn SecCodeCopyStaticCode(code: Ref, flags: u32, static_code: *mut Ref) -> i32;
        fn SecCodeCopySigningInformation(code: Ref, flags: u32, info: *mut Ref) -> i32;
        fn SecCodeCopyGuestWithAttributes(
            host: Ref,
            attributes: Ref,
            flags: u32,
            code: *mut Ref,
        ) -> i32;
        fn SecRequirementCreateWithString(text: Ref, flags: u32, requirement: *mut Ref) -> i32;
        fn SecCodeCheckValidity(code: Ref, flags: u32, requirement: Ref) -> i32;
        fn SecStaticCodeCreateWithPath(url: Ref, flags: u32, code: *mut Ref) -> i32;
        fn SecStaticCodeCheckValidity(code: Ref, flags: u32, requirement: Ref) -> i32;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(value: Ref);
        fn CFNumberCreate(allocator: Ref, kind: isize, value: Ref) -> Ref;
        fn CFDictionaryCreateMutable(
            allocator: Ref,
            capacity: isize,
            keys: Ref,
            values: Ref,
        ) -> Ref;
        fn CFDictionarySetValue(dictionary: Ref, key: Ref, value: Ref);
        fn CFDictionaryGetValue(dictionary: Ref, key: Ref) -> Ref;
        fn CFStringCreateWithCString(allocator: Ref, string: *const c_char, encoding: u32) -> Ref;
        fn CFStringGetCString(string: Ref, buffer: *mut c_char, size: isize, encoding: u32)
            -> bool;
        fn CFURLCreateFromFileSystemRepresentation(
            allocator: Ref,
            bytes: *const u8,
            length: isize,
            directory: bool,
        ) -> Ref;
    }

    struct Owned(Ref);
    impl Owned {
        fn new(value: Ref) -> Result<Self, NativeNotificationError> {
            if value.is_null() {
                Err(NativeNotificationError::Unavailable)
            } else {
                Ok(Self(value))
            }
        }
    }
    impl Drop for Owned {
        fn drop(&mut self) {
            // SAFETY: Owned holds one non-null Create/Copy reference, once.
            unsafe { CFRelease(self.0) };
        }
    }
    const UTF8: u32 = 0x08000100;

    fn requirement() -> Result<Owned, NativeNotificationError> {
        let unavailable = NativeNotificationError::Unavailable;
        let mut own = ptr::null();
        // SAFETY: all output references below are valid locals; Create/Copy
        // objects are retained through each borrow and released by Owned.
        unsafe {
            if SecCodeCopySelf(0, &mut own) != 0 {
                return Err(unavailable);
            }
            let own = Owned::new(own)?;
            let mut own_static = ptr::null();
            if SecCodeCopyStaticCode(own.0, 0, &mut own_static) != 0 {
                return Err(unavailable);
            }
            let own_static = Owned::new(own_static)?;
            let mut information = ptr::null();
            if SecCodeCopySigningInformation(own_static.0, 1 << 1, &mut information) != 0 {
                return Err(unavailable);
            }
            let information = Owned::new(information)?;
            let team = CFDictionaryGetValue(information.0, kSecCodeInfoTeamIdentifier);
            let mut buffer = [0 as c_char; 32];
            if team.is_null() || !CFStringGetCString(team, buffer.as_mut_ptr(), 32, UTF8) {
                return Err(unavailable);
            }
            let team = CStr::from_ptr(buffer.as_ptr())
                .to_str()
                .map_err(|_| unavailable)?;
            if team.len() != 10
                || !team
                    .bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
            {
                return Err(unavailable);
            }
            let text = CString::new(format!("anchor apple generic and identifier \"com.exec.app.exec-notify\" and certificate leaf[subject.OU] = \"{team}\""))
                .map_err(|_| unavailable)?;
            let text = Owned::new(CFStringCreateWithCString(ptr::null(), text.as_ptr(), UTF8))?;
            let mut requirement = ptr::null();
            if SecRequirementCreateWithString(text.0, 0, &mut requirement) != 0 {
                return Err(unavailable);
            }
            Owned::new(requirement)
        }
    }

    pub(super) fn stream(stream: &UnixStream) -> Result<(), NativeNotificationError> {
        let unavailable = NativeNotificationError::Unavailable;
        let mut uid = 0;
        let mut gid = 0;
        let mut pid: libc::pid_t = 0;
        let mut length = std::mem::size_of_val(&pid) as libc::socklen_t;
        // SAFETY: stream owns its live descriptor; correctly typed out buffers
        // and lengths are valid throughout each OS call. 2 is LOCAL_PEERPID.
        unsafe {
            if libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) != 0
                || uid != libc::geteuid()
                || libc::getsockopt(
                    stream.as_raw_fd(),
                    0,
                    2,
                    (&mut pid as *mut libc::pid_t).cast(),
                    &mut length,
                ) != 0
                || length as usize != std::mem::size_of_val(&pid)
                || pid <= 0
            {
                return Err(unavailable);
            }
            let requirement = requirement()?;
            let number = Owned::new(CFNumberCreate(
                ptr::null(),
                3,
                (&pid as *const libc::pid_t).cast(),
            ))?;
            let attributes = Owned::new(CFDictionaryCreateMutable(
                ptr::null(),
                0,
                ptr::null(),
                ptr::null(),
            ))?;
            // Null dictionary callbacks borrow number; its Owned outlives this dictionary.
            CFDictionarySetValue(attributes.0, kSecGuestAttributePid, number.0);
            let mut code = ptr::null();
            if SecCodeCopyGuestWithAttributes(ptr::null(), attributes.0, 0, &mut code) != 0 {
                return Err(unavailable);
            }
            let code = Owned::new(code)?;
            if SecCodeCheckValidity(code.0, 0, requirement.0) != 0 {
                return Err(unavailable);
            }
        }
        Ok(())
    }

    pub(super) fn bundle(path: &Path) -> Result<(), NativeNotificationError> {
        let unavailable = NativeNotificationError::Unavailable;
        let requirement = requirement()?;
        let bytes = path.as_os_str().as_encoded_bytes();
        // SAFETY: path bytes remain borrowed through Create, code/URL refs
        // are retained and released exactly once; no optional pointer is used.
        unsafe {
            let url = Owned::new(CFURLCreateFromFileSystemRepresentation(
                ptr::null(),
                bytes.as_ptr(),
                bytes.len() as isize,
                true,
            ))?;
            let mut code = ptr::null();
            if SecStaticCodeCreateWithPath(url.0, 0, &mut code) != 0 {
                return Err(unavailable);
            }
            let code = Owned::new(code)?;
            if SecStaticCodeCheckValidity(code.0, 0, requirement.0) != 0 {
                return Err(unavailable);
            }
        }
        Ok(())
    }
}

pub(super) fn verify_stream(stream: &UnixStream) -> Result<(), NativeNotificationError> {
    #[cfg(target_os = "macos")]
    {
        mac::stream(stream)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = stream;
        Err(NativeNotificationError::Unavailable)
    }
}

pub(super) fn verify_bundle(path: &Path) -> Result<(), NativeNotificationError> {
    #[cfg(target_os = "macos")]
    {
        mac::bundle(path)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Err(NativeNotificationError::Unavailable)
    }
}
