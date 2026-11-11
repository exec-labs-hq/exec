//! Board script (`board.json`) of an Explanation: the lesson an agent draws while Exec speaks.
//!
//! A lesson is an ordered list of steps. Each step has one sentence to say and drawing
//! operations that animate in while it is spoken. Coordinates are normalized to the step's
//! anchor (a captured screen frame, or the board), so a script never depends on a display.
//!
//! This module is the contract: the types and every bound. `explanation_validate` enforces it
//! on write so no renderer ever sees an unchecked script. Macros (`square_on_segment` and the
//! rest) carry intent only. The renderer computes their geometry.
use serde::Deserialize;

pub const BOARD_FILE: &str = "board.json";
pub const BOARD_SCHEMA: u32 = 1;

pub const MAX_BOARD_BYTES: usize = 256 * 1024;
pub const MAX_STEPS: usize = 40;
pub const MAX_OPS_PER_STEP: usize = 24;
pub const MAX_SAY_CHARS: usize = 400;
pub const MAX_LABEL_CHARS: usize = 40;
pub const MAX_TEXT_CHARS: usize = 120;
pub const MAX_POINTS: usize = 64;
pub const MIN_OP_MS: u32 = 100;
pub const MAX_OP_MS: u32 = 4000;
/// Step and operation ids: `[a-z0-9-]`, one to this many characters.
pub const MAX_ID_CHARS: usize = 48;
pub const MAX_FRAME_ID_CHARS: usize = 64;

/// A position as `[x, y]`, each in `0..=1`, y growing downward.
pub type Point = [f64; 2];
/// A box as `[x, y, width, height]`, inside `0..=1`.
pub type Rect = [f64; 4];

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardScript {
    pub schema: u32,
    pub steps: Vec<BoardStep>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardStep {
    pub id: String,
    pub say: String,
    pub anchor: Anchor,
    pub ops: Vec<BoardOp>,
    #[serde(default)]
    pub expect: Option<Expect>,
    #[serde(default)]
    pub clear: ClearPolicy,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Anchor {
    /// The explanation's own canvas.
    Board,
    /// One captured screen frame, by the id `screen_read` returned.
    Frame {
        #[serde(rename = "frameId")]
        frame_id: String,
    },
}

/// What the person is expected to do before the lesson advances. Only meaningful on a frame.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Expect {
    pub click: ClickExpect,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClickExpect {
    pub rect: Rect,
}

/// When this step's marks leave the screen.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClearPolicy {
    /// With the next step.
    Step,
    /// When the whole lesson ends.
    #[default]
    End,
    /// They stay until erased.
    Keep,
}

/// Which side of the `from` to `to` direction a macro draws on, as seen on screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Side {
    Left,
    Right,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct BoardOp {
    /// Names this mark so a later `erase` can remove it.
    #[serde(default)]
    pub id: Option<String>,
    /// Where in the spoken sentence the mark starts, as a fraction `0..=1`.
    #[serde(default)]
    pub cue: Option<f64>,
    /// How long the mark takes to draw, in milliseconds.
    #[serde(default, rename = "durMs")]
    pub dur_ms: Option<u32>,
    #[serde(flatten)]
    pub kind: OpKind,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum OpKind {
    Line {
        from: Point,
        to: Point,
    },
    Arrow {
        from: Point,
        to: Point,
    },
    Trace {
        from: Point,
        to: Point,
    },
    Polyline {
        points: Vec<Point>,
    },
    Polygon {
        points: Vec<Point>,
    },
    Rect {
        rect: Rect,
    },
    Ellipse {
        rect: Rect,
    },
    Path {
        points: Vec<Point>,
    },
    Text {
        at: Point,
        text: String,
    },
    Label {
        at: Point,
        text: String,
    },
    Pointer {
        at: Point,
        label: Option<String>,
    },
    Highlight {
        rect: Rect,
    },
    Ring {
        rect: Rect,
    },
    Erase {
        target: String,
    },
    Clear,
    SquareOnSegment {
        from: Point,
        to: Point,
        side: Side,
        label: Option<String>,
    },
    AngleArc {
        vertex: Point,
        from: Point,
        to: Point,
        label: Option<String>,
    },
    RightAngle {
        vertex: Point,
        from: Point,
        to: Point,
    },
    Brace {
        from: Point,
        to: Point,
        label: Option<String>,
    },
    Underline {
        from: Point,
        to: Point,
    },
    Dimension {
        from: Point,
        to: Point,
        label: String,
    },
}
