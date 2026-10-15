package usage

import "testing"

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
