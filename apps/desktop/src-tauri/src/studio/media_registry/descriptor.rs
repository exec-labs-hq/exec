use super::*;

impl CachedMedia {
    pub(crate) fn size(&self) -> u64 {
        self.stamp.length
    }

    pub(crate) fn check(&self) -> Result<(), ServiceError> {
        if self.revision.load(Ordering::Acquire) != self.admitted_revision {
            return Err(errors::unavailable());
        }
        let owner = self.owner.upgrade().ok_or_else(errors::invalid)?;
        if Key::admit(&owner, &self.key.hash, &self.key.ext)? != self.key {
            return Err(errors::invalid());
        }
        self.parents.verify()?;
        file_io::verify_handle(&self.file, &self.path, &self.metadata)?;
        if Stamp::of(&self.file.metadata().map_err(|_| errors::invalid())?)? != self.stamp
            || Stamp::of(
                &self
                    .path
                    .symlink_metadata()
                    .map_err(|_| errors::invalid())?,
            )? != self.stamp
        {
            return Err(errors::invalid());
        }
        if self.revision.load(Ordering::Acquire) != self.admitted_revision {
            return Err(errors::unavailable());
        }
        Ok(())
    }

    pub(crate) fn read(&self, offset: u64, length: usize) -> Result<Vec<u8>, ServiceError> {
        self.check()?;
        if length > 8 * 1024 * 1024 || offset > self.size() {
            return Err(errors::too_large());
        }
        let available = (self.size() - offset).min(length as u64) as usize;
        let mut bytes = vec![0_u8; available];
        read_exact_at(&self.file, &mut bytes, offset).map_err(|_| errors::invalid())?;
        self.check()?;
        Ok(bytes)
    }

    pub(crate) fn read_all(&self) -> Result<Vec<u8>, ServiceError> {
        self.check()?;
        let total = self.size();
        if total == 0 || total > MAX_FILE_BYTES as u64 {
            return Err(errors::too_large());
        }
        let mut bytes = vec![0_u8; total as usize];
        read_exact_at(&self.file, &mut bytes, 0).map_err(|_| errors::invalid())?;
        self.check()?;
        Ok(bytes)
    }
}

impl Stamp {
    pub(super) fn of(metadata: &Metadata) -> Result<Self, ServiceError> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            Ok(Self {
                device: metadata.dev(),
                inode: metadata.ino(),
                length: metadata.len(),
                modified: (metadata.mtime(), metadata.mtime_nsec()),
                changed: (metadata.ctime(), metadata.ctime_nsec()),
            })
        }
        #[cfg(not(unix))]
        {
            let _ = metadata;
            Err(errors::unavailable())
        }
    }
}

// Positional range helper copied from doc/capability.rs.
#[cfg(unix)]
pub(super) fn read_exact_at(file: &File, buffer: &mut [u8], offset: u64) -> std::io::Result<()> {
    use std::os::unix::fs::FileExt;
    file.read_exact_at(buffer, offset)
}

#[cfg(windows)]
pub(super) fn read_exact_at(file: &File, buffer: &mut [u8], offset: u64) -> std::io::Result<()> {
    use std::os::windows::fs::FileExt;
    let mut filled = 0;
    while filled < buffer.len() {
        match file.seek_read(&mut buffer[filled..], offset + filled as u64) {
            Ok(0) => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "short read",
                ))
            }
            Ok(count) => filled += count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
    Ok(())
}
