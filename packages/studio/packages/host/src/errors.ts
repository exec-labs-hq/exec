export type ErrorCode =
  | "not_found"
  | "read_only"
  | "invalid_arguments"
  | "busy"
  | "agent_busy"
  | "corrupt_media"
  | "conflict"
  | "generation_request_conflict"
  | "stale_revision"
  | "limit"
  | "too_large"
  | "timeout"
  | "internal"
  | "unavailable";
export class HostError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}
export function errorValue(error: unknown) {
  if (error instanceof HostError)
    return {
      code: error.code,
      message: error.message,
      retryable: ["busy", "agent_busy", "timeout", "unavailable"].includes(error.code),
      ...(error.details ? { details: error.details } : {}),
    };
  const code = (error as { code?: string })?.code;
  if (code === "busy")
    return {
      code,
      message: "Another run is working on this canvas.",
      retryable: true,
      details: (error as { details?: unknown }).details,
    };
  return {
    code: "internal",
    message: "The canvas could not complete this operation.",
    retryable: false,
  };
}
