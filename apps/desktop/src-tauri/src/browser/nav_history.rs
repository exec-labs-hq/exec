//! Back/forward bookkeeping for one browser tab.
//!
//! The child webview exposes no portable "can I go forward?" query, so the
//! shell keeps the visited sequence itself and answers from a cursor. This is
//! pure state with no Tauri or OS dependency, which is exactly why it is a
//! separate module: it is unit tested in isolation, and the webview layer only
//! orchestrates it.

/// The visited sequence for one tab and where in it we currently sit.
#[derive(Debug, Default)]
struct NavHistory {
    entries: Vec<String>,
    cursor: usize,
}

impl NavHistory {
    fn current(&self) -> Option<&str> {
        self.entries.get(self.cursor).map(String::as_str)
    }

    fn can_go_back(&self) -> bool {
        !self.entries.is_empty() && self.cursor > 0
    }

    fn can_go_forward(&self) -> bool {
        !self.entries.is_empty() && self.cursor + 1 < self.entries.len()
    }

    /// Record arriving at `url` through a fresh navigation.
    ///
    /// Branching from the middle of history discards the forward entries, the
    /// same way every browser drops its forward stack once you follow a new
    /// link. A repeat of the current address (a reload, or a redirect that
    /// lands where we already are) changes nothing.
    fn visit(&mut self, url: &str) {
        if self.current() == Some(url) {
            return;
        }
        if !self.entries.is_empty() {
            self.entries.truncate(self.cursor + 1);
        }
        self.entries.push(url.to_owned());
        self.cursor = self.entries.len() - 1;
    }

    fn go_back(&mut self) {
        if self.can_go_back() {
            self.cursor -= 1;
        }
    }

    fn go_forward(&mut self) {
        if self.can_go_forward() {
            self.cursor += 1;
        }
    }
}

/// A back/forward move the shell has asked for but the webview has not yet
/// confirmed. It lets the navigation callback tell an ordinary link click
/// (which pushes history) apart from a programmatic back/forward (which only
/// moves the cursor).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PendingMove {
    Back,
    Forward,
}

/// Longest page title kept; a tab label shows far less.
const MAX_TITLE_CHARS: usize = 300;

/// The navigation model for one browser tab: its history plus any in-flight
/// programmatic move, and what the tab strip shows (page title, loading).
#[derive(Debug, Default)]
pub struct TabNav {
    history: NavHistory,
    pending: Option<PendingMove>,
    title: String,
    loading: bool,
    /// The profile the page opened with. A page keeps it until reopened.
    profile_id: String,
}

impl TabNav {
    /// The address currently shown, if the tab has navigated at all.
    pub fn current(&self) -> Option<&str> {
        self.history.current()
    }

    pub fn can_go_back(&self) -> bool {
        self.history.can_go_back()
    }

    /// The page's title; empty until the page sets one.
    pub fn title(&self) -> &str {
        &self.title
    }

    pub fn set_title(&mut self, title: &str) {
        self.title = title.trim().chars().take(MAX_TITLE_CHARS).collect();
    }

    pub fn profile_id(&self) -> &str {
        &self.profile_id
    }

    pub fn set_profile_id(&mut self, profile_id: &str) {
        profile_id.clone_into(&mut self.profile_id);
    }

    pub fn loading(&self) -> bool {
        self.loading
    }

    pub fn set_loading(&mut self, loading: bool) {
        self.loading = loading;
    }

    pub fn can_go_forward(&self) -> bool {
        self.history.can_go_forward()
    }

    /// Arm a back move. Returns whether there was anywhere to go, so the caller
    /// only asks the webview to move when the move is real.
    pub fn begin_back(&mut self) -> bool {
        if !self.history.can_go_back() {
            return false;
        }
        self.pending = Some(PendingMove::Back);
        true
    }

    /// Arm a forward move. Returns whether there was anywhere to go.
    pub fn begin_forward(&mut self) -> bool {
        if !self.history.can_go_forward() {
            return false;
        }
        self.pending = Some(PendingMove::Forward);
        true
    }

    /// Reconcile the model with a navigation the webview just reported. A move
    /// the shell armed consumes the arming and only shifts the cursor; anything
    /// else is a fresh visit.
    pub fn on_navigated(&mut self, url: &str) {
        match self.pending.take() {
            Some(PendingMove::Back) => self.history.go_back(),
            Some(PendingMove::Forward) => self.history.go_forward(),
            None => self.history.visit(url),
        }
        // A new page: the old title must not label it until it sets its own.
        self.title.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_page_drops_the_old_title_and_titles_are_bounded() {
        let mut tab = TabNav::default();
        tab.on_navigated("https://a.com/");
        tab.set_title("  A page  ");
        assert_eq!(tab.title(), "A page");
        tab.on_navigated("https://b.com/");
        assert_eq!(tab.title(), "");
        tab.set_title(&"x".repeat(1000));
        assert_eq!(tab.title().chars().count(), MAX_TITLE_CHARS);
    }

    #[test]
    fn a_page_keeps_the_profile_it_opened_with_as_it_navigates() {
        let mut tab = TabNav::default();
        tab.set_profile_id("default");
        tab.on_navigated("https://a.com/");
        tab.on_navigated("https://b.com/");
        assert_eq!(tab.profile_id(), "default");
    }

    #[test]
    fn a_fresh_tab_can_go_nowhere() {
        let nav = TabNav::default();
        assert_eq!(nav.current(), None);
        assert!(!nav.can_go_back());
        assert!(!nav.can_go_forward());
    }

    #[test]
    fn visiting_pages_enables_back_only() {
        let mut nav = TabNav::default();
        nav.on_navigated("https://a.test/");
        nav.on_navigated("https://b.test/");
        assert_eq!(nav.current(), Some("https://b.test/"));
        assert!(nav.can_go_back());
        assert!(!nav.can_go_forward());
    }

    #[test]
    fn back_then_forward_walks_the_same_entries() {
        let mut nav = TabNav::default();
        nav.on_navigated("https://a.test/");
        nav.on_navigated("https://b.test/");

        assert!(nav.begin_back());
        nav.on_navigated("https://a.test/");
        assert_eq!(nav.current(), Some("https://a.test/"));
        assert!(!nav.can_go_back());
        assert!(nav.can_go_forward());

        assert!(nav.begin_forward());
        nav.on_navigated("https://b.test/");
        assert_eq!(nav.current(), Some("https://b.test/"));
        assert!(nav.can_go_back());
        assert!(!nav.can_go_forward());
    }

    #[test]
    fn branching_after_back_discards_the_forward_stack() {
        let mut nav = TabNav::default();
        nav.on_navigated("https://a.test/");
        nav.on_navigated("https://b.test/");
        assert!(nav.begin_back());
        nav.on_navigated("https://a.test/");

        // A new link from A replaces B and the forward stack is gone.
        nav.on_navigated("https://c.test/");
        assert_eq!(nav.current(), Some("https://c.test/"));
        assert!(nav.can_go_back());
        assert!(!nav.can_go_forward());
    }

    #[test]
    fn reloading_the_same_address_is_not_a_new_entry() {
        let mut nav = TabNav::default();
        nav.on_navigated("https://a.test/");
        nav.on_navigated("https://a.test/");
        assert!(!nav.can_go_back());
        assert_eq!(nav.current(), Some("https://a.test/"));
    }

    #[test]
    fn arming_a_move_that_cannot_happen_is_refused() {
        let mut nav = TabNav::default();
        nav.on_navigated("https://a.test/");
        assert!(!nav.begin_back());
        assert!(!nav.begin_forward());
    }
}
