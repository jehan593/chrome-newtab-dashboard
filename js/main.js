import { initCalendar } from "./calendar.js";
import { initNotes } from "./notes.js";
import { initBookmarks } from "./bookmarks.js";
import { initHistory } from "./history.js";
import { initSearch } from "./search.js";
import { initTasks } from "./tasks.js";
import { initTopSites } from "./topSites.js";
import * as storage from "./storage.js";
import { isMobile } from "./platform.js";

const WIDGETS = {
  calendar: { elementId: "calendar-widget", init: initCalendar },
  tasks: { elementId: "tasks-widget", init: initTasks },
  notes: { elementId: "notes-widget", init: initNotes },
  topSites: { elementId: "top-sites-widget", init: initTopSites },
  history: { elementId: "history-widget", init: initHistory },
  bookmarks: { elementId: "bookmarks-widget", init: initBookmarks },
};

function applyTheme(theme) {
  if (theme === "dark" || theme === "light") {
    document.documentElement.setAttribute("data-theme", theme);
  } else {
    document.documentElement.removeAttribute("data-theme");
  }
}

// Alt+letter focuses an input box. Matches on e.code so the shortcut keeps
// working on non-Latin keyboard layouts.
const FOCUS_SHORTCUTS = {
  KeyS: "#search-bar .search-input",
  KeyB: "#bookmarks-widget .links-search",
  KeyH: "#history-widget .links-search",
  KeyT: "#tasks-widget .task-form input",
  KeyN: "#notes-widget .notes-textarea",
};

function installFocusShortcuts() {
  document.addEventListener("keydown", (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const selector = FOCUS_SHORTCUTS[e.code];
    if (!selector) return;

    const input = document.querySelector(selector);
    if (!input || input.closest("[hidden], .is-widget-disabled")) return;

    e.preventDefault();
    input.focus();
  });
}

function currentEffectiveTheme() {
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr) return attr;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

async function init() {
  const grid = document.querySelector(".grid");
  const initPromises = [];
  document.documentElement.classList.toggle("is-mobile", isMobile());
  installFocusShortcuts();

  // Theme/order come from async storage reads, so the page starts hidden
  // to avoid a flash before they're applied.
  try {
    const settings = await storage.getSettings();
    applyTheme(settings.theme);

    const searchBarEl = document.getElementById("search-bar");
    if (settings.showSearchBar === false) {
      searchBarEl.hidden = true;
    } else {
      initSearch(searchBarEl);
    }

    document.querySelector(".theme-toggle").addEventListener("click", async () => {
      const next = currentEffectiveTheme() === "dark" ? "light" : "dark";
      applyTheme(next);
      await storage.setSettings({ theme: next });
    });

    document.querySelector(".settings-btn").addEventListener("click", () => {
      // Same-tab navigation so the browser Back button returns to the
      // dashboard (openOptionsPage() opens a tab with no history entry).
      location.assign(chrome.runtime.getURL("options.html"));
    });

    const { enabled, order } = await storage.getWidgetConfig();

    // Reorder DOM nodes to match saved order. CSS grid auto-flow
    // handles placement — no explicit grid positions needed.
    for (const id of order) {
      const widget = WIDGETS[id];
      const el = widget && document.getElementById(widget.elementId);
      if (!el) continue;
      if (!enabled[id]) {
        el.classList.add("is-widget-disabled");
        continue;
      }
      grid.appendChild(el);
      initPromises.push(id === "calendar" ? initCalendar(el, settings) : widget.init(el));
    }

    // Wait for widgets to paint before revealing the page; otherwise the
    // dashboard flashes in empty and each widget fills in afterward. On phones
    // skip the wait: the full bookmark tree and history load would otherwise
    // hold the whole page hidden, so widgets fill in after the page shows.
    const widgetsSettled = Promise.allSettled(initPromises);
    if (!isMobile()) await widgetsSettled;
  } finally {
    document.querySelector(".page").classList.remove("is-loading");
  }
}

document.addEventListener("DOMContentLoaded", init);
