//! Lazy derive worker, storage layout, failure markers, and byte-capped cache eviction.
pub mod evict;
pub mod helper_runner;
pub mod lazy;
pub mod queue;
pub mod store;

#[cfg(test)]
mod evict_tests;
#[cfg(test)]
mod security_tests;
#[cfg(test)]
mod tests;

#[allow(unused_imports)]
pub use evict::{
    cache_cap_from_mb, evict_to_cap, DeriveCacheLedger, EvictReport, DEFAULT_CACHE_CAP_BYTES,
    DEFAULT_CACHE_CAP_MB,
};
#[allow(unused_imports)]
pub use helper_runner::HelperDeriveRunner;
#[allow(unused_imports)]
pub use lazy::LazyDeriveWorker;
#[allow(unused_imports)]
pub use queue::{
    DeriveEvent, DeriveJob, DeriveRunError, DeriveRunner, DeriveWorker, LiveHashesCallback,
};
#[allow(unused_imports)]
pub use store::{
    allowed_derived_mime, derived_root, failed_marker_path, is_known_derived_file, needs_proxy,
    recipe_output_path, recipe_sibling_paths, recipe_status, recipes_for_media, status_for_hash,
    write_atomic_file, write_failed_marker, DeriveRecipe, DeriveState, HashDeriveStatus,
    ProbeFacts,
};
