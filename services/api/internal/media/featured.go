package media

import "github.com/exec/api/internal/inference"

type featuredEntry struct{ id, name, maker, blurb string }

// Featured names and order are curated; availability and prices are upstream.
var featured = []featuredEntry{
	{"openrouter:google/gemini-3-pro-image", "Nano Banana Pro", "Google", "Consistent characters and text"},
	{"openrouter:google/gemini-3.1-flash-image", "Nano Banana 2", "Google", "Fast image creation and editing"},
	{"openrouter:bytedance-seed/seedream-5-0-pro", "Seedream 5.0 Pro", "ByteDance", "Detailed image creation"},
	{"openrouter:black-forest-labs/flux-3-image", "FLUX.3 Image", "BFL", "Precise visual composition"},
	{"openrouter:openai/gpt-image-2.5-sunburst", "GPT Image 2.5 Sunburst", "OpenAI", "Image editing and text"},
	{"openrouter:qwen/qwen-image-3-pro", "Qwen Image 3 Pro", "Qwen", "Flexible image generation"},
}

var featuredByKind = map[inference.MediaKind][]featuredEntry{
	inference.MediaKindMusic: {
		{"openrouter:google/lyria-3-pro-preview", "Lyria 3 Pro", "Google", "Full-length studio music generation"},
		{"openrouter:google/lyria-3-clip-preview", "Lyria 3 Clip", "Google", "Fast 30-second music clips"},
	},
	inference.MediaKindSFX: {
		{"openrouter:google/lyria-3-pro-preview", "Lyria 3 Pro", "Google", "Experimental sound effect generation"},
		{"openrouter:google/lyria-3-clip-preview", "Lyria 3 Clip", "Google", "Short experimental sound effects"},
	},
	inference.MediaKindVoice: {
		{"openrouter:google/gemini-3.8-flash-tts", "Gemini 3.8 Flash TTS", "Google", "Expressive multi-voice narration"},
		{"openrouter:fish-audio/s2.1-pro", "Fish Audio S2.1 Pro", "Fish Audio", "Natural studio speech synthesis"},
		{"openrouter:heygen/heygen-voice-1-turbo", "HeyGen Voice Turbo", "HeyGen", "Fast low-latency voiceover"},
		{"openrouter:elevenlabs/eleven-v4-turbo", "Eleven v4 Turbo", "ElevenLabs", "Low-latency expressive speech"},
	},
	inference.MediaKindTranscribe: {
		{"openrouter:openai/whisper-large-v3", "Whisper Large V3", "OpenAI", "Accurate multilingual word timestamps"},
		{"openrouter:elevenlabs/scribe-v2", "Scribe v2", "ElevenLabs", "High-precision speech transcription"},
	},
}
