//! Closed command grammar. No command accepts a free-form operation name.

mod delegate;

pub use delegate::{parse, DelegateCommand};
