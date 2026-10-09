//! Classifier requests and the numbers that interpret their answers.
//!
//! memoryd never calls the network. It builds a request here, exec-daemon runs it,
//! and memoryd interprets the answer with `thresholds`.

pub mod budget;
pub mod cache;
pub mod confidence;
pub mod gates;
pub mod rubrics;
pub mod thresholds;
