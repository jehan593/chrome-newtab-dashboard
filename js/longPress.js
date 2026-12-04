// On phones there's no hover, so the remove × is replaced by a long-press menu.
// Desktop keeps the hover × and this does nothing there.

import { isMobile } from "./platform.js";

const HOLD_MS = 500;
const MOVE_TOLERANCE_PX = 10;
// Matches the close animation length in layout.css.
const CLOSE_MS = 160;

let overlayEl = null;

function closeMenu() {
  const el = overlayEl;
  if (!el) return;
  overlayEl = null;
  el.classList.add("is-closing");
  setTimeout(() => el.remove(), CLOSE_MS);
}

function openMenu(row, label, onRemove) {
  closeMenu();
  overlayEl = document.createElement("div");
  overlayEl.className = "hold-overlay";
  overlayEl.innerHTML = `
    <div class="hold-sheet" role="dialog" aria-modal="true">
      <p class="hold-label"></p>
      <button type="button" class="hold-remove">Remove</button>
      <button type="button" class="hold-cancel">Cancel</button>
    </div>`;
  overlayEl.querySelector(".hold-label").textContent = label;
  document.body.appendChild(overlayEl);

  overlayEl.addEventListener("pointerdown", (e) => {
    if (e.target === overlayEl) closeMenu();
  });
  overlayEl.querySelector(".hold-cancel").addEventListener("click", closeMenu);
  overlayEl.querySelector(".hold-remove").addEventListener("click", () => {
    closeMenu();
    onRemove(row);
  });
}

/** Long-press a row (matched by rowSelector) to open a full-screen Remove
 *  menu. Only wired up on phones; on desktop the hover × stays. */
export function attachLongPressRemove(container, rowSelector, onRemove) {
  if (!isMobile()) return;

  let timer = null;
  let origin = null;
  let suppressClick = false;

  // Stop the browser's own long-press (link context menu) from competing.
  container.addEventListener("contextmenu", (e) => {
    if (e.target.closest(rowSelector)) e.preventDefault();
  });

  container.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") return;
    suppressClick = false;
    const row = e.target.closest(rowSelector);
    if (!row) return;

    origin = { x: e.clientX, y: e.clientY };
    timer = setTimeout(() => {
      timer = null;
      suppressClick = true;
      navigator.vibrate?.(15);
      const label = row.querySelector(".links-text, .top-site-title")?.textContent.trim() || "this entry";
      openMenu(row, label, onRemove);
    }, HOLD_MS);
  });

  container.addEventListener("pointermove", (e) => {
    if (!timer || !origin) return;
    if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > MOVE_TOLERANCE_PX) {
      clearTimeout(timer);
      timer = null;
    }
  });

  const cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  container.addEventListener("pointerup", cancel);
  container.addEventListener("pointercancel", cancel);

  // The release after a long press shouldn't also open the link.
  container.addEventListener(
    "click",
    (e) => {
      if (!suppressClick) return;
      suppressClick = false;
      e.preventDefault();
      e.stopPropagation();
    },
    true
  );
}
