import { escapeHTML, highlightTokens, scoreMatch, searchTokens } from "./linkSearch.js";
import { installListNavigation } from "./linkListNav.js";
import { ROW_BATCH, attachListHandlers, rowsHTML } from "./linkRows.js";

const CLEAR_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6L6 18M6 6l12 12"/></svg>`;

function faviconURL(pageUrl) {
  return `chrome-extension://${chrome.runtime.id}/_favicon/?pageUrl=${encodeURIComponent(pageUrl)}&size=32`;
}

function hostFromURL(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function shellHTML() {
  return `
    <div class="links-header">
      <h2>Bookmarks</h2>
      <div class="links-search-field">
        <input class="links-search" type="search" placeholder="Search bookmarks" aria-label="Search bookmarks" autocomplete="off" />
        <button type="button" class="search-clear links-clear" aria-label="Clear bookmarks search" title="Clear" hidden>${CLEAR_ICON}</button>
      </div>
    </div>
    <ul class="links-list"></ul>
  `;
}

function itemHTML(bookmark, tokens, phrase) {
  const host = hostFromURL(bookmark.url);
  const label = bookmark.title || host;
  return `
    <li class="links-row" data-id="${escapeHTML(bookmark.id)}">
      <a class="links-item" href="${escapeHTML(bookmark.url)}" title="${escapeHTML(label)}\n${escapeHTML(bookmark.url)}">
        <span class="links-icon">
          <img src="${faviconURL(bookmark.url)}" alt="" loading="lazy" decoding="async" />
        </span>
        <div class="links-detail">
          <span class="links-text">${highlightTokens(label, tokens, phrase)}</span>
        </div>
      </a>
      <button type="button" class="card-close" aria-label="Remove ${escapeHTML(label)}" title="Remove">${CLEAR_ICON}</button>
    </li>`;
}

async function loadBookmarks() {
  const roots = await chrome.bookmarks.getTree();
  const bookmarks = [];

  function walk(nodes) {
    for (const node of nodes) {
      if (node.url) bookmarks.push(node);
      if (node.children) walk(node.children);
    }
  }
  walk(roots);

  // Newest first. Identical URLs bookmarked in several folders stay as separate
  // rows on purpose: each is a real bookmark, so the card mirrors the tree.
  return bookmarks.sort((a, b) => (b.dateAdded || 0) - (a.dateAdded || 0));
}

export async function initBookmarks(root) {
  root.innerHTML = shellHTML();
  const list = root.querySelector(".links-list");
  const search = root.querySelector(".links-search");
  const clearBtn = root.querySelector(".links-clear");
  installListNavigation(root, list, search);

  const results = await loadBookmarks();
  let renderLimit = ROW_BATCH;
  let currentTokens = [];
  let currentPhrase = "";

  function matchesFor(tokens, phrase) {
    if (!tokens.length) return results;
    return results
      .map((bookmark, index) => ({
        bookmark,
        index,
        score: scoreMatch(bookmark.title || hostFromURL(bookmark.url), tokens, phrase),
      }))
      .filter(({ score }) => Number.isFinite(score))
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .map(({ bookmark }) => bookmark);
  }

  function render(pages, tokens, phrase, preserveScroll = false) {
    currentTokens = tokens;
    currentPhrase = phrase;
    const scrollTop = list.scrollTop;

    if (pages.length === 0) {
      list.innerHTML = tokens.length
        ? '<li class="links-empty">No matching bookmarks.</li>'
        : '<li class="links-empty">No bookmarks yet.</li>';
      return;
    }

    list.innerHTML = rowsHTML(
      pages,
      renderLimit,
      (bookmark) => itemHTML(bookmark, tokens, phrase),
      tokens.length ? "matches" : "bookmarks"
    );
    if (preserveScroll) list.scrollTop = scrollTop;
  }

  function renderCurrent(preserveScroll = false) {
    render(matchesFor(currentTokens, currentPhrase), currentTokens, currentPhrase, preserveScroll);
  }

  attachListHandlers(list, {
    onShowMore: () => {
      renderLimit += ROW_BATCH;
      renderCurrent(true);
    },
    onRemove: async (row) => {
      // Each row is one bookmark node, so only that node is removed — a copy of
      // the same URL in another folder stays in the list.
      await chrome.bookmarks.remove(row.dataset.id);
      const index = results.findIndex((bookmark) => bookmark.id === row.dataset.id);
      if (index !== -1) results.splice(index, 1);
      row.remove();
    },
  });

  search.addEventListener("input", () => {
    clearBtn.hidden = search.value.length === 0;
    const phrase = search.value.trim().toLowerCase();
    const tokens = searchTokens(phrase);
    renderLimit = ROW_BATCH;
    render(matchesFor(tokens, phrase), tokens, phrase);
    list.scrollTop = 0;
  });

  clearBtn.addEventListener("click", () => {
    search.value = "";
    clearBtn.hidden = true;
    search.dispatchEvent(new Event("input"));
    search.focus();
  });

  render(results, "");
}
