//! Search and ranking modules for authoritative memory notes.

mod fts;
pub mod lexical;
pub mod metadata;
pub mod normalize;
pub mod plan;
pub mod rank;
mod read_results;
pub mod searcher;
pub mod snippets;

pub use searcher::execute_search;
