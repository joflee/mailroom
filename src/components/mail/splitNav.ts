/**
 * Split view helpers (browser only): the list column beside the open mail is the source of truth for
 * "next" / "previous", so moving through mail works like Apple Mail.
 */

/** Rows (with a link) in the list column, when that column is on screen. Empty on phones / outside the split view. */
function visibleRows(): HTMLElement[] {
  const pane = document.querySelector<HTMLElement>("[data-split-list]");
  if (!pane || !(pane.checkVisibility?.() ?? pane.offsetParent !== null)) return [];
  return [...pane.querySelectorAll<HTMLElement>("[data-row][data-href]")].filter((r) => !("bundle" in r.dataset) && (r.checkVisibility?.() ?? r.offsetParent !== null));
}

/** Link of the mail before / after the given conversation in the list column, or null. */
export function neighborHref(threadId: string, dir: 1 | -1): string | null {
  const rows = visibleRows();
  const i = rows.findIndex((r) => r.dataset.row === threadId);
  if (i < 0) return null;
  return rows[i + dir]?.dataset.href ?? null;
}

/** Where to go after the open mail leaves the list (done, deleted, snoozed): the next mail, else the previous, else `fallback`. */
export function afterLeaving(threadId: string, fallback: string) {
  return neighborHref(threadId, 1) ?? neighborHref(threadId, -1) ?? fallback;
}

/** Whether the keyboard focus is in the list column (then ↑ / ↓ move through mail instead of scrolling the mail). */
export function focusInList() {
  return !!document.activeElement?.closest("[data-split-list]");
}
