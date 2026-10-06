use super::{AuthService, Ordering};

pub(super) enum ClearRequest {
    Mirror {
        epoch: u64,
        expected_user_id: Option<String>,
    },
    BeginLogout,
    FinishLogout {
        epoch: u64,
    },
}

pub(super) fn admits(service: &AuthService, request: &ClearRequest) -> bool {
    match request {
        ClearRequest::Mirror {
            epoch,
            expected_user_id,
        } => {
            let current = service.current_user_id();
            !service.logout_pending.load(Ordering::Acquire)
                && service.transition_epoch() == *epoch
                && (current.is_none() || current == *expected_user_id)
        }
        ClearRequest::FinishLogout { epoch } => {
            service.logout_pending.load(Ordering::Acquire) && service.transition_epoch() == *epoch
        }
        ClearRequest::BeginLogout => true,
    }
}

pub(super) fn complete_clear(
    service: &AuthService,
    request: &ClearRequest,
    was_signed_in: bool,
    successful: bool,
) -> bool {
    match request {
        ClearRequest::BeginLogout => {
            service.logout_pending.store(true, Ordering::Release);
            false
        }
        ClearRequest::FinishLogout { .. } if !successful => false,
        ClearRequest::FinishLogout { .. } => {
            service.logout_pending.swap(false, Ordering::AcqRel) || was_signed_in
        }
        ClearRequest::Mirror { .. } => was_signed_in,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn duplicate_logout_finish_cannot_clear_a_later_login() {
        let service = AuthService::new();
        assert!(!admits(
            &service,
            &ClearRequest::FinishLogout {
                epoch: service.transition_epoch()
            }
        ));
    }
    #[test]
    fn old_logout_finish_cannot_finish_a_newer_logout() {
        let service = AuthService::new();
        let old = service.transition_epoch();
        service.logout_pending.store(true, Ordering::Release);
        service.transition_generation.fetch_add(1, Ordering::AcqRel);
        assert!(!admits(
            &service,
            &ClearRequest::FinishLogout { epoch: old }
        ));
        assert!(admits(
            &service,
            &ClearRequest::FinishLogout {
                epoch: service.transition_epoch()
            }
        ));
    }
}
