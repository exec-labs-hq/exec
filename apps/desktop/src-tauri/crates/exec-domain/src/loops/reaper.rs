//! Giving Run workspaces back.
//!
//! A workspace is a full checkout of a repository. One belongs to each Loop, so
//! their number is bounded by how many Loops exist rather than by how long they
//! have been running - but a Loop that has stopped being used still holds a
//! checkout, and a deleted one holds it for nothing. Without a stated end they
//! accumulate until a disk fills up, quietly, because the sidebar only ever
//! showed the most recent few per Project. Hiding them was never the same as
//! reclaiming them.
//!
//! The policy is deliberately small and stated in one place:
//!
//! - A workspace whose Loop was deleted is reclaimed as soon as it is safe to:
//!   nothing will ever use it again.
//! - A workspace is reclaimed once its last Run has stopped changing by itself and
//!   it is older than [`RETENTION_MS`], or once its Project already keeps
//!   [`KEEP_PER_PROJECT`] newer ones. A `blocked` Run is included on age only:
//!   it is waiting for a person and its workspace is the evidence they will
//!   want, so it is never evicted merely because newer Runs exist.
//! - A workspace with **anything uncommitted** is never reclaimed. Not modified
//!   files, not untracked files, and not ignored files either - see below. If
//!   somebody or something left content in it, that content outranks the disk
//!   it occupies.
//! - The report must already be **committed and pinned**. Until then the
//!   workspace holds the only copy, and reclaiming it would delete the one
//!   artifact a person is meant to be able to read afterwards.
//! - A **reservation with no directory behind it** is not retention at all: it
//!   is a record that was never true, written before Git ran and left behind by
//!   a preparation that failed in between. It is forgotten as soon as the path
//!   is confirmed absent.
//!
//! ## Ignored files
//!
//! `git status --porcelain` says nothing about ignored files, so a workspace
//! can look pristine while holding a `.env`, a build directory, or a rendered
//! video. This asks with `--ignored=matching` and keeps the workspace if
//! anything at all is there. The asymmetry is deliberate: over-retention costs
//! disk, which a person can see and act on, and over-deletion costs work that
//! cannot be recovered. A garbage collector that guesses is a garbage collector
//! that eventually deletes the wrong thing.
//!
//! ## Branches
//!
//! A branch per Run would accumulate in the person's branch list forever. The
//! report commit is pinned on `refs/exec/loop-reports/<run>` when it is made,
//! so the branch is not what keeps the report alive, and reclaiming a workspace
//! deletes the Run's branch - but only when the branch points at exactly the
//! pinned commit. If anything else was committed on it, the branch stays and
//! nothing is lost.
//!
//! The pins are bounded by an invariant rather than by a count: a pin never
//! outlives the Run row that points at it. After a reclaim, pins in that
//! repository whose Run no longer exists are removed, so the refs Exec leaves
//! behind can never exceed the Runs it recorded. Removing a pin whose row still
//! exists would destroy a report, so the question is always asked of the rows.
//!
//! Everything here is bounded per pass, runs off the UI thread, and never holds
//! a transaction across a Git command or a filesystem call.

mod pass;
mod pins;
mod workspace;

pub use pass::pass;

#[cfg(test)]
mod tests;
