/// The observable states a terminal worker's output can positively prove.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Activity {
    Working,
    WaitingInput,
    Idle,
}

impl Activity {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Working => "working",
            Self::WaitingInput => "waiting_input",
            Self::Idle => "idle",
        }
    }
}

/// What kind of prompt a terminal worker is waiting at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PromptKind {
    Composer,
    Permission,
    Unknown,
}

impl PromptKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Composer => "composer",
            Self::Permission => "permission",
            Self::Unknown => "unknown",
        }
    }
}

/// A bounded tail of recent terminal output, kept for classification.
///
/// A terminal screen is destructive and redraws itself, so only the recent tail
/// carries meaning. Holding a small, capped window keeps classification cheap
/// and never lets an agent's scrollback grow this buffer without bound.
#[derive(Debug, Default)]
pub struct ScreenTail {
    buffer: String,
}

impl ScreenTail {
    pub const MAX_BYTES: usize = 8 * 1024;

    pub fn push(&mut self, chunk: &str) {
        self.buffer.push_str(chunk);
        if self.buffer.len() > Self::MAX_BYTES {
            // Trim from the front on a char boundary; the tail is what matters.
            let overflow = self.buffer.len() - Self::MAX_BYTES;
            let mut cut = overflow;
            while cut < self.buffer.len() && !self.buffer.is_char_boundary(cut) {
                cut += 1;
            }
            self.buffer.drain(..cut);
        }
    }

    pub fn view(&self) -> &str {
        &self.buffer
    }
}
