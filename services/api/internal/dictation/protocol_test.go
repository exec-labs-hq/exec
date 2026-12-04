package dictation

import (
	"encoding/json"
	"testing"
)

func TestFinalIncludesEmptyTextWithoutChangingErrorShape(t *testing.T) {
	for _, tc := range []struct {
		frame   serverFrame
		hasText bool
	}{
		{serverFrame{Type: frameFinal, Take: "silent"}, true},
		{serverFrame{Type: frameError, Take: "failed", Code: codeUpstream}, false},
	} {
		var fields map[string]any
		if err := json.Unmarshal(encode(tc.frame), &fields); err != nil {
			t.Fatal(err)
		}
		value, hasText := fields["text"]
		if hasText != tc.hasText || (hasText && value != "") {
			t.Errorf("%s encoded with text=%v present=%t, want an empty text field present=%t", tc.frame.Type, value, hasText, tc.hasText)
		}
	}
}
