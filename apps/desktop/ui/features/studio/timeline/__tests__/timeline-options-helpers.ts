import { act } from 'react';

/** Opens the transport bar's options menu and returns it; every secondary timeline control lives there. */
export async function openTimelineOptions(host: ParentNode): Promise<HTMLElement> {
  const doc = host instanceof Document ? host : (host.ownerDocument ?? document);
  const existing = doc.querySelector<HTMLElement>('[role="menu"][aria-label="Timeline options"]');
  if (existing) return existing;
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Timeline options"]')!.click());
  return doc.querySelector<HTMLElement>('[role="menu"][aria-label="Timeline options"]')!;
}

/** Opens the options menu and clicks one item by its visible label; the menu closes after the click. */
export async function chooseTimelineOption(host: ParentNode, label: string): Promise<void> {
  const menu = await openTimelineOptions(host);
  const item = [...menu.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')].find((el) => el.textContent?.trim() === label);
  if (!item) throw new Error(`No timeline option labelled "${label}"`);
  await act(async () => item.click());
}

/** Opens the bar's Add panel and clicks one tile by its label (Motion, Music, Voice, Media). */
export async function chooseAddItem(host: ParentNode, label: string): Promise<void> {
  const doc = host instanceof Document ? host : (host.ownerDocument ?? document);
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Add to cut"]')!.click());
  const item = doc.querySelector<HTMLButtonElement>(`[role="menu"][aria-label="Add to cut"] [aria-label="${label}"]`);
  if (!item) throw new Error(`No Add item labelled "${label}"`);
  await act(async () => item.click());
}
