package inference

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

// BuildAudioPrompt formats the normalized prompt for music or sound effects generation.
func BuildAudioPrompt(kind MediaKind, prompt string, lengthS int, instrumental bool) (string, error) {
	trimmed := strings.TrimSpace(prompt)
	if trimmed == "" || !utf8.ValidString(trimmed) || utf8.RuneCountInString(trimmed) > maxAudioPromptChars {
		return "", invalid("prompt must have 1 to %d characters", maxAudioPromptChars)
	}
	if lengthS <= 0 {
		return "", invalid("length_s must be positive")
	}
	clean := strings.TrimSuffix(trimmed, ".")
	switch kind {
	case MediaKindMusic:
		vocals := "With vocals."
		if instrumental {
			vocals = "Instrumental, no vocals."
		}
		return fmt.Sprintf("%s. %s Length about %d seconds. Clean start and clean ending.", clean, vocals, lengthS), nil
	case MediaKindSFX:
		return fmt.Sprintf("Sound effect only, no music, no speech: %s. Length about %d seconds.", clean, lengthS), nil
	default:
		return "", invalid("prompt builder only supports music and sfx")
	}
}
