// For the tests of the Pending list that are about what happens after the list has opened.
//
// Every list reads the list and the badge number once when it opens. `opens(items)` has that one
// read answered with `items` itself, so nothing on the screen changes, and keeps it out of the mocks
// in which those tests count requests and line up replies. It takes one read of each and no more:
// a second read on open reaches the mocks and shows in the counts.
// The read on open has tests of its own, which do not use this file.

import type { PendingItem } from "@/services/pending-actions.service";

const onOpen = { list: null as PendingItem[] | null, number: false };

/** Call with the list right before it is rendered for the first time. Returns the same array. */
export function opens(items: PendingItem[]): PendingItem[] {
  onOpen.list = items;
  onOpen.number = true;
  return items;
}

/** Call before each test, so a read that a test never made is not left for the next one. */
export function forgetOpenRead(): void {
  onOpen.list = null;
  onOpen.number = false;
}

/** The mock of `authFetch`: answers the read on open, and passes every other request on to `fetch`. */
export function authFetchAfterOpen<Args extends unknown[], Reply>(fetch: (...args: Args) => Reply) {
  return (...args: Args) => {
    const list = onOpen.list;
    if (!list) return fetch(...args);
    onOpen.list = null;
    return Promise.resolve({ ok: true, json: async () => ({ success: true, data: { items: list } }) });
  };
}

/** The mock of the badge number's `refresh`: takes the call on open, and passes every other call on to `refresh`. */
export function refreshAfterOpen(refresh: () => void) {
  return () => {
    if (onOpen.number) onOpen.number = false;
    else refresh();
  };
}
