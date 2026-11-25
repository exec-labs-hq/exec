package usage

import (
	"testing"

	"github.com/exec/api/internal/inference"
)

func TestStorableMetersAcceptSecondsAndCharactersAndPartialOutcome(t *testing.T) {
	meters := []inference.Meter{
		{Name: inference.MeterAudioSeconds, Unit: inference.UnitSeconds, Quantity: 60},
		{Name: inference.MeterInputCharacters, Unit: inference.UnitCharacters, Quantity: 350},
	}
	kept, dropped := storableMeters(meters)
	if len(dropped) != 0 || len(kept) != 2 {
		t.Fatalf("kept=%+v dropped=%+v", kept, dropped)
	}
	if kept[0].Unit != "seconds" || kept[1].Unit != "characters" {
		t.Fatalf("unexpected units: %+v", kept)
	}
	s := settlementFor(inference.Outcome{
		Status: inference.OutcomePartial,
		Cost:   inference.CostUnknown,
		Usage:  inference.Usage{Meters: meters},
	})
	if s.status != "partial" || s.costState != "unknown" || len(s.meters) != 2 {
		t.Fatalf("partial settlement = %+v", s)
	}
}
