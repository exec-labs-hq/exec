//! Search and ranking modules for memory FTS5.

pub mod agent;
pub mod metadata;
pub mod normalize;
pub mod plan;
pub mod query;
pub mod rank;
pub mod recent;
pub mod rerank;
pub mod searcher;
pub mod snippets;

#[cfg(test)]
mod rerank_tests;

pub use searcher::execute_search;
