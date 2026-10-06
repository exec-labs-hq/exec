use super::PrivateFileError;
use std::fs::File;

#[cfg(target_os = "macos")]
pub(super) fn validate(file: &File) -> Result<(), PrivateFileError> {
    use std::ffi::c_void;
    use std::os::fd::AsRawFd;
    extern "C" {
        fn acl_get_fd_np(fd: i32, kind: i32) -> *mut c_void;
        fn acl_get_entry(acl: *mut c_void, index: i32, entry: *mut *mut c_void) -> i32;
        fn acl_get_tag_type(entry: *mut c_void, tag: *mut i32) -> i32;
        fn acl_free(acl: *mut c_void) -> i32;
    }
    struct Acl(*mut c_void);
    impl Drop for Acl {
        fn drop(&mut self) {
            unsafe { acl_free(self.0) };
        }
    }
    let pointer = unsafe { acl_get_fd_np(file.as_raw_fd(), 0x100) };
    if pointer.is_null() {
        // On a valid open descriptor Darwin reports an absent ACL as ENOENT.
        return match std::io::Error::last_os_error().raw_os_error() {
            Some(libc::ENOENT) => Ok(()),
            _ => Err(PrivateFileError::Unavailable),
        };
    }
    let acl = Acl(pointer);
    // macOS grant ACLs can override 0600/0700; deny entries only reduce access.
    for index in 0..=128 {
        let mut entry = std::ptr::null_mut();
        let position = if index == 0 { 0 } else { -1 };
        if unsafe { acl_get_entry(acl.0, position, &mut entry) } != 0 {
            return match std::io::Error::last_os_error().raw_os_error() {
                Some(libc::EINVAL) => Ok(()), // No remaining entries.
                _ => Err(PrivateFileError::Unavailable),
            };
        }
        let mut tag = 0;
        if unsafe { acl_get_tag_type(entry, &mut tag) } != 0 {
            return Err(PrivateFileError::Unavailable);
        }
        if tag != 2 {
            // ACL_EXTENDED_DENY
            return Err(PrivateFileError::Invalid);
        }
    }
    Err(PrivateFileError::Invalid)
}

#[cfg(target_os = "linux")]
pub(super) fn validate(_file: &File) -> Result<(), PrivateFileError> {
    // POSIX ACL named-user/group access is bounded by the 0600/0700 group mask.
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub(super) fn validate(_file: &File) -> Result<(), PrivateFileError> {
    Err(PrivateFileError::Unavailable)
}
