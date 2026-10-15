/**
 * Bounded indexed read for private tests under noUncheckedIndexedAccess.
 * A missing item is a failed precondition (explicit throw), never a silent undefined.
 */
export function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined)
    throw new Error(`Expected an item at index ${index} of ${items.length}`);
  return item;
}
