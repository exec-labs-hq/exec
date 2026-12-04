export const INVALID_OSS_API_KEY = 'Enter an API key of up to 512 bytes without line breaks or other control characters.';

export function isOssApiKeyValid(raw: string): boolean {
  const trimmed = raw.trim();
  return !/[\r\n\0]/.test(raw)
    && !/\p{Cc}/u.test(trimmed)
    && new TextEncoder().encode(trimmed).length <= 512;
}
