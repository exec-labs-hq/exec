/** Infrastructure contract failures must survive ordinary UI error handling. */
export class HostContractFault extends Error {
  constructor(context: string, cause: unknown) {
    super(`${context}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'HostContractFault';
  }
}

export function checkHostContract<T>(context: string, check: () => T): T {
  try { return check(); }
  catch (error) { throw new HostContractFault(context, error); }
}
