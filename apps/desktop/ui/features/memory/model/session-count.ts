/** A count of loaded sessions. While more remain it is a lower bound, never a total. */
export function sessionCountLabel(count: number, incomplete: boolean): string {
  return `${count}${incomplete ? '+' : ''} ${count === 1 && !incomplete ? 'session' : 'sessions'}`;
}
