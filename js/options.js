import * as storage from "./storage.js";
import { listCalendars, startLoginFlow, pollLoginFlow } from "./caldav.js";
import { isWidgetAvailable } from "./platform.js";

const baseUrlInput = document.getElementById("base-url");
const baseUrlHintEl = document.getElementById("base-url-hint");
const calendarsFieldEl = document.getElementById("calendars-field");
const calendarListEl = document.getElementById("calendar-list");
const connectBtn = document.getElementById("connect-btn");
const cancelBtn = document.getElementById("cancel-btn");
const statusEl = document.getElementById("status");
const currentEl = document.getElementById("current-connection");

document.getElementById("back-btn").addEventListener("click", () => {
  // Only go back when we were navigated from the dashboard; a fresh
  // open (e.g. from chrome://extensions) has nothing behind us.
  if (history.length > 1) history.back();
  else window.close();
});

let pendingCreds = null;
let cancelled = false;

// Options page must follow the saved theme too (new tab page applies its own).
function applyTheme(theme) {
  if (theme === "dark" || theme === "light") {
    document.documentElement.setAttribute("data-theme", theme);
  } else {
    document.documentElement.removeAttribute("data-theme");
  }
}

const initialSettings = await storage.getSettings();
applyTheme(initialSettings.theme);

function showStatus(message, isError) {
  statusEl.textContent = message;
  statusEl.className = "status" + (isError ? " is-error" : message ? " is-ok" : "");
}

// Single status line: dot + text. state is "neutral", "connected", or "warning".
function setCurrentStatus(detailEl, state, detailText) {
  detailEl.className = "current" + (state === "connected" ? " is-connected" : state === "warning" ? " is-warning" : "");
  detailEl.querySelector(".current-text").textContent = detailText;
}

function populateCalendarList(calendars, selectedHrefs = []) {
  calendarListEl.innerHTML = calendars
    .map(
      (c) => `
      <label>
        <input type="checkbox" value="${c.href}" data-name="${c.displayName}"
          data-subscription="${c.isSubscription ? "1" : ""}" data-source="${c.sourceUrl || ""}" data-color="${c.color}"
          ${selectedHrefs.includes(c.href) ? "checked" : ""} />
        <span class="cal-swatch" style="background-color:${c.color}"></span>
        ${c.displayName}${c.isSubscription ? " (external)" : ""}
      </label>`
    )
    .join("");
  calendarsFieldEl.hidden = false;
}

function getCheckedCalendars() {
  return Array.from(calendarListEl.querySelectorAll('input[type="checkbox"]:checked')).map((cb) => ({
    href: cb.value,
    displayName: cb.dataset.name,
    isSubscription: cb.dataset.subscription === "1",
    sourceUrl: cb.dataset.source || null,
    color: cb.dataset.color,
  }));
}

// Single toggle button: Connect (filled accent) when idle, Disconnect (filled red) when connected.
function updateConnectButton(nc) {
  connectBtn.classList.toggle("btn-primary", !nc);
  connectBtn.classList.toggle("btn-danger", !!nc);
  connectBtn.textContent = nc ? "Disconnect" : "Connect with Nextcloud login";
}

function updateCurrentText(nc) {
  updateConnectButton(nc);
  baseUrlHintEl.hidden = !!nc;
  if (!nc) {
    setCurrentStatus(currentEl, "neutral", "Not connected yet.");
    return;
  }
  const names = (nc.calendars || []).map((c) => c.displayName).join(", ") || "no calendars checked yet";
  setCurrentStatus(currentEl, "connected", `Connected to ${nc.baseUrl} as ${nc.username} — using ${names}.`);
}

// If we already have credentials, refresh the calendar list directly
// — no need to redo the login flow.
async function loadExisting() {
  const settings = await storage.getSettings();
  const nc = settings.nextcloud;
  if (!nc) {
    updateCurrentText(null);
    baseUrlInput.value = "";
    return;
  }

  baseUrlInput.value = nc.baseUrl;
  updateCurrentText(nc);
  pendingCreds = { baseUrl: nc.baseUrl, username: nc.username, appPassword: nc.appPassword };

  showStatus("Loading calendars…", false);
  try {
    const calendars = await listCalendars(pendingCreds);
    const selectedHrefs = (nc.calendars || []).map((c) => c.href);
    populateCalendarList(calendars, selectedHrefs);

    // Re-sync saved calendar metadata (colors, etc.) with what the server has now.
    const refreshedSelected = calendars.filter((c) => selectedHrefs.includes(c.href));
    if (JSON.stringify(refreshedSelected) !== JSON.stringify(nc.calendars || [])) {
      const nextcloud = { ...pendingCreds, calendars: refreshedSelected };
      await storage.setSettings({ nextcloud });
      await storage.invalidateEventCache();
      updateCurrentText(nextcloud);
    }

    showStatus("", false);
  } catch (err) {
    setCurrentStatus(
      currentEl,
      "warning",
      `Connected to ${nc.baseUrl} as ${nc.username}, but couldn't refresh the calendar list (${err.message}).`
    );
    showStatus("Could not refresh calendars. Try disconnecting and connecting again.", true);
  }
}

