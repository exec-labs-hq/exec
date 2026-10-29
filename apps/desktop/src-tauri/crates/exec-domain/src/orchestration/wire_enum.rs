//! One declaration for an enum that crosses a text boundary.
//!
//! A database column or a JSON field holds a fixed set of strings. Declaring
//! each variant once, next to its string, keeps the Rust enum, the serde name,
//! and the text a CHECK constraint accepts from drifting apart.

/// Declare an enum whose variants map one to one onto fixed strings.
///
/// Generates `ALL`, `as_str`, and `parse`, and derives serde with the same
/// names, so there is exactly one spelling of every variant.
macro_rules! wire_enum {
    (
        $(#[$meta:meta])*
        $vis:vis enum $name:ident { $($(#[$variant_meta:meta])* $variant:ident = $text:literal,)+ }
    ) => {
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
        $vis enum $name {
            $($(#[$variant_meta])* #[serde(rename = $text)] $variant,)+
        }

        impl $name {
            /// Every variant, in declaration order.
            pub const ALL: &'static [Self] = &[$(Self::$variant,)+];

            /// The stored and serialized text of this variant.
            pub const fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $text,)+
                }
            }

            /// The variant whose text is `value`, or `None` for text no variant owns.
            pub fn parse(value: &str) -> Option<Self> {
                match value {
                    $($text => Some(Self::$variant),)+
                    _ => None,
                }
            }
        }
    };
}

pub(crate) use wire_enum;
