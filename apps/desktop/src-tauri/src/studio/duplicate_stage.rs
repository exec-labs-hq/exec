//! Native owns the fresh stage and lease; the host never owns cleanup authority.
use std::fs::DirBuilder;
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;

use super::{
    authority::Grant,
    checked_file::{CheckedFile, DirectoryChain, Identity},
    exchange_file::OwnedFile,
    file_io, files,
    host::errors,
    no_replace,
};

const LEASE: &str = ".studio-duplicate-lease";
mod wiring;
use wiring::WiringStage;

pub(crate) struct DuplicateStage {
    directory: PathBuf,
    parent: PathBuf,
    parent_chain: DirectoryChain,
    identity: Identity,
    lease: CheckedFile,
    wiring: Option<WiringStage>,
    pub(crate) token: String,
}

impl DuplicateStage {
    #[cfg(test)]
    pub(crate) fn create(grant: &Grant) -> Result<Self, ServiceError> {
        Self::create_in(grant, files::Root::Saved)
    }

    pub(crate) fn create_in(grant: &Grant, saved_root: files::Root) -> Result<Self, ServiceError> {
        let parent = files::root(grant, saved_root, true)?;
        Self::create_under(parent, |token| {
            WiringStage::create(grant, saved_root, token).map(Some)
        })
    }

    pub(crate) fn create_for_package(parent: PathBuf) -> Result<Self, ServiceError> {
        Self::create_under(parent, |_| Ok(None))
    }

    fn create_under(
        parent: PathBuf,
        wiring: impl FnOnce(&str) -> Result<Option<WiringStage>, ServiceError>,
    ) -> Result<Self, ServiceError> {
        let parent_chain = DirectoryChain::capture(&parent)?;
        let token = uuid::Uuid::new_v4().to_string();
        let directory = parent.join(format!(".studio-duplicate-{token}"));
        let mut builder = DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        parent_chain.verify()?;
        builder
            .create(&directory)
            .map_err(|_| errors::unavailable())?;
        let metadata = directory
            .symlink_metadata()
            .map_err(|_| errors::invalid())?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err(errors::invalid());
        }
        let identity = Identity::of(&metadata)?;
        let result = (|| {
            parent_chain.verify()?;
            set_private_directory(&directory, identity)?;
            file_io::directory(&directory, false)?;
            OwnedFile::create(&directory, Path::new(LEASE), token.as_bytes())?.verify()?;
            let lease = CheckedFile::open(&directory, Path::new(LEASE), 36, Some(36))?;
            if lease.read(36)? != token.as_bytes() {
                return Err(errors::invalid());
            }
            Ok((lease, wiring(&token)?))
        })();
        match result {
            Ok((lease, wiring)) => Ok(Self {
                directory,
                parent,
                parent_chain,
                identity,
                lease,
                wiring,
                token,
            }),
            Err(error) => {
                if parent_chain.verify().is_ok() && same_directory(&directory, identity) {
                    let _ = std::fs::remove_dir_all(&directory);
                }
                Err(error)
            }
        }
    }

    pub(crate) fn directory(&self) -> &Path {
        &self.directory
    }

    pub(crate) fn wiring_directory(&self) -> &Path {
        &self
            .wiring
            .as_ref()
            .expect("only duplicate operations need wiring")
            .directory
    }

    pub(crate) fn verify(&self) -> Result<(), ServiceError> {
        self.parent_chain.verify()?;
        if !same_directory(&self.directory, self.identity) {
            return Err(errors::invalid());
        }
        Ok(())
    }

    /// Cancellation revokes only the exact marker; the stage still retains its owner.
    pub(crate) fn revoke(&self) -> Result<(), ServiceError> {
        self.verify()?;
        match self.lease.path.symlink_metadata() {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(errors::invalid()),
            Ok(_) => self.lease.remove_owned(),
        }
    }

    /// Caller has confirmed completion/exit and repeated account/client/token/deadline checks.
    pub(crate) fn publish(&self, slug: &str) -> Result<PathBuf, ServiceError> {
        files::slug(slug)?;
        let destination = self.publish_content(slug)?;
        if let Some(wiring) = &self.wiring {
            wiring.publish(slug);
        }
        Ok(destination)
    }

    pub(crate) fn publish_package(&self, name: &str) -> Result<PathBuf, ServiceError> {
        let Some(stem) = name.strip_suffix(".exec-motion") else {
            return Err(errors::invalid());
        };
        files::slug(stem)?;
        if self.wiring.is_some() {
            return Err(errors::invalid());
        }
        self.publish_content(name)
    }

    fn publish_content(&self, name: &str) -> Result<PathBuf, ServiceError> {
        self.verify()?;
        if self.lease.read(36)? != self.token.as_bytes() {
            return Err(errors::invalid());
        }
        let destination = self.parent.join(name);
        self.lease.remove_owned()?;
        self.verify()?;
        no_replace::publish(&self.directory, &destination)?;
        self.parent_chain.verify()?;
        if !same_directory(&destination, self.identity) {
            return Err(errors::invalid());
        }
        exec_domain::fs::sync_parent_directory(&self.parent);
        Ok(destination)
    }

    /// Never call while a host request has an unconfirmed outcome.
    pub(crate) fn cleanup_after_settlement(&self) -> Result<(), ServiceError> {
        let content = self.verify().and_then(|_| {
            std::fs::remove_dir_all(&self.directory).map_err(|_| errors::unavailable())
        });
        // Content and wiring have independent ownership; a changed content path grants no exemption.
        let wiring = self.wiring.as_ref().map_or(Ok(()), WiringStage::cleanup);
        content.and(wiring)
    }
}

fn same_directory(path: &Path, identity: Identity) -> bool {
    path.symlink_metadata().is_ok_and(|metadata| {
        metadata.is_dir()
            && !metadata.file_type().is_symlink()
            && Identity::of(&metadata).is_ok_and(|current| current == identity)
    })
}

fn set_private_directory(path: &Path, identity: Identity) -> Result<(), ServiceError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let handle = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(path)
            .map_err(|_| errors::invalid())?;
        let opened = handle.metadata().map_err(|_| errors::invalid())?;
        if !opened.is_dir() || Identity::of(&opened)? != identity {
            return Err(errors::invalid());
        }
        handle
            .set_permissions(std::fs::Permissions::from_mode(0o700))
            .map_err(|_| errors::invalid())?;
        if !same_directory(path, identity) {
            return Err(errors::invalid());
        }
        Ok(())
    }
    #[cfg(not(unix))]
    {
        let _ = (path, identity);
        Err(errors::unavailable())
    }
}

#[cfg(test)]
mod fixture;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod wiring_tests;
