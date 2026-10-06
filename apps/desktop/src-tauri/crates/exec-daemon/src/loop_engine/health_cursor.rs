//! Existing-index keyset paging resets on every account epoch and wraps after the last page.
use exec_domain::auth_session::AccountLease;
use exec_domain::store::loops::RunHealthCursor;
#[derive(Default)]
pub(super) struct HealthCursor {
    account: Option<AccountLease>,
    after: Option<RunHealthCursor>,
}
impl HealthCursor {
    pub(super) fn begin(&mut self, account: &AccountLease) -> Option<RunHealthCursor> {
        if self.account.as_ref() != Some(account) {
            self.account = Some(account.clone());
            self.after = None;
        }
        self.after.clone()
    }
    pub(super) fn advance(
        &mut self,
        account: &AccountLease,
        last: Option<RunHealthCursor>,
        last_page: bool,
    ) {
        if self.account.as_ref() == Some(account) {
            self.after = if last_page { None } else { last };
        }
    }
    pub(super) fn reset(&mut self) {
        self.account = None;
        self.after = None;
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_new_epoch_resets_paging_even_for_the_same_user() {
        let mut cursor = HealthCursor::default();
        let account = AccountLease {
            user_id: "user".into(),
            epoch: 1,
        };
        assert_eq!(cursor.begin(&account), None);
        cursor.advance(
            &account,
            Some(RunHealthCursor {
                repository_id: "repo".into(),
                updated_at_ms: 20,
                rowid: 20,
            }),
            false,
        );
        assert_eq!(
            cursor.begin(&account),
            Some(RunHealthCursor {
                repository_id: "repo".into(),
                updated_at_ms: 20,
                rowid: 20
            })
        );
        let next = AccountLease {
            epoch: 2,
            ..account
        };
        assert_eq!(cursor.begin(&next), None);
        cursor.advance(
            &next,
            Some(RunHealthCursor {
                repository_id: "repo".into(),
                updated_at_ms: 40,
                rowid: 40,
            }),
            true,
        );
        assert_eq!(cursor.begin(&next), None);
    }
}
