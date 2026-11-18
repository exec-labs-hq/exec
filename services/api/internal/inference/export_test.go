package inference

import "time"

// WithImageCallBudget overrides the per-call image generation deadline in tests.
func WithImageCallBudget(budget time.Duration) func() {
	previous := imageCallBudget
	imageCallBudget = budget
	return func() {
		imageCallBudget = previous
	}
}
