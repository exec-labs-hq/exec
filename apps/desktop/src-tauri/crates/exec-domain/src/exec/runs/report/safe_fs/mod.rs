#[cfg(unix)]
mod unix;
#[cfg(not(unix))]
mod windows;

#[cfg(unix)]
pub(in crate::exec::runs) use unix::Dir;
#[cfg(not(unix))]
pub(in crate::exec::runs) use windows::Dir;
