/** Mirrors native commands/person_origin.rs before replacing the renderer actor hint. */
export function normalizePersonOrigin(actor: string, clientId: string, origin: unknown): { actor: string; label: string } {
  const invalid = () => Object.assign(new Error('Canvas arguments are invalid.'), { code: 'invalid_arguments' });
  if (!origin || typeof origin !== 'object' || Array.isArray(origin)) throw invalid();
  const value = origin as Record<string, unknown>;
  if (Object.keys(value).some((key) => !['actor', 'label', 'clientId'].includes(key))) throw invalid();
  if (typeof value.actor !== 'string' || !value.actor.startsWith('person:') || value.actor.length === 7 || [...value.actor].length > 256) throw invalid();
  if (typeof value.label !== 'string' || [...value.label].length === 0 || [...value.label].length > 256) throw invalid();
  if (Object.hasOwn(value, 'clientId') && value.clientId !== clientId) throw invalid();
  return { actor, label: value.label };
}
