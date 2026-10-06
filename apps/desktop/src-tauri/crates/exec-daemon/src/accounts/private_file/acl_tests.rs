use super::{PrivateDirectory, PrivateFileError};
use std::ffi::c_void;
use std::fs::File;
use std::os::fd::AsRawFd;

extern "C" {
    fn acl_init(count: i32) -> *mut c_void;
    fn acl_create_entry(acl: *mut *mut c_void, entry: *mut *mut c_void) -> i32;
    fn acl_set_tag_type(entry: *mut c_void, tag: i32) -> i32;
    fn acl_set_qualifier(entry: *mut c_void, qualifier: *const c_void) -> i32;
    fn acl_set_permset_mask_np(entry: *mut c_void, permissions: u64) -> i32;
    fn acl_set_fd_np(fd: i32, acl: *mut c_void, kind: i32) -> i32;
    fn acl_free(acl: *mut c_void) -> i32;
    fn mbr_gid_to_uuid(group: libc::gid_t, uuid: *mut u8) -> i32;
}

fn grant_group_read(file: &File) {
    let mut group = [0u8; 16];
    let mut acl = unsafe { acl_init(1) };
    assert!(!acl.is_null());
    let mut entry = std::ptr::null_mut();
    unsafe {
        assert_eq!(mbr_gid_to_uuid(libc::getegid(), group.as_mut_ptr()), 0);
        assert_eq!(acl_create_entry(&mut acl, &mut entry), 0);
        assert_eq!(acl_set_tag_type(entry, 1), 0); // ACL_EXTENDED_ALLOW
        assert_eq!(acl_set_qualifier(entry, group.as_ptr().cast()), 0);
        assert_eq!(acl_set_permset_mask_np(entry, 1 << 1), 0); // ACL_READ_DATA
        assert_eq!(acl_set_fd_np(file.as_raw_fd(), acl, 0x100), 0);
        assert_eq!(acl_free(acl), 0);
    }
}

#[test]
fn macos_grant_acls_cannot_bypass_private_file_modes() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let directory = PrivateDirectory::open(&root).unwrap();
    directory
        .write("client.json", b"private-value", 128)
        .unwrap();
    grant_group_read(&File::open(root.join("client.json")).unwrap());

    assert_eq!(
        directory.read("client.json", 128),
        Err(PrivateFileError::Invalid)
    );
    assert_eq!(
        directory.write("client.json", b"next", 128),
        Err(PrivateFileError::Invalid)
    );
    assert_eq!(
        directory.delete("client.json"),
        Err(PrivateFileError::Invalid)
    );
    assert_eq!(
        std::fs::read(root.join("client.json")).unwrap(),
        b"private-value"
    );

    grant_group_read(&File::open(&root).unwrap());
    assert!(matches!(
        PrivateDirectory::open(&root),
        Err(PrivateFileError::Invalid)
    ));
}
