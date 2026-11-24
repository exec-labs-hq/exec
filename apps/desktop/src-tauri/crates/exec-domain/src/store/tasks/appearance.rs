use serde::{Deserialize, Serialize};

/// Frozen fallback pool. Adding a selectable preset must not recolor existing bots.
const DEFAULTS_V1: &[&str] = &[
    "teal", "coral", "violet", "blue", "amber", "rose", "slate", "mint",
];
/// Explicit choices may grow independently of the frozen default pool.
/// A choice is either one of these single-word presets or a `<shape>-<color>` pair. The lists below
/// mirror `entities/harness/model/personal-appearance.ts` in the desktop UI.
const PRESETS: &[&str] = &[
    "teal", "coral", "violet", "blue", "amber", "rose", "slate", "mint",
];
const SHAPES: &[&str] = &[
    "octagon",
    "wedge",
    "hex",
    "kite",
    "notch",
    "pennant",
    "flag",
    "gem",
    "pill",
    "dome",
    "ears",
    "tab",
    "shield",
    "arch",
    "squircle",
    "scoop",
    "trapezoid",
    "snip",
];
const COLORS: &[&str] = &[
    "coral", "amber", "mint", "teal", "sky", "blue", "violet", "rose", "plum", "brown", "slate",
    "graphite",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalAppearance {
    pub preset: String,
    pub is_default: bool,
}

pub fn valid_preset(value: &str) -> bool {
    PRESETS.contains(&value)
        || value
            .split_once('-')
            .is_some_and(|(shape, color)| SHAPES.contains(&shape) && COLORS.contains(&color))
}

pub fn effective_appearance(id: &str, stored: Option<&str>) -> PersonalAppearance {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in id.as_bytes() {
        hash = (hash ^ u64::from(*byte)).wrapping_mul(0x100_0000_01b3);
    }
    PersonalAppearance {
        preset: match stored {
            Some(value) if valid_preset(value) => value,
            Some(_) => "slate",
            None => DEFAULTS_V1[(hash % DEFAULTS_V1.len() as u64) as usize],
        }
        .to_owned(),
        is_default: stored.is_none(),
    }
}

/// An omitted appearance leaves it alone; null resets to the derived default.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum AppearancePatch {
    #[default]
    Unchanged,
    Reset,
    Set(String),
}

impl<'de> Deserialize<'de> for AppearancePatch {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(match Option::<String>::deserialize(deserializer)? {
            Some(value) => Self::Set(value),
            None => Self::Reset,
        })
    }
}
