import * as storage from "./storage.js";
import { monthKeyFor, refreshMonth } from "./eventsSync.js";

function shellHTML() {
  return `
    <div class="card-header">
      <h2 class="sr-only">Calendar</h2>
      <div class="cal-nav">
        <button type="button" data-action="prev" aria-label="Previous month">‹</button>
        <span class="cal-month-label"></span>
        <button type="button" data-action="next" aria-label="Next month">›</button>
        <button type="button" class="refresh-btn" data-action="refresh" aria-label="Refresh events" title="Refresh"><svg class="refresh-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-9-9c2.5 0 4.9 1 6.7 2.7L21 8"/><path d="M21 3v5h-5"/></svg></button>
      </div>
    </div>
    <p class="cal-empty" hidden>Connect your Nextcloud calendar in <a href="#" data-action="open-settings">settings</a>.</p>
    <p class="cal-error" hidden></p>
    <div class="cal-grid"></div>
    <div class="cal-agenda">
      <div class="cal-agenda-date"></div>
      <div class="cal-agenda-list"></div>
    </div>
  `;
}

function addDays(date, n) {
  const d = new Date(date.getTime());
  d.setDate(d.getDate() + n);
  return d;
}

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function weekdayLabels(weekStart) {
  const base = new Date(2023, 0, 1); // a Sunday
  const labels = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(base);
    d.setDate(base.getDate() + ((weekStart + i) % 7));
    labels.push(new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(d));
  }
  return labels;
}

