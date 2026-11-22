package voicelive

import (
	"math"
	"strconv"
	"strings"
)

const pcmBytesPerMS = sampleRate * 2 / 1000

// parseDurationMS reads a protobuf Duration string such as "1.250s".
func parseDurationMS(v any) (int64, bool) {
	text, ok := v.(string)
	if !ok || !strings.HasSuffix(text, "s") {
		return 0, false
	}
	seconds, err := strconv.ParseFloat(strings.TrimSuffix(text, "s"), 64)
	if err != nil || math.IsNaN(seconds) || seconds < 0 || seconds > 24*3600 {
		return 0, false
	}
	return int64(math.Round(seconds * 1000)), true
}

// roleClock places one speaker's transcript on that speaker's own audio timeline.
type roleClock struct {
	lastStart, lastEnd int64
	// resumed is set after the first resumption. Provider offsets are documented only as "relative to
	// the start of the audio", which does not say whether a resumed connection restarts them, so
	// after a resume they are not trusted and spans come from the PCM clock (exact is false).
	resumed bool
}

// span returns start and end in ms. Provider offsets are used when both are present and the
// session has not been resumed; otherwise the span ends at nowMS, the PCM clock of that direction,
// and exact is false. Results never go backwards.
func (c *roleClock) span(start, end any, nowMS int64) (s, e int64, exact bool) {
	sv, okS := parseDurationMS(start)
	ev, okE := parseDurationMS(end)
	if okS && okE && !c.resumed {
		s, e, exact = sv, max(ev, sv), true
	} else {
		e = nowMS
		s = min(c.lastEnd, e)
	}
	s = max(s, c.lastStart)
	e = max(e, s, c.lastEnd)
	c.lastStart, c.lastEnd = s, e
	return s, e, exact
}

// afterResume stops trusting provider offsets for the rest of the session.
func (c *roleClock) afterResume() { c.resumed = true }

// speechStarted advances the fallback PCM-clock anchor to the start of a new client-detected
// utterance so providers that omit transcript offsets do not span back to an earlier turn's end.
func (c *roleClock) speechStarted(nowMS int64) {
	if nowMS > c.lastEnd {
		c.lastStart, c.lastEnd = nowMS, nowMS
	}
}
