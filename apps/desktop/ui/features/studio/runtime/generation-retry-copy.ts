/** UI-chosen copy for a retry outcome; never raw provider or native text (contracts 13.9). */
export const RETRY_ALREADY = "This image was already retried.";
export const RETRY_UNKNOWN = "Check the canvas before trying again.";
const GENERIC = "The image could not be generated. Try again.";
const BY_CODE: Readonly<Record<string, string>> = {
  conflict: RETRY_ALREADY,
  invalid_request: "This image request is no longer valid.",
  model_not_allowed: "This image model is not available.",
  budget_exceeded: "The image budget is used up.",
  concurrency_limited: "Too many images are generating. Try again soon.",
  media_generation_unavailable: "Media generation is unavailable right now. Try again later.",
  generation_not_configured: "Add your OpenRouter API key in Settings > General to generate images.",
  provider_unavailable: "Image generation is unavailable right now.",
  provider_rejected: "The image provider declined this request.",
};
export type RetryOutcome = "started" | "refused" | "unknown_outcome" | "stale";

/** An expired call or an unknown purchase outcome may have charged: show the check copy, take no action. */
export function classifyRetryError(error: unknown): { outcome: "refused" | "unknown_outcome"; message: string } {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  if (code === "host_unresponsive" || code === "idempotency_outcome_unknown")
    return { outcome: "unknown_outcome", message: RETRY_UNKNOWN };
  return { outcome: "refused", message: (typeof code === "string" && BY_CODE[code]) || GENERIC };
}