function monthLabel(year, month) {
  return new Date(year, month, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

function deserializeOccurrences(raw) {
  return raw.map((o) => ({ ...o, start: new Date(o.start), end: new Date(o.end) }));
}

function monthOffset(year, month, delta) {
  const d = new Date(year, month + delta, 1);
  return { year: d.getFullYear(), month: d.getMonth() };
}

/** Returns { events, stale, failedCalendars }. stale means the cache was
 *  expired — paint now, refresh in the background. */
async function loadMonthEvents(year, month, settings, forceRefresh) {
  if (!forceRefresh) {
    const cached = await storage.getCachedEventsEntry(monthKeyFor(year, month));
    if (cached) return { events: deserializeOccurrences(cached.events), stale: cached.stale, failedCalendars: [] };
  }
  const { events, failedCalendars } = await refreshMonth(year, month, settings);
  return { events, stale: false, failedCalendars };
}

function occOnDay(occ, date) {
  const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dayEnd = addDays(dayStart, 1);
  if (occ.end <= occ.start) {
    // Zero-duration events (e.g. "due at" deadlines) are a single instant,
    // not a range — plain overlap test fails when the instant is on a boundary.
    return occ.start >= dayStart && occ.start < dayEnd;
  }
  return occ.start < dayEnd && occ.end > dayStart;
}

function formatAgendaDate(date) {
  return date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
}

function formatTime(date) {
  return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

export async function initCalendar(root, initialSettings) {
  root.innerHTML = shellHTML();

  const monthLabelEl = root.querySelector(".cal-month-label");
  const gridEl = root.querySelector(".cal-grid");
  const emptyEl = root.querySelector(".cal-empty");
  const errorEl = root.querySelector(".cal-error");
  const agendaDateEl = root.querySelector(".cal-agenda-date");
  const agendaListEl = root.querySelector(".cal-agenda-list");

  const today = new Date();
  let viewYear = today.getFullYear();
  let viewMonth = today.getMonth();
  let selectedDate = today;
  let monthEvents = [];
  let adjacentEventsByMonth = new Map();
  let renderToken = 0; // bumped on each render so stale background refreshs are discarded

  root.querySelector('[data-action="prev"]').addEventListener("click", () => shiftMonth(-1));
  root.querySelector('[data-action="next"]').addEventListener("click", () => shiftMonth(1));
  const refreshBtn = root.querySelector('[data-action="refresh"]');
  refreshBtn.addEventListener("click", async () => {
    refreshBtn.classList.add("is-spinning");
    // Keep the spinner visible long enough to be seen even on fast refreshes.
    const started = Date.now();
    try {
      await render(true);
    } finally {
      const elapsed = Date.now() - started;
      await new Promise((r) => setTimeout(r, Math.max(0, 400 - elapsed)));
      refreshBtn.classList.remove("is-spinning");
    }
  });
  root.querySelector('[data-action="open-settings"]').addEventListener("click", (e) => {
    e.preventDefault();
    location.assign(chrome.runtime.getURL("options.html"));
  });

  async function shiftMonth(delta) {
    viewMonth += delta;
    if (viewMonth < 0) {
      viewMonth = 11;
      viewYear--;
    } else if (viewMonth > 11) {
      viewMonth = 0;
      viewYear++;
    }
    await render();
  }

  function renderGrid(weekStart) {
    gridEl.innerHTML = "";
    for (const label of weekdayLabels(weekStart)) {
      const el = document.createElement("div");
      el.className = "cal-weekday";
      el.textContent = label;
      gridEl.appendChild(el);
    }

    const firstOfMonth = new Date(viewYear, viewMonth, 1);
    const firstWeekday = firstOfMonth.getDay();
    const offset = (firstWeekday - weekStart + 7) % 7;
    const totalDays = new Date(viewYear, viewMonth + 1, 0).getDate();
    const totalCells = Math.ceil((offset + totalDays) / 7) * 7;
    const gridEvents = [...monthEvents, ...[...adjacentEventsByMonth.values()].flat()];

    for (let i = 0; i < totalCells; i++) {
      const date = new Date(viewYear, viewMonth, 1 - offset + i);
      const el = document.createElement("div");
      el.className = "cal-day";
      if (date.getMonth() !== viewMonth) el.classList.add("is-outside");
      if (sameDay(date, today)) el.classList.add("is-today");
      if (sameDay(date, selectedDate)) el.classList.add("is-selected");
      el.textContent = date.getDate();

      const dayColors = new Map();
      for (const occ of gridEvents) {
        if (occOnDay(occ, date)) dayColors.set(occ.calendarName, occ.calendarColor || "var(--accent)");
      }
      if (dayColors.size > 0) {
        const dotsWrap = document.createElement("span");
        dotsWrap.className = "dots";
        for (const color of dayColors.values()) {
          const dot = document.createElement("span");
          dot.className = "dot";
          dot.style.backgroundColor = color;
          dotsWrap.appendChild(dot);
        }
        el.appendChild(dotsWrap);
      }

      el.addEventListener("click", () => {
        selectedDate = date;
        if (date.getMonth() !== viewMonth) {
          viewMonth = date.getMonth();
          viewYear = date.getFullYear();
          render();
        } else {
          renderGrid(weekStart);
          renderAgenda();
        }
      });

      gridEl.appendChild(el);
    }
  }

  function renderAgenda() {
    agendaDateEl.textContent = formatAgendaDate(selectedDate);
    const dayEvents = monthEvents
      .filter((occ) => occOnDay(occ, selectedDate))
      .sort((a, b) => {
        if (a.allDay !== b.allDay) return a.allDay ? 1 : -1;
        return a.start - b.start;
      });

    if (dayEvents.length === 0) {
      agendaListEl.innerHTML = '<p class="agenda-empty">No events.</p>';
      return;
    }

    agendaListEl.innerHTML = "";
    for (const occ of dayEvents) {
      const item = document.createElement("div");
      item.className = "agenda-item";
      const time = document.createElement("span");
      time.className = "time";
      time.textContent = occ.allDay ? "All day" : formatTime(occ.start);
      const details = document.createElement("span");
      const showCalendarTag = new Set(monthEvents.map((e) => e.calendarName)).size > 1;
      const swatch = `<span class="cal-swatch" style="background-color:${escapeHTML(occ.calendarColor || "var(--accent)")}"></span>`;
      details.innerHTML =
        `<span class="title">${escapeHTML(occ.summary || "(untitled)")}</span>` +
        (occ.location ? `<br><span class="location">${escapeHTML(occ.location)}</span>` : "") +
        (showCalendarTag ? `<br><span class="location">${swatch}${escapeHTML(occ.calendarName)}</span>` : "");
      item.appendChild(time);
      item.appendChild(details);
      agendaListEl.appendChild(item);
    }
  }

  function escapeHTML(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  // Non-blocking: failed calendars show last-known events instead of nothing.
  function showPartialFailure(failedCalendars) {
    if (failedCalendars && failedCalendars.length) {
      errorEl.hidden = false;
      errorEl.textContent = `Could not refresh: ${failedCalendars.join(", ")}. Showing last known events.`;
    } else {
      errorEl.hidden = true;
    }
  }

  // Outside-month cells need their own month's events; the current month's
  // cache stops at the month boundary, so leading/trailing days look empty.
  async function loadAdjacentEvents(year, month, settings, token, weekStart) {
    const neighbors = [monthOffset(year, month, -1), monthOffset(year, month, 1)];
    const loaded = await Promise.all(
      neighbors.map(async (n) => {
        try {
          return await loadMonthEvents(n.year, n.month, settings, false);
        } catch (err) {
          console.warn(`Could not load events for ${monthKeyFor(n.year, n.month)}:`, err);
          return { events: [], stale: false, failedCalendars: [] };
        }
      })
    );
    if (token !== renderToken) return;

    adjacentEventsByMonth = new Map(
      neighbors.map((n, i) => [monthKeyFor(n.year, n.month), loaded[i].events])
    );
    renderGrid(weekStart);

    neighbors.forEach((n, i) => {
      if (!loaded[i].stale) return;
      const key = monthKeyFor(n.year, n.month);
      refreshMonth(n.year, n.month, settings)
        .then(({ events }) => {
          if (token !== renderToken) return;
          adjacentEventsByMonth.set(key, events);
          renderGrid(weekStart);
        })
        .catch((err) => {
          console.warn(`Background refresh for ${key} failed:`, err);
        });
    });
  }

  async function render(forceRefresh = false, presetSettings = null) {
    const settings = presetSettings || (await storage.getSettings());
    monthLabelEl.textContent = monthLabel(viewYear, viewMonth);

    const connected = !!(settings.nextcloud && settings.nextcloud.calendars && settings.nextcloud.calendars.length);
    const weekStart = settings.weekStart ?? 1;
    // Clear both sets before painting so navigating months never shows dots
    // from the month that was previously on screen.
    monthEvents = [];
    adjacentEventsByMonth = new Map();

    // The day grid works even without Nextcloud — only events need it.
    emptyEl.hidden = connected;
    errorEl.hidden = true;
    renderGrid(weekStart);
    renderAgenda();

    if (!connected) return;

    const token = ++renderToken;
    const year = viewYear;
    const month = viewMonth;

    // Neighboring months load in parallel with the visible month and fill in
    // dots on the outside dates once ready; they never drive the agenda.
    void loadAdjacentEvents(year, month, settings, token, weekStart);

    try {
      const loaded = await loadMonthEvents(year, month, settings, forceRefresh);
      if (token !== renderToken) return;
      const { events, stale, failedCalendars } = loaded;
      monthEvents = events;
      showPartialFailure(failedCalendars);
      renderGrid(weekStart);
      renderAgenda();

      if (stale) {
        // Paint cached data now, refresh in background.
        refreshMonth(year, month, settings)
          .then(({ events: fresh, failedCalendars: freshFailed }) => {
            if (token !== renderToken) return; // user navigated away before this landed
            monthEvents = fresh;
            showPartialFailure(freshFailed);
            renderGrid(weekStart);
            renderAgenda();
          })
          .catch((err) => {
            console.warn(`Background refresh for ${monthKeyFor(year, month)} failed:`, err);
          });
      }
    } catch (err) {
      errorEl.hidden = false;
      errorEl.textContent = err.message || "Could not load events.";
      monthEvents = [];
      renderGrid(weekStart);
      renderAgenda();
    }
  }

  await render(false, initialSettings);
}
