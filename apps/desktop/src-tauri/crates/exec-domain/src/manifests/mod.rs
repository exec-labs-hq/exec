//! Bounded Artifact and Canvas manifest contracts shared by the desktop shell stores and the
//! read-only Task resource discovery, so every reader accepts and rejects the same manifests.

pub mod artifact;
pub mod canvas;
pub mod explanation;
mod explanation_bounds;
pub mod explanation_validate;

#[cfg(test)]
mod artifact_kind_tests;
#[cfg(test)]
mod canvas_tests;
#[cfg(test)]
mod explanation_tests;
