/** Shared helpers for the History and Bookmarks result lists. */

import { attachLongPressRemove } from "./longPress.js";

// How many rows to build per batch. Rendering thousands of rows (with a
// favicon image each) is what made mouse-wheel scrolling janky; the full
// result set stays in memory for searching, only the DOM is capped.
export const ROW_BATCH = 150;

/** Builds row HTML for `pages`, clipped to `limit`, plus a footer that loads
 *  another batch when there are more results than fit in the DOM.
 *  `noun` only affects the footer label ("entries", "matches", ...). */
export function rowsHTML(pages, limit, renderItem, noun = "entries") {
  const visible = pages.slice(0, limit);
  const remaining = pages.length - visible.length;
  let html = visible.map(renderItem).join("");

  if (remaining > 0) {
    const next = Math.min(remaining, ROW_BATCH);
    html += `<li class="links-more"><button type="button" class="links-more-btn">${
      remaining > next
        ? `Show ${next} more (${remaining} ${noun} left)`
        : `Show ${next} more`
    }</button></li>`;
  }

  return html;
}

/** One click handler and one favicon-error handler for the whole list, instead
 *  of per-row listeners that grow with the history size. */
export function attachListHandlers(list, { onRemove, onShowMore }) {
  attachLongPressRemove(list, ".links-row", onRemove);

  list.addEventListener("click", (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;

    if (target.closest(".links-more-btn")) {
      onShowMore();
      return;
    }

    const btn = target.closest(".card-close");
    const row = btn?.closest(".links-row");
    if (row) onRemove(row);
  });

  // Favicon requests fail for chrome:// pages and dead hosts. `error` doesn't
  // bubble, but a capturing listener on the list still sees it for every row.
  list.addEventListener(
    "error",
    (e) => {
      if (e.target instanceof HTMLImageElement) e.target.classList.add("is-broken");
    },
    true
  );
}
