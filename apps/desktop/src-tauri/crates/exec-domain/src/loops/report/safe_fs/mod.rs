#[cfg(unix)]
mod unix;
#[cfg(not(unix))]
mod windows;

#[cfg(unix)]
pub(super) use unix::Dir;
#[cfg(not(unix))]
pub(super) use windows::Dir;