async function disconnect() {
  await storage.setSettings({ nextcloud: null });
  await storage.invalidateEventCache();
  calendarsFieldEl.hidden = true;
  calendarListEl.innerHTML = "";
  pendingCreds = null;
  updateCurrentText(null);
  baseUrlInput.value = "";
  showStatus("Disconnected. Calendar events cleared from the new tab page.", false);
}

connectBtn.addEventListener("click", async () => {
  // When connected (or mid-configuration), the same button acts as Disconnect.
  const current = await storage.getSettings();
  if (current.nextcloud || pendingCreds) {
    await disconnect();
    return;
  }

  const baseUrl = baseUrlInput.value.trim().replace(/\/+$/, "");
  if (!baseUrl) {
    showStatus("Enter your Nextcloud server URL first.", true);
    return;
  }

  let origin;
  try {
    origin = new URL(baseUrl).origin + "/*";
  } catch {
    showStatus("Enter a valid URL, e.g. https://cloud.example.com", true);
    return;
  }

  connectBtn.disabled = true;
  cancelled = false;
  cancelBtn.hidden = false;
  showStatus("Requesting permission…", false);

  try {
    const granted = await chrome.permissions.request({ origins: [origin] });
    if (!granted) {
      showStatus("Permission not granted — can't reach that server.", true);
      return;
    }

    showStatus("Starting login…", false);
    const flow = await startLoginFlow(baseUrl);
    window.open(flow.login, "_blank", "noopener");
    showStatus("Waiting for you to log in and approve in the opened tab…", false);

    const { server, loginName, appPassword } = await pollLoginFlow(flow.poll, {}, () => cancelled);
    const finalBaseUrl = server.replace(/\/+$/, "");

    showStatus("Logged in. Looking up calendars…", false);
    const calendars = await listCalendars({ baseUrl: finalBaseUrl, username: loginName, appPassword });
    if (calendars.length === 0) {
      showStatus("Logged in, but no calendars with events were found.", true);
      return;
    }

    const existing = await storage.getSettings();
    const previousHrefs =
      existing.nextcloud && existing.nextcloud.baseUrl === finalBaseUrl
        ? (existing.nextcloud.calendars || []).map((c) => c.href)
        : [];
    populateCalendarList(calendars, previousHrefs);
    pendingCreds = { baseUrl: finalBaseUrl, username: loginName, appPassword };
    updateConnectButton(pendingCreds);
    showStatus(`Connected as ${loginName}.`, false);
  } catch (err) {
    if (err.message === "cancelled") {
      showStatus("Login cancelled.", false);
    } else {
      showStatus(err.message || "Could not connect.", true);
    }
  } finally {
    connectBtn.disabled = false;
    cancelBtn.hidden = true;
  }
});

cancelBtn.addEventListener("click", () => {
  cancelled = true;
});

calendarListEl.addEventListener("change", async () => {
  if (!pendingCreds) return;
  const calendars = getCheckedCalendars();

  // Subscription calendars need their own origin permission.
  const warnings = [];
  for (const cal of calendars.filter((c) => c.isSubscription && c.sourceUrl)) {
    let origin;
    try {
      origin = new URL(cal.sourceUrl).origin + "/*";
    } catch {
      continue;
    }
    const granted = await chrome.permissions.request({ origins: [origin] });
    if (!granted) warnings.push(cal.displayName);
  }

  const nextcloud = { ...pendingCreds, calendars };
  await storage.setSettings({ nextcloud });
  await storage.invalidateEventCache();
  updateCurrentText(nextcloud);

  if (warnings.length) {
    showStatus(`Saved, but permission for "${warnings.join(", ")}" was not granted — events won't show.`, true);
  } else {
    showStatus(
      calendars.length
        ? `Saved. Calendar will merge ${calendars.length} calendar(s).`
        : "Saved. No calendars checked — widget will show as unconfigured.",
      false
    );
  }
});

loadExisting();

// ---------- Widgets ----------

const WIDGET_LABELS = {
  calendar: "Calendar",
  tasks: "Tasks",
  notes: "Notes",
  topSites: "Most visited",
  history: "History",
  bookmarks: "Bookmarks",
};

const widgetToggleListEl = document.getElementById("widget-toggle-list");
const nextcloudSettingsCardEl = document.getElementById("nextcloud-settings-card");

let widgetEnabled = {};

function updateServiceCardVisibility(enabled) {
  nextcloudSettingsCardEl.hidden = !enabled.calendar;
}

