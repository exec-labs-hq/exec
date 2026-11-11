//! Temporary displays must not reuse an identity still registered with WindowServer.

pub(super) fn choose(existing: &[u32], candidate: u32) -> Option<u32> {
    (0..16)
        .map(|offset| candidate.wrapping_add(offset))
        .find(|serial| *serial != 0 && !existing.contains(serial))
}

#[cfg(test)]
mod tests {
    use super::choose;

    #[test]
    fn a_leftover_display_identity_is_never_reused() {
        assert_eq!(choose(&[1], 1), Some(2));
    }

    #[test]
    fn zero_is_skipped_even_when_the_candidate_wraps() {
        assert_eq!(choose(&[], 0), Some(1));
        assert_eq!(choose(&[u32::MAX], u32::MAX), Some(1));
    }

    #[test]
    fn a_collision_storm_fails_within_the_selection_bound() {
        assert_eq!(choose(&(1..=16).collect::<Vec<_>>(), 1), None);
    }

    #[test]
    fn a_free_identity_is_preserved() {
        assert_eq!(choose(&[1, 2], 23), Some(23));
    }
}
