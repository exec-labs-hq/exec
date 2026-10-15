package media

// Featured names and order are curated; availability and prices are upstream.
var featured = []struct{ id, name, maker, blurb string }{
	{"openrouter:google/gemini-3-pro-image", "Nano Banana Pro", "Google", "Consistent characters and text"},
	{"openrouter:google/gemini-3.1-flash-image", "Nano Banana 2", "Google", "Fast image creation and editing"},
	{"openrouter:bytedance-seed/seedream-5-0-pro", "Seedream 5.0 Pro", "ByteDance", "Detailed image creation"},
	{"openrouter:black-forest-labs/flux-3-image", "FLUX.3 Image", "BFL", "Precise visual composition"},
	{"openrouter:openai/gpt-image-2.5-sunburst", "GPT Image 2.5 Sunburst", "OpenAI", "Image editing and text"},
	{"openrouter:qwen/qwen-image-3-pro", "Qwen Image 3 Pro", "Qwen", "Flexible image generation"},
}
