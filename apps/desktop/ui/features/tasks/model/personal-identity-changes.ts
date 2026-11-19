interface Subscription {
  accountId: string;
  conversationId: string;
  refresh: () => void;
}

/** Live view subscriptions only. No identity bodies or history are retained here. */
const subscriptions = new Set<Subscription>();

export function subscribePersonalIdentityChanges(
  accountId: string, conversationId: string, refresh: () => void,
): () => void {
  const subscription = { accountId, conversationId, refresh };
  subscriptions.add(subscription);
  return () => { subscriptions.delete(subscription); };
}

/** A confirmed native save invalidates only this account's open views of the same bot. */
export function notifyPersonalIdentityChange(accountId: string, conversationId: string): void {
  for (const subscription of subscriptions) {
    if (subscription.accountId === accountId && subscription.conversationId === conversationId) subscription.refresh();
  }
}
