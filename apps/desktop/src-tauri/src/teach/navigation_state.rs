//! Which account and conversation a lesson belongs to, and the lesson kept for it. No window or authentication APIs are used here.
use super::ownership::Owner;
use super::save::SavedLesson;

#[derive(Default)]
pub(super) struct Navigation {
    owner: Option<Owner>,
    /// The lesson last kept, by the grant that taught it, until its chat takes it.
    lesson: Option<(String, SavedLesson)>,
}
impl Navigation {
    pub fn bind(&mut self, owner: Owner) {
        self.owner = Some(owner);
    }
    pub fn invalidate(&mut self) {
        self.owner = None;
        self.lesson = None;
    }
    pub fn remember_lesson(&mut self, owner: &Owner, grant_key: &str, lesson: SavedLesson) -> bool {
        if self.owner.as_ref() != Some(owner) {
            return false;
        }
        self.lesson = Some((grant_key.to_owned(), lesson));
        true
    }
    /// The lesson kept for `grant_key`, once: the chat that shows it takes it.
    pub fn take_lesson(&mut self, grant_key: &str) -> Option<SavedLesson> {
        if self.lesson.as_ref()?.0 != grant_key {
            return None;
        }
        self.lesson.take().map(|(_, lesson)| lesson)
    }
    pub fn owner(&self) -> Option<Owner> {
        self.owner.clone()
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn owner(epoch: u64) -> Owner {
        Owner {
            user_id: "user".into(),
            epoch,
            grant_key: "voice-lesson:one".into(),
            conversation_id: Some("conversation".into()),
        }
    }
    #[test]
    fn a_save_started_before_invalidate_cannot_restore_its_lesson() {
        let mut nav = Navigation::default();
        nav.bind(owner(1));
        let captured = nav.owner().unwrap();
        let saved = SavedLesson::sample("old-account-artifact");
        nav.invalidate();
        assert!(!nav.remember_lesson(&captured, "conversation", saved));
        assert!(nav.take_lesson("conversation").is_none());
        nav.bind(owner(2));
        assert!(!nav.remember_lesson(&captured, "conversation", SavedLesson::sample("old")));
        assert!(nav.take_lesson("conversation").is_none());
    }
    #[test]
    fn a_kept_lesson_is_taken_once_and_only_by_its_own_chat() {
        let mut nav = Navigation::default();
        let captured = owner(1);
        nav.bind(captured.clone());
        assert!(nav.remember_lesson(&captured, "conversation", SavedLesson::sample("a1")));
        assert!(nav.take_lesson("another").is_none());
        let taken = nav.take_lesson("conversation").expect("its chat takes it");
        assert_eq!(taken.reference()["artifactId"], "a1");
        assert!(nav.take_lesson("conversation").is_none(), "taken once");
        assert!(nav.remember_lesson(&captured, "conversation", SavedLesson::sample("a2")));
        nav.invalidate();
        assert!(
            nav.take_lesson("conversation").is_none(),
            "signing out forgets it"
        );
    }
}
