package usage

import (
	"testing"

	"github.com/exec/api/internal/inference"
)

func TestCanvasImagesBudgetBoundaryAllowsExactReservation(t *testing.T) {
	tests := []struct {
		exposure, estimate, budget string
		exceeded                   bool
	}{
		{"0.6", "0.4", "1", false},
		{"0.6", "0.400000000001", "1", true},
		{"1", "", "1", true},
		{"1", "0", "1", true},
		{"0.999999999999", "", "1", false},
		{"100", "10", "", false},
	}
	for _, test := range tests {
		got, err := budgetExceeded(test.exposure, test.estimate, test.budget)
		if err != nil || got != test.exceeded {
			t.Errorf("exposure %s + reservation %s at budget %s: got %v want %v err=%v", test.exposure, test.estimate, test.budget, got, test.exceeded, err)
		}
	}
}

func TestSettlementForPreservesReportedZeroNoneAndUnknownStates(t *testing.T) {
	none := settlementFor(inference.Outcome{Status: inference.OutcomeError, Cost: inference.CostNone, ErrorCode: "invalid_request"})
	if none.costState != "none" || none.cost == nil || *none.cost != "0" {
		t.Fatalf("CostNone settlement = %+v", none)
	}

	zero := settlementFor(inference.Outcome{Status: inference.OutcomeOK, Cost: inference.CostReported, Usage: inference.Usage{Cost: "0"}})
	if zero.costState != "reported" || zero.cost == nil || *zero.cost != "0" {
		t.Fatalf("reported zero settlement = %+v", zero)
	}

	known := settlementFor(inference.Outcome{Status: inference.OutcomeOK, Cost: inference.CostReported, Usage: inference.Usage{Cost: "0.08"}})
	if known.costState != "reported" || known.cost == nil || *known.cost != "0.08" {
		t.Fatalf("reported cost settlement = %+v", known)
	}

	unknown := settlementFor(inference.Outcome{Status: inference.OutcomePartial, Cost: inference.CostUnknown})
	if unknown.costState != "unknown" || unknown.cost != nil {
		t.Fatalf("unknown cost settlement = %+v", unknown)
	}
}
