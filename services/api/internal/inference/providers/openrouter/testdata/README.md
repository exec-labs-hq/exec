Image fixtures captured with unauthenticated GETs on 2026-10-10. No provider purchase was made.

- image-models.json: https://openrouter.ai/api/v1/images/models
- image-endpoints.json: https://openrouter.ai/api/v1/images/models/google/gemini-3-pro-image/endpoints
- image-endpoints-<model slug>.json: https://openrouter.ai/api/v1/images/models/<maker>/<model slug>/endpoints (the other five featured models).
- SDK schema: github.com/OpenRouterTeam/go-sdk v0.8.32
- Token quantities: https://ai.google.dev/gemini-api/docs/pricing.md (Gemini 3 Pro Image: 1120 output image tokens at 1K/2K, 2000 at 4K, 560 per input image; Gemini 3.1 Flash Image: 747/1120/1680/2520 at 512/1K/2K/4K).
- Sunburst output tokens: https://developers.openai.com/api/docs/guides/image-generation/ and its official calculator asset https://developers.openai.com/_astro/GptImageTokenCalculator.react.DYnvQ0Ge.js. GPT Image 2.5 density is 16/24/48/64/96 at low/medium/high/xhigh/max; the short grid edge uses round-half-to-even, and tokens are ceil(density * short_grid * (2,000,000 + width * height) / 4,000,000). The adapter selects explicit sizes and multiplies tokens by the endpoint rate. Auto dimensions and quality are omitted because their output estimate is unknown.

The token projection excludes text and thinking. Actual ledger cost always comes from response usage.cost. Missing supported models are skipped by the featured list; new upstream slugs are shown under All models.

Audio fixtures captured with unauthenticated GETs on 2026-11-20. No provider purchase was made.

- audio_models.json: subsets of https://openrouter.ai/api/v1/models?output_modalities=audio|speech|transcription plus synthetic unpriced models for admission-refusal tests.
- lyria_sse.txt: deterministic OpenRouter chat-completions SSE stream matching the Spike S3 wire format (choices[0].delta.audio.data split across non-4-byte boundaries, text delta, usage cost, and [DONE]).
