/// A checked project location. Drafts stay private to the worktree owner.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Root {
    Saved,
    Drafts,
    EditorSaved,
    EditorDrafts,
}

impl Root {
    pub(crate) fn from_draft_flag(draft: Option<bool>) -> Self {
        if draft == Some(true) {
            Self::Drafts
        } else {
            Self::Saved
        }
    }

    pub(crate) fn is_draft(self) -> bool {
        matches!(self, Self::Drafts | Self::EditorDrafts)
    }

    pub(crate) fn is_editor(self) -> bool {
        matches!(self, Self::EditorSaved | Self::EditorDrafts)
    }

    pub(crate) fn editor(self) -> Self {
        if self.is_draft() {
            Self::EditorDrafts
        } else {
            Self::EditorSaved
        }
    }

    pub(crate) fn canvas(self) -> Self {
        if self.is_draft() {
            Self::Drafts
        } else {
            Self::Saved
        }
    }

    pub(super) fn content(self) -> &'static str {
        if self.is_editor() {
            "editor"
        } else {
            "canvases"
        }
    }

    pub(super) fn wiring(self) -> &'static str {
        if self.is_editor() {
            "editor"
        } else {
            "design"
        }
    }

    pub(super) fn label(self) -> &'static str {
        match self {
            Self::Saved | Self::EditorSaved => self.content(),
            Self::Drafts => "drafts",
            Self::EditorDrafts => "drafts/editor",
        }
    }
}
