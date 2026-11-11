package voicelive

import (
	"errors"
	"testing"
)

func TestSlotsLimitSessionsPerPersonAndFreeWhenReleased(t *testing.T) {
	relay, err := New(Config{APIKey: "k", MaxPerUser: 2})
	if err != nil {
		t.Fatal(err)
	}
	a, _ := relay.Acquire("u")
	b, _ := relay.Acquire("u")
	if _, err := relay.Acquire("u"); !errors.Is(err, ErrBusy) {
		t.Fatalf("third slot = %v, want ErrBusy", err)
	}
	other, err := relay.Acquire("v")
	if err != nil {
		t.Fatalf("another person must not be limited: %v", err)
	}
	other()
	a()
	c, err := relay.Acquire("u")
	if err != nil {
		t.Fatalf("a released slot must be reusable: %v", err)
	}
	c()
	b()
	if len(relay.slots) != 0 {
		t.Fatalf("slots not cleaned up: %v", relay.slots)
	}
}
