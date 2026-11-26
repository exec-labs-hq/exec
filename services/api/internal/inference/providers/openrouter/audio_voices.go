package openrouter

import (
	"slices"
	"strings"
)

// Curated voice catalogs and preferred defaults per TTS family.
// When OpenRouter publishes supported_voices on a model, upstream values are
// preserved and the curated default is selected if present.
var curatedVoices = []struct {
	prefix       string
	defaultVoice string
	voices       []string
}{
	{
		prefix:       "google/gemini-",
		defaultVoice: "Kore",
		voices: []string{
			"Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Aoede",
			"Callirrhoe", "Autonoe", "Enceladus", "Iapetus", "Umbriel", "Algieba",
			"Despina", "Erinome", "Algenib", "Rasalgethi", "Laomedeia", "Achernar",
			"Alnilam", "Schedar", "Gacrux", "Pulcherrima", "Achird", "Zubenelgenubi",
			"Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat",
		},
	},
	{
		prefix:       "fish-audio/",
		defaultVoice: "narrator",
		voices:       []string{"narrator", "conversational", "energetic", "calm", "storyteller"},
	},
	{
		prefix:       "heygen/",
		defaultVoice: "nadine",
		voices:       []string{"nadine", "tabitha", "bram", "gareth", "noelle", "meredith", "sabrina", "lucian", "weston", "vincent"},
	},
	{
		prefix:       "elevenlabs/",
		defaultVoice: "george",
		voices: []string{
			"george", "sarah", "adam", "alice", "bella", "bill", "brian", "callum",
			"charlie", "chris", "daniel", "eric", "harry", "jessica", "laura", "liam",
			"lily", "matilda", "river", "roger", "will",
		},
	},
}

func resolveVoiceEnum(modelID string, upstream []string) ([]string, string) {
	var curated []string
	var preferred string
	for _, entry := range curatedVoices {
		if strings.HasPrefix(modelID, entry.prefix) {
			curated = entry.voices
			preferred = entry.defaultVoice
			break
		}
	}
	values := compactStrings(upstream)
	if len(values) == 0 {
		values = slices.Clone(curated)
	}
	if len(values) == 0 {
		return nil, ""
	}
	def := values[0]
	if preferred != "" && slices.Contains(values, preferred) {
		def = preferred
	}
	return values, def
}

func compactStrings(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	out := make([]string, 0, len(in))
	for _, item := range in {
		trimmed := strings.TrimSpace(item)
		if trimmed != "" && !slices.Contains(out, trimmed) {
			out = append(out, trimmed)
		}
	}
	return out
}
