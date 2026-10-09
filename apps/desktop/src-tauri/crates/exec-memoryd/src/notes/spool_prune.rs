use super::{content_hash, dir::component, RecoverySpool, Result};
use std::{collections::HashSet, os::fd::AsRawFd};

impl RecoverySpool {
    /// Startup only, after exclusive ownership. Capture/conflict files always survive.
    pub fn prune_unreferenced(&self, stage_operation_ids: &[String]) -> Result<usize> {
        let _guard = self.lock.lock().map_err(|_| super::NoteError::Limit)?;
        self.dir.revalidate()?;
        let retained = stage_operation_ids
            .iter()
            .map(|id| content_hash(id.as_bytes()))
            .collect::<HashSet<_>>();
        let mut removed = 0;
        for key in self.dir.names()? {
            if retained.contains(&key)
                || key.len() != 64
                || !key
                    .bytes()
                    .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
            {
                continue;
            }
            let operation = self.dir.child(&key, false, true)?;
            let names = operation.names()?;
            if names
                .iter()
                .any(|name| !matches!(name.as_str(), "intended" | "preimage"))
            {
                continue;
            }
            for name in &names {
                operation.read(name, 4 * 1024 * 1024)?;
            }
            for name in names {
                operation.unlink(&name)?;
            }
            operation.revalidate()?;
            let name = component(&key)?;
            if unsafe {
                libc::unlinkat(self.dir.file.as_raw_fd(), name.as_ptr(), libc::AT_REMOVEDIR)
            } != 0
            {
                return Err(std::io::Error::last_os_error().into());
            }
            self.dir.sync()?;
            removed += 1;
        }
        Ok(removed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn prune_only_unreferenced_unpublished_owned_payloads() {
        let temp = tempfile::tempdir().unwrap();
        let spool = RecoverySpool::new(temp.path()).unwrap();
        spool
            .prepare("orphan", b"intended", Some(b"preimage"))
            .unwrap();
        spool.prepare("pending", b"pending", None).unwrap();
        let conflict = spool.prepare("conflict", b"intended", None).unwrap();
        spool.mark_conflict(&conflict).unwrap();
        let mut displaced = spool.prepare("displaced", b"intended", None).unwrap();
        spool.capture(&mut displaced, b"human bytes").unwrap();
        assert_eq!(spool.prune_unreferenced(&["pending".into()]).unwrap(), 1);
        assert!(spool.read_intended("orphan").is_err());
        assert_eq!(spool.read_intended("pending").unwrap(), b"pending");
        assert!(spool.read_intended("conflict").is_ok());
        assert_eq!(
            std::fs::read(displaced.displaced_path.unwrap()).unwrap(),
            b"human bytes"
        );
    }
}