function renderWidgetToggles(enabled, order) {
  widgetEnabled = enabled;

  // Same FLIP animation Tasks uses: record old positions, rebuild, animate
  // each row from where it used to be.
  const firstRects = new Map();
  for (const el of widgetToggleListEl.querySelectorAll(".widget-row")) {
    firstRects.set(el.dataset.widgetId, el.getBoundingClientRect());
  }

  widgetToggleListEl.innerHTML = order
    .filter(isWidgetAvailable)
    .map(
      (id) => `
      <div class="widget-row" draggable="true" data-widget-id="${id}">
        <span class="widget-drag-handle" aria-hidden="true">⠿</span>
        <label>
          <input type="checkbox" data-widget-id="${id}" ${enabled[id] ? "checked" : ""} />
          ${WIDGET_LABELS[id]}
        </label>
      </div>`
    )
    .join("");

  for (const el of widgetToggleListEl.querySelectorAll(".widget-row")) {
    const before = firstRects.get(el.dataset.widgetId);
    if (!before) continue; // new row -- nothing to animate from
    const after = el.getBoundingClientRect();
    const dx = before.left - after.left;
    const dy = before.top - after.top;
    if (!dx && !dy) continue;

    el.style.transition = "none";
    el.style.transform = `translate(${dx}px, ${dy}px)`;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        el.style.transition = "transform 220ms ease";
        el.style.transform = "";
      });
    });
  }

  updateServiceCardVisibility(enabled);
}

async function loadWidgetToggles() {
  const { enabled, order } = await storage.getWidgetConfig();
  renderWidgetToggles(enabled, order);
}

widgetToggleListEl.addEventListener("change", async (e) => {
  if (e.target.type !== "checkbox") return;
  const nextEnabled = { ...widgetEnabled, [e.target.dataset.widgetId]: e.target.checked };
  widgetEnabled = nextEnabled;
  await storage.setWidgetConfig({ enabled: nextEnabled });
  updateServiceCardVisibility(nextEnabled);
});

// Same drag/drop flow as Tasks: highlight the target while dragging, then
// reorder the saved array and re-render with the FLIP animation on drop.
let draggedWidgetId = null;

function clearWidgetDragState() {
  draggedWidgetId = null;
  widgetToggleListEl.querySelectorAll(".widget-row").forEach((el) => {
    el.classList.remove("dragging", "drag-over", "drag-before", "drag-after");
  });
}

widgetToggleListEl.addEventListener("dragstart", (e) => {
  const row = e.target.closest(".widget-row");
  if (!row) return;
  draggedWidgetId = row.dataset.widgetId;
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", draggedWidgetId);
  requestAnimationFrame(() => row.classList.add("dragging"));
});

widgetToggleListEl.addEventListener("dragend", clearWidgetDragState);

widgetToggleListEl.addEventListener("dragover", (e) => {
  if (!draggedWidgetId) return;
  e.preventDefault();
  const row = e.target.closest(".widget-row");
  if (!row || row.dataset.widgetId === draggedWidgetId) return;

  const rows = Array.from(widgetToggleListEl.querySelectorAll(".widget-row"));
  rows.forEach((el) => el.classList.remove("drag-over", "drag-before", "drag-after"));

  // Task-style splice puts the dragged row after the target when moving down,
  // before it when moving up. Show that same side so the feedback is accurate.
  const fromIndex = rows.findIndex((el) => el.dataset.widgetId === draggedWidgetId);
  const toIndex = rows.indexOf(row);
  row.classList.add("drag-over", fromIndex < toIndex ? "drag-after" : "drag-before");
});

widgetToggleListEl.addEventListener("drop", async (e) => {
  e.preventDefault();
  const id = draggedWidgetId;
  const targetRow = e.target.closest(".widget-row");
  clearWidgetDragState();
  if (!targetRow || !id || targetRow.dataset.widgetId === id) return;

  const order = Array.from(widgetToggleListEl.querySelectorAll(".widget-row")).map((row) => row.dataset.widgetId);
  const fromIndex = order.indexOf(id);
  const toIndex = order.indexOf(targetRow.dataset.widgetId);
  if (fromIndex === -1 || toIndex === -1) return;

  const [moved] = order.splice(fromIndex, 1);
  order.splice(toIndex, 0, moved);

  // Render immediately like Tasks, then persist in the background.
  renderWidgetToggles(widgetEnabled, order);
  await storage.setWidgetConfig({ order });
});

loadWidgetToggles();

const searchBarToggleEl = document.getElementById("search-bar-toggle");

async function loadSearchBarToggle() {
  const settings = await storage.getSettings();
  searchBarToggleEl.checked = settings.showSearchBar !== false;
}

searchBarToggleEl.addEventListener("change", () => {
  storage.setSettings({ showSearchBar: searchBarToggleEl.checked });
});

loadSearchBarToggle();

const searchSuggestionsToggleEl = document.getElementById("search-suggestions-toggle");

async function loadSearchSuggestionsToggle() {
  const settings = await storage.getSettings();
  searchSuggestionsToggleEl.checked = settings.showSearchSuggestions !== false;
}

searchSuggestionsToggleEl.addEventListener("change", () => {
  storage.setSettings({ showSearchSuggestions: searchSuggestionsToggleEl.checked });
});

loadSearchSuggestionsToggle();

// ---------- Hidden links ----------

document.getElementById("reset-dismissed-btn").addEventListener("click", () => {
  storage.clearDismissedLinks();
});

