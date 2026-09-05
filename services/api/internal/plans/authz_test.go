package plans

import "testing"

func TestOwnershipPredicates(t *testing.T) {
	owner := Plan{OwnerUserID: "user_owner"}
	if !CanEdit(owner, "user_owner") {
		t.Fatal("owner must be able to edit")
	}
	if CanEdit(owner, "user_other") {
		t.Fatal("non-owner must not edit")
	}
	if !CanObserve(owner, "user_owner") || CanObserve(owner, "user_other") {
		t.Fatal("observe is owner-only in v1")
	}
	if !CanManageReview(owner, "user_owner") || CanManageReview(owner, "user_other") {
		t.Fatal("only the owner manages review")
	}
}

func TestValidReviewerTarget(t *testing.T) {
	p := Plan{OwnerUserID: "user_owner"}
	if ValidReviewerTarget(p, "user_owner") {
		t.Fatal("reviewer must not equal owner")
	}
	if !ValidReviewerTarget(p, "user_rev") {
		t.Fatal("a distinct user is a valid reviewer target")
	}
	if ValidReviewerTarget(p, "") {
		t.Fatal("empty reviewer is invalid")
	}
}
