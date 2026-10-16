try {
  const result = (
/* PAGE_EXPRESSION */
  );
  const serialized = JSON.stringify(result);
  if (new TextEncoder().encode(serialized).length <= limit) return result;
  // One UTF-16 unit needs at most six bytes after JSON escaping. Reserve the envelope too.
  const prefix = Math.max(0, Math.floor((limit - 512) / 6));
  const truncate = (text) => {
    let end = Math.min(text.length, prefix);
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
    return text.slice(0, end);
  };
  if (result && typeof result.error === 'string') {
    return { id, error: truncate(result.error), truncated: true };
  }
  return { id, ok: true, preview: truncate(serialized), truncated: true };
} catch (_) {
  return { id, error: 'The page returned an unreadable result.' };
}
