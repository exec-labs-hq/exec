package plans

import "errors"

// Domain errors. Handlers map these to the shared error envelope; nothing here
// knows about HTTP.
var (
	ErrNotFound          = errors.New("plan not found")
	ErrCommentNotFound   = errors.New("comment not found")
	ErrForbidden         = errors.New("forbidden")
	ErrVersionConflict   = errors.New("version conflict")
	ErrValidation        = errors.New("validation")
	ErrLocalShareBlocked = errors.New("local repository cannot be shared to an organization")
)

// Per-plan authorization. Coarse org-role access (read/create) is enforced by
// middleware capabilities; these predicates enforce OWNERSHIP for the actions
// the capability matrix reserves to a specific person. They take the plan and
// the verified actor id, never a role string, so folder possession or a client
// claim can never widen access.

// CanEdit reports whether the actor may edit the draft or confirm the plan.
func CanEdit(p Plan, actorUserID string) bool {
	return p.OwnerUserID == actorUserID
}

// CanObserve reports whether the actor may ingest task transitions. In v1 this
// is the owner only, because the API cannot verify local folder possession.
func CanObserve(p Plan, actorUserID string) bool {
	return p.OwnerUserID == actorUserID
}

// CanManageReview reports whether the actor may set/clear the reviewer or
// request review.
func CanManageReview(p Plan, actorUserID string) bool {
	return p.OwnerUserID == actorUserID
}

// ValidReviewerTarget reports whether a proposed reviewer is allowed: a reviewer
// must differ from the owner. Membership ("active org member") is verified
// separately against the org read model before this is called.
func ValidReviewerTarget(p Plan, reviewerUserID string) bool {
	return reviewerUserID != "" && reviewerUserID != p.OwnerUserID
}
