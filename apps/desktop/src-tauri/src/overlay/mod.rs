//! Overlay window management — where the pill sits, how big it is, how it floats.
//!
//! Why: the overlay is the product (report §5); if it lands under the Dock,
//! steals keyboard focus, or animates out of sync with the CSS, the whole
//! "invisible assistant" illusion dies.
//! How it fits: `main.rs` window events / the `resize_for` command →
//! `positioner`/`panel` here → tauri window APIs. Emits no IPC events itself.
//!
//! Plain English: two small parts. The *positioner* is the math that keeps the
//! pill bottom-center on whichever screen the mouse is on, sized per situation.
//! The *panel* part styles the window (frosted glass) and holds the loud
//! placeholder for the "never steal focus" macOS trick we haven't landed yet.

mod panel;
mod positioner;

pub use panel::{resize_overlay, setup_overlay_window};
pub use positioner::position_overlay;
// `size_for` is consumed inside panel.rs today; the re-export stays because it
// IS the module's sizing seam (future callers size companion windows from it),
// so it has no binary consumer yet — hence the scoped allow.
#[allow(unused_imports)]
pub use positioner::size_for;
