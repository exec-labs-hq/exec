package inference

import "testing"

func TestUsageMeters(t *testing.T) {
	t.Parallel()
	var usage Usage
	usage.Add(MeterInputTokens, UnitToken, 10, "0.00001")
	usage.Add(MeterOutputTokens, UnitToken, 0, "") // nothing consumed: no line
	usage.Add(MeterInputTokens, UnitToken, 5, "")  // same meter accumulates
	usage.Add("image", "image", 2, "")             // a new kind of usage needs no schema change
	if len(usage.Meters) != 2 || usage.Quantity(MeterInputTokens) != 15 || usage.Quantity("image") != 2 ||
		usage.Quantity(MeterOutputTokens) != 0 || usage.Meters[0].Cost != "0.00001" {
		t.Fatalf("meters = %+v", usage.Meters)
	}
}
