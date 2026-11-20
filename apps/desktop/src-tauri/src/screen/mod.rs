//! Looking at the screen for a lesson, as text and one bounded, masked picture.
//!
//! ```text
//!   screen_read -> display under the pointer -> capture (ScreenCaptureKit, Exec's windows left out)
//!               -> words (Vision, on this computer) + names (accessibility) -> reading -> agent
//! ```
//!
//! Agents get text and fractions plus one bounded picture of the same display, in which every
//! known password field is painted over before the picture is encoded. Nothing is written to disk.

pub mod display_rect;
pub mod guard;
pub mod ink;
pub mod picture;
pub mod reading;

#[cfg(target_os = "macos")]
pub(crate) mod ax;
#[cfg(target_os = "macos")]
pub(crate) mod capture;
#[cfg(target_os = "macos")]
pub mod display;
#[cfg(target_os = "macos")]
mod ocr;
#[cfg(target_os = "macos")]
pub mod read;
#[cfg(target_os = "macos")]
mod render;
#[cfg(target_os = "macos")]
pub(crate) mod windows;
