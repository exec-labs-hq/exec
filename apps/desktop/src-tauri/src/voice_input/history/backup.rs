use std::{io, path::Path, ptr};

use core_foundation::{
    base::TCFType,
    boolean::CFBoolean,
    url::{kCFURLIsExcludedFromBackupKey, CFURLSetResourcePropertyForKey, CFURL},
};

/// Mark the parent directory so its database and transient journals are excluded together.
pub(super) fn exclude(root: &Path) -> io::Result<()> {
    let url =
        CFURL::from_path(root, true).ok_or_else(|| io::Error::other("invalid history URL"))?;
    // The framework owns the key, and the URL and Boolean live through the call.
    let excluded = unsafe {
        CFURLSetResourcePropertyForKey(
            url.as_concrete_TypeRef(),
            kCFURLIsExcludedFromBackupKey,
            CFBoolean::true_value().as_CFTypeRef(),
            ptr::null_mut(),
        )
    };
    if excluded == 0 {
        return Err(io::Error::other("could not exclude history from backups"));
    }
    Ok(())
}
