/**
 * Plain-English, user-safe vendor error extraction and classification shared
 * across managed coding-agent packs.
 *
 * Unpacks nested JSON payloads, strips HTTP/RPC status codes, stack traces,
 * and internal transport jargon, and translates billing, subscription, auth,
 * and quota failures into clear, non-programmatic guidance.
 */

import type { HarnessFailure } from './protocol.js';
import { isLocalDiagnosticError, redactVendorSensitiveText } from './vendorErrorSafety.js';

const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, 'g');
const FORBIDDEN_INTERNAL_TERMS =
  /\b(?:sidecar|local service|handshake|transport|rejected|bridge|WriteAcceptance|SIGKILL|SIGTERM|IPC|native process|host unresponsive)\b/gi;

export interface ClassifiedVendorFailure {
  readonly code: HarnessFailure['code'];
  readonly message: string;
  readonly retryable: boolean;
}

function extractMessageFromParsedJson(value: unknown, depth = 0): string | null {
  if (depth > 4 || value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        return extractMessageFromParsedJson(JSON.parse(trimmed), depth + 1) ?? trimmed;
      } catch {
        return trimmed;
      }
    }
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = extractMessageFromParsedJson(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const record = value as Record<string, unknown>;
  for (const key of ['error', 'message', 'detail', 'error_description', 'reason', 'cause']) {
    if (key in record) {
      const found = extractMessageFromParsedJson(record[key], depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function unpackJsonFragments(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const extracted = extractMessageFromParsedJson(JSON.parse(trimmed));
      if (extracted) return extracted;
    } catch {
      // Fall through to inline JSON extraction.
    }
  }
  const braceStart = trimmed.indexOf('{');
  const braceEnd = trimmed.lastIndexOf('}');
  if (braceStart >= 0 && braceEnd > braceStart) {
    const candidate = trimmed.slice(braceStart, braceEnd + 1);
    try {
      const extracted = extractMessageFromParsedJson(JSON.parse(candidate));
      if (extracted) {
        const prefix = trimmed.slice(0, braceStart).trim();
        return prefix ? `${prefix} ${extracted}` : extracted;
      }
    } catch {
      // Strip raw unparseable JSON fragments below.
    }
  }
  return raw;
}

/**
 * Clean a raw vendor error string into one crisp, plain-English sentence
 * suitable for direct display in Settings or chat without JSON or RPC noise.
 */
export function sanitizeVendorErrorMessage(raw: string, displayName: string): string {
  const extracted = unpackJsonFragments(raw);
  if (isLocalDiagnosticError(extracted)) return '';
  const unpacked = redactVendorSensitiveText(extracted)
    .replace(ANSI_ESCAPE, '')
    .replace(/\u2014/g, '-')
    .replace(/`/g, '"')
    .replace(/\{[^{}]*"[A-Za-z0-9_]+"[^{}]*\}/g, ' ')
    .trim();
  if (!unpacked) return '';

  const candidateLines = unpacked
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !line.startsWith('at ') &&
        !line.startsWith('{') &&
        !line.startsWith('}') &&
        !/^\[object\s/i.test(line),
    );
  let text =
    candidateLines.find((line) =>
      /^(?:error\b|fatal\b|failed\b|unauthorized\b|authentication\b|billing\b|subscription\b|your\s+(?:current\s+)?(?:subscription|credit|plan|api\s+key)\b|(?:get|post|put|patch|delete)\s+\/|(?:-?\d{3,5})\b)/i.test(
        line,
      ),
    ) ??
    candidateLines[0] ??
    '';
  if (!text) return '';

  text = text
    .replace(/^(?:\[[^\]]+\]\s*)+/, '')
    .replace(/^(?:RpcError|ApiError|HttpError|AuthError|Error)\s*:\s*/i, '')
    .replace(/^-?\d{3,5}\s*:\s*/, '')
    .replace(/^(?:Authentication required|Unauthorized|Payment Required|Forbidden)\s*:\s*/i, '')
    .replace(/^(?:GET|POST|PUT|PATCH|DELETE)\s+\/\S*\s*(?:->|→|:)?\s*(?:\d{3}\s*(?:error)?\s*:?\s*)?/i, '')
    .replace(/^(?:400|401|402|403|404|408|422|429|500|502|503|504)\s+(?:[A-Za-z ]*error\s*:\s*|:\s*)?/i, '')
    .replace(/^(?:Internal error|Execution failed|API Error)\s*:\s*/i, '')
    .replace(/\s*\[request[_-]?id=[^\]]+\]\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text || text.includes('{') || text.includes('}') || FORBIDDEN_INTERNAL_TERMS.test(text)) {
    FORBIDDEN_INTERNAL_TERMS.lastIndex = 0;
    return '';
  }

  text = `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
  if (text.length > 220) {
    text = `${text.slice(0, 217).trimEnd()}...`;
  } else if (!/[.!?"]$/.test(text)) {
    text = `${text}.`;
  }

  if (text.length < 6) return `${displayName}: ${text}`;
  return text;
}

/**
 * Classify and format a vendor error into Exec's typed HarnessFailure contract
 * with clear, human-friendly explanations for billing, auth, and quota issues.
 */
export function classifyVendorFailure(
  raw: string,
  displayName: string,
  fallback: string,
): ClassifiedVendorFailure {
  if (isLocalDiagnosticError(unpackJsonFragments(raw))) {
    return { code: 'native_protocol_error', message: fallback, retryable: true };
  }
  const cleaned = sanitizeVendorErrorMessage(raw, displayName);
  const lower = `${raw} ${cleaned}`.toLowerCase();

  if (
    /\b(?:402\b|payment required|card declined|payment method|billing|credit balance|insufficient[_\s]+(?:balance|credits|funds|quota)|subscription|upgrade your plan|plan does not include)\b/.test(
      lower,
    )
  ) {
    return {
      code: 'needs_sign_in',
      message:
        cleaned && !/^(?:payment required|insufficient[_\s]+quota)\.?$/i.test(cleaned)
          ? cleaned
          : `${displayName} cannot run requests right now because your subscription, credits, or payment method needs attention. Update your billing details in ${displayName}, then try again.`,
      retryable: true,
    };
  }

  if (
    /\b(?:401\b|oauth session expired|failed to authenticate|authentication (?:failed|required)|api key (?:has expired|not valid|invalid|missing)|invalid[_\s]+api[_\s]+key|unauthorized|not logged in|please log\s*in|sign in to|run ["`']?(?:claude|codex|copilot|kimi|grok|muse|agy|omp|opencode|pi|cursor-agent)\b[^.\n]*login)\b/.test(
      lower,
    )
  ) {
    return {
      code: 'needs_sign_in',
      message: cleaned || `Sign in to ${displayName} in Settings, then try again.`,
      retryable: true,
    };
  }

  if (/\b(?:429\b|rate[_\s-]*limit|too many requests|usage (?:limit|cap))\b/.test(lower)) {
    return {
      code: 'capacity_exhausted',
      message:
        cleaned && !/^too many requests\.?$/i.test(cleaned)
          ? cleaned
          : `You have reached the current usage or rate limit for ${displayName}. Wait a moment or check your plan limits, then try again.`,
      retryable: true,
    };
  }

  if (/\b(?:timed?\s*out|deadline exceeded|etimedout)\b/.test(lower)) {
    return {
      code: 'timeout',
      message: `${displayName} took too long to respond. Check your connection and try again.`,
      retryable: true,
    };
  }

  return {
    code: 'native_protocol_error',
    message: cleaned || fallback,
    retryable: true,
  };
}
