//! Correlated handoff state. No window or authentication APIs are used here.
use super::ownership::Owner;
use tokio::sync::oneshot;

#[derive(Default)]
pub(super) struct Navigation {
    owner: Option<Owner>,
    next_id: u64,
    pending: Option<(u64, Owner, oneshot::Sender<()>)>,
}
impl Navigation {
    pub fn bind(&mut self, owner: Owner) {
        self.pending = None;
        self.owner = Some(owner);
    }
    pub fn invalidate(&mut self) {
        self.pending = None;
        self.owner = None;
    }
    pub fn owner(&self) -> Option<Owner> {
        self.owner.clone()
    }
    pub fn handoff(&mut self) -> Option<(u64, oneshot::Receiver<()>)> {
        let owner = self.owner.clone()?;
        self.next_id = self.next_id.wrapping_add(1);
        let (sender, receiver) = oneshot::channel();
        self.pending = Some((self.next_id, owner, sender));
        Some((self.next_id, receiver))
    }
    pub fn complete(&mut self, id: u64, owner: &Owner) -> bool {
        if !self.pending.as_ref().is_some_and(|(pending, captured, _)| {
            *pending == id && captured == owner && self.owner.as_ref() == Some(owner)
        }) {
            return false;
        }
        self.pending
            .take()
            .is_some_and(|(_, _, sender)| sender.send(()).is_ok())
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
    fn only_the_current_owner_and_correlated_ack_complete_handoff() {
        let mut nav = Navigation::default();
        nav.bind(owner(1));
        let (id, mut receiver) = nav.handoff().unwrap();
        assert!(!nav.complete(id + 1, &owner(1)));
        assert!(!nav.complete(id, &owner(2)));
        assert!(receiver.try_recv().is_err());
        assert!(nav.complete(id, &owner(1)));
        assert!(receiver.try_recv().is_ok());
        assert!(!nav.complete(id, &owner(1)));
    }
    #[test]
    fn a_replacement_lesson_cancels_the_old_handoff() {
        let mut nav = Navigation::default();
        nav.bind(owner(1));
        let (id, mut receiver) = nav.handoff().unwrap();
        nav.bind(owner(2));
        assert!(!nav.complete(id, &owner(1)));
        assert!(receiver.try_recv().is_err());
    }
}
