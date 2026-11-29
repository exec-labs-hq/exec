//! Bounded recursive copies between descriptor-anchored directories.

use std::ffi::{CStr, OsStr};
use std::io::{self, Read};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::Path;

use super::{Directory, MAX_BYTES, MAX_DEPTH, MAX_ENTRIES};

pub(in crate::sandbox) struct CopyBudget {
    bytes: u64,
    entries: usize,
}

impl CopyBudget {
    pub(in crate::sandbox) fn new() -> Self {
        Self {
            bytes: MAX_BYTES,
            entries: MAX_ENTRIES,
        }
    }

    pub(in crate::sandbox) fn copy(
        &mut self,
        source: &Directory,
        destination: &Directory,
        permit_link: bool,
        skip: &dyn Fn(&Path) -> bool,
    ) -> io::Result<()> {
        self.copy_directory(source, destination, Path::new(""), 0, permit_link, skip)
    }

    fn copy_directory(
        &mut self,
        source: &Directory,
        destination: &Directory,
        parent: &Path,
        depth: usize,
        permit_link: bool,
        skip: &dyn Fn(&Path) -> bool,
    ) -> io::Result<()> {
        if depth >= MAX_DEPTH {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut entries = source.entries()?;
        while let Some(name) = entries.next()? {
            self.entries = self
                .entries
                .checked_sub(1)
                .ok_or(io::ErrorKind::InvalidData)?;
            let os_name = OsStr::from_bytes(name.to_bytes());
            let relative = parent.join(os_name);
            if skip(&relative) {
                continue;
            }
            match source.mode(name)? {
                libc::S_IFDIR => self.copy_directory(
                    &source.directory(os_name, false)?,
                    &destination.directory(os_name, true)?,
                    &relative,
                    depth + 1,
                    permit_link,
                    skip,
                )?,
                libc::S_IFREG => self.copy_regular(source, destination, name, os_name)?,
                libc::S_IFLNK if permit_link => source.copy_link(destination, name)?,
                _ => return Err(io::ErrorKind::InvalidData.into()),
            }
        }
        Ok(())
    }

    fn copy_regular(
        &mut self,
        source: &Directory,
        destination: &Directory,
        name: &CStr,
        os_name: &OsStr,
    ) -> io::Result<()> {
        let mut file = source.regular(name)?;
        let metadata = file.metadata()?;
        if metadata.len() > self.bytes {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let permissions = 0o600 | (metadata.mode() & 0o111);
        destination.write_atomic(os_name, permissions as libc::mode_t, |output| {
            let copied = io::copy(&mut (&mut file).take(self.bytes + 1), output)?;
            let after = file.metadata()?;
            if copied != metadata.len()
                || after.len() != metadata.len()
                || after.ctime() != metadata.ctime()
                || after.ctime_nsec() != metadata.ctime_nsec()
            {
                return Err(io::ErrorKind::InvalidData.into());
            }
            self.bytes -= copied;
            Ok(())
        })
    }
}
