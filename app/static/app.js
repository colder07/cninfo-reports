const KIND_TABS = [
  { id: "all", label: "全部文件" },
  { id: "full", label: "年报正文" },
  { id: "revision", label: "修订/更新" },
  { id: "summary", label: "年报摘要" },
  { id: "english", label: "英文版" },
  { id: "notice", label: "相关公告" },
];

const BADGE_CLASS = {
  full: "badge-full",
  revision: "badge-revision",
  summary: "badge-summary",
  english: "badge-english",
  notice: "badge-notice",
};

const RECENT_STORAGE_KEY = "cninfo_recent_stocks_v1";
const WATCHLIST_STORAGE_KEY = "cninfo_watchlist_v1";
const WATCHLIST_OPEN_KEY = "cninfo_watchlist_open_v1";
const THEME_STORAGE_KEY = "cninfo_theme_v1";
const DEFAULT_GROUP_ID = "default";

const state = {
  company: null,
  meta: null,
  stats: null,
  reports: [],
  activeKind: "all",
  titleFilter: "",
  yearFilter: "",
  sortOrder: "desc",
  selectedIds: new Set(),
  acItems: [],
  acIndex: -1,
  watchlist: { groups: [{ id: DEFAULT_GROUP_ID, name: "默认自选" }], items: [] },
  activeWatchGroupId: "all",
  watchlistOpen: false,
  groupEditorMode: null, // "create" | "rename" | null
};

const el = {
  brandHomeLink: document.getElementById("brandHomeLink"),
  themeToggle: document.getElementById("themeToggle"),
  watchlistToggleBtn: document.getElementById("watchlistToggleBtn"),
  watchlistTotalBadge: document.getElementById("watchlistTotalBadge"),
  searchForm: document.getElementById("searchForm"),
  stockInput: document.getElementById("stockInput"),
  clearInputBtn: document.getElementById("clearInputBtn"),
  searchSubmitBtn: document.getElementById("searchSubmitBtn"),
  acDropdown: document.getElementById("autocompleteDropdown"),
  popularChips: document.getElementById("popularChips"),
  recentStrip: document.getElementById("recentStrip"),
  recentChips: document.getElementById("recentChips"),
  clearRecentBtn: document.getElementById("clearRecentBtn"),
  watchlistSection: document.getElementById("watchlistSection"),
  watchlistCountPill: document.getElementById("watchlistCountPill"),
  newGroupToggleBtn: document.getElementById("newGroupToggleBtn"),
  renameGroupBtn: document.getElementById("renameGroupBtn"),
  deleteGroupBtn: document.getElementById("deleteGroupBtn"),
  collapseWatchlistBtn: document.getElementById("collapseWatchlistBtn"),
  groupEditorForm: document.getElementById("groupEditorForm"),
  groupNameInput: document.getElementById("groupNameInput"),
  groupCancelBtn: document.getElementById("groupCancelBtn"),
  watchlistGroupTabs: document.getElementById("watchlistGroupTabs"),
  watchlistGrid: document.getElementById("watchlistGrid"),
  watchlistEmpty: document.getElementById("watchlistEmpty"),
  statusSection: document.getElementById("statusSection"),
  resultsWorkspace: document.getElementById("resultsWorkspace"),
  companyCard: document.getElementById("companyCard"),
  kindTabs: document.getElementById("kindTabs"),
  titleFilterInput: document.getElementById("titleFilterInput"),
  yearFilterSelect: document.getElementById("yearFilterSelect"),
  sortOrderSelect: document.getElementById("sortOrderSelect"),
  selectAllCheckbox: document.getElementById("selectAllCheckbox"),
  batchDownloadBtn: document.getElementById("batchDownloadBtn"),
  batchDownloadLabel: document.getElementById("batchDownloadLabel"),
  reportsTbody: document.getElementById("reportsTbody"),
  emptyFilterState: document.getElementById("emptyFilterState"),
  previewModal: document.getElementById("previewModal"),
  previewTitle: document.getElementById("previewTitle"),
  previewBadge: document.getElementById("previewBadge"),
  previewFrame: document.getElementById("previewFrame"),
  previewDownloadLink: document.getElementById("previewDownloadLink"),
  previewExternalLink: document.getElementById("previewExternalLink"),
  closePreviewBtn: document.getElementById("closePreviewBtn"),
  toast: document.getElementById("toast"),
};

let acDebounceTimer = null;
let toastTimer = null;

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showToast(message) {
  el.toast.textContent = message;
  el.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.classList.add("hidden");
  }, 3000);
}

function initTheme() {
  const saved = localStorage.getItem(THEME_STORAGE_KEY);
  const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  const theme = saved || (prefersDark ? "dark" : "light");
  if (theme === "dark") {
    document.documentElement.setAttribute("data-theme", "dark");
  }
}

function toggleTheme() {
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  const next = isDark ? "light" : "dark";
  if (next === "dark") {
    document.documentElement.setAttribute("data-theme", "dark");
  } else {
    document.documentElement.removeAttribute("data-theme");
  }
  localStorage.setItem(THEME_STORAGE_KEY, next);
}

/* Recent Query History */
function loadRecentStocks() {
  try {
    const raw = localStorage.getItem(RECENT_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveRecentStock(company) {
  if (!company?.code) return;
  const existing = loadRecentStocks().filter((item) => item.code !== company.code);
  const next = [
    {
      code: company.code,
      name: company.name,
      org_id: company.org_id || "",
      type: company.type || "shj",
    },
    ...existing,
  ].slice(0, 6);
  localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
  renderRecentChips();
}

function clearRecentStocks() {
  localStorage.removeItem(RECENT_STORAGE_KEY);
  renderRecentChips();
  showToast("已清空最近查询记录");
}

function renderRecentChips() {
  const items = loadRecentStocks();
  if (!items.length) {
    el.recentStrip.classList.add("hidden");
    el.recentChips.innerHTML = "";
    return;
  }
  el.recentStrip.classList.remove("hidden");
  el.recentChips.innerHTML = items
    .map(
      (item) =>
        `<button type="button" class="chip" data-code="${escapeHtml(item.code)}" data-name="${escapeHtml(item.name)}" data-org="${escapeHtml(item.org_id)}" data-type="${escapeHtml(item.type)}">${escapeHtml(item.code)} ${escapeHtml(item.name)}</button>`
    )
    .join("");
}

/* Watchlist & Grouping */
function loadWatchlist() {
  try {
    const raw = localStorage.getItem(WATCHLIST_STORAGE_KEY);
    if (!raw) {
      return { groups: [{ id: DEFAULT_GROUP_ID, name: "默认自选" }], items: [] };
    }
    const parsed = JSON.parse(raw);
    const groups = Array.isArray(parsed.groups) ? parsed.groups : [];
    if (!groups.some((g) => g.id === DEFAULT_GROUP_ID)) {
      groups.unshift({ id: DEFAULT_GROUP_ID, name: "默认自选" });
    }
    const groupIds = new Set(groups.map((g) => g.id));
    const normalized = (Array.isArray(parsed.items) ? parsed.items : []).map((it) => ({
      ...it,
      pinned: Boolean(it.pinned),
      groupId: groupIds.has(it.groupId) ? it.groupId : DEFAULT_GROUP_ID,
    }));
    const items = [
      ...normalized.filter((it) => it.pinned),
      ...normalized.filter((it) => !it.pinned),
    ];
    return { groups, items };
  } catch {
    return { groups: [{ id: DEFAULT_GROUP_ID, name: "默认自选" }], items: [] };
  }
}

function saveWatchlist() {
  localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(state.watchlist));
}

function initWatchlist() {
  state.watchlist = loadWatchlist();
  const savedOpen = localStorage.getItem(WATCHLIST_OPEN_KEY);
  state.watchlistOpen =
    savedOpen !== null ? savedOpen === "1" : state.watchlist.items.length > 0;
  renderWatchlist();
}

function setWatchlistOpen(open) {
  state.watchlistOpen = open;
  localStorage.setItem(WATCHLIST_OPEN_KEY, open ? "1" : "0");
  renderWatchlist();
}

function getWatchItem(code) {
  return state.watchlist.items.find((it) => it.code === code) || null;
}

function getGroupName(groupId) {
  return state.watchlist.groups.find((g) => g.id === groupId)?.name || "默认自选";
}

function addOrUpdateWatchItem(company, meta, groupId) {
  if (!company?.code) return;
  const targetGroupId = state.watchlist.groups.some((g) => g.id === groupId)
    ? groupId
    : DEFAULT_GROUP_ID;
  const existing = getWatchItem(company.code);
  if (existing) {
    existing.groupId = targetGroupId;
    existing.name = meta?.canonical_name || company.name || existing.name;
    existing.board = meta?.board || existing.board || "";
    showToast(`已将 ${existing.name} 移动至「${getGroupName(targetGroupId)}」`);
  } else {
    const newItem = {
      code: company.code,
      name: meta?.canonical_name || company.name || company.code,
      org_id: company.org_id || "",
      type: company.type || "shj",
      category: company.category || "A股",
      board: meta?.board || "",
      groupId: targetGroupId,
      pinned: false,
      addedAt: Date.now(),
    };
    const firstUnpinnedIdx = state.watchlist.items.findIndex((it) => !it.pinned);
    if (firstUnpinnedIdx === -1) {
      state.watchlist.items.push(newItem);
    } else {
      state.watchlist.items.splice(firstUnpinnedIdx, 0, newItem);
    }
    state.watchlistOpen = true;
    localStorage.setItem(WATCHLIST_OPEN_KEY, "1");
    showToast(`已将 ${company.name} 加入「${getGroupName(targetGroupId)}」`);
  }
  saveWatchlist();
  renderWatchlist();
  if (state.company) renderCompanyCard();
}

function togglePinWatchItem(code) {
  const idx = state.watchlist.items.findIndex((it) => it.code === code);
  if (idx < 0) return;
  const [item] = state.watchlist.items.splice(idx, 1);
  item.pinned = !item.pinned;

  if (item.pinned) {
    state.watchlist.items.unshift(item);
    showToast(`已置顶 ${item.name}`);
  } else {
    const firstUnpinnedIdx = state.watchlist.items.findIndex((it) => !it.pinned);
    if (firstUnpinnedIdx === -1) {
      state.watchlist.items.push(item);
    } else {
      state.watchlist.items.splice(firstUnpinnedIdx, 0, item);
    }
    showToast(`已取消置顶 ${item.name}`);
  }

  saveWatchlist();
  renderWatchlist();
  if (state.company?.code === code) renderCompanyCard();
}

function removeWatchItem(code) {
  const target = getWatchItem(code);
  if (!target) return;
  state.watchlist.items = state.watchlist.items.filter((it) => it.code !== code);
  saveWatchlist();
  renderWatchlist();
  if (state.company) renderCompanyCard();
  showToast(`已将 ${target.name} 移出自选`);
}

function openGroupEditor(mode) {
  state.groupEditorMode = mode;
  el.groupEditorForm.classList.remove("hidden");
  if (mode === "rename" && state.activeWatchGroupId !== "all" && state.activeWatchGroupId !== DEFAULT_GROUP_ID) {
    el.groupNameInput.value = getGroupName(state.activeWatchGroupId);
  } else {
    el.groupNameInput.value = "";
  }
  el.groupNameInput.focus();
  el.groupNameInput.select();
}

function closeGroupEditor() {
  state.groupEditorMode = null;
  el.groupEditorForm.classList.add("hidden");
  el.groupNameInput.value = "";
}

function saveGroupFromEditor() {
  const name = el.groupNameInput.value.trim();
  if (!name) {
    showToast("请输入分组名称");
    el.groupNameInput.focus();
    return;
  }

  if (state.groupEditorMode === "rename") {
    const grp = state.watchlist.groups.find((g) => g.id === state.activeWatchGroupId);
    if (!grp || grp.id === DEFAULT_GROUP_ID) {
      closeGroupEditor();
      return;
    }
    if (state.watchlist.groups.some((g) => g.id !== grp.id && g.name === name)) {
      showToast("已存在同名分组");
      return;
    }
    grp.name = name;
    saveWatchlist();
    closeGroupEditor();
    renderWatchlist();
    if (state.company) renderCompanyCard();
    showToast(`分组已重命名为「${name}」`);
    return;
  }

  if (state.watchlist.groups.some((g) => g.name === name)) {
    showToast("已存在同名分组");
    return;
  }
  const newId = `grp_${Date.now().toString(36)}`;
  state.watchlist.groups.push({ id: newId, name });
  state.activeWatchGroupId = newId;
  saveWatchlist();
  closeGroupEditor();
  renderWatchlist();
  if (state.company) renderCompanyCard();
  showToast(`已创建分组「${name}」`);
}

function reorderArrayByKey(list, keyProp, sourceKey, targetKey, placeAfter) {
  if (!sourceKey || !targetKey || sourceKey === targetKey) return null;
  const next = [...list];
  const fromIdx = next.findIndex((item) => item[keyProp] === sourceKey);
  const toIdx = next.findIndex((item) => item[keyProp] === targetKey);
  if (fromIdx < 0 || toIdx < 0) return null;

  const [moved] = next.splice(fromIdx, 1);
  let insertIdx = next.findIndex((item) => item[keyProp] === targetKey);
  if (placeAfter) insertIdx += 1;
  next.splice(insertIdx, 0, moved);

  const changed = next.some((item, idx) => item[keyProp] !== list[idx][keyProp]);
  return changed ? next : null;
}

function reorderWatchGroups(sourceGid, targetGid, placeAfter) {
  const nextGroups = reorderArrayByKey(
    state.watchlist.groups,
    "id",
    sourceGid,
    targetGid,
    placeAfter
  );
  if (!nextGroups) return;
  state.watchlist.groups = nextGroups;
  saveWatchlist();
  renderWatchlist();
  if (state.company) renderCompanyCard();
  showToast("已更新分组排序");
}

function reorderWatchItems(sourceCode, targetCode, placeAfter) {
  const srcItem = getWatchItem(sourceCode);
  const tgtItem = getWatchItem(targetCode);
  if (!srcItem || !tgtItem) return;
  if (Boolean(srcItem.pinned) !== Boolean(tgtItem.pinned)) {
    showToast("置顶与普通自选公司请分别拖动排序");
    return;
  }
  const nextItems = reorderArrayByKey(
    state.watchlist.items,
    "code",
    sourceCode,
    targetCode,
    placeAfter
  );
  if (!nextItems) return;
  state.watchlist.items = nextItems;
  saveWatchlist();
  renderWatchlist();
  showToast("已更新公司排序");
}

function deleteActiveGroup() {
  const gid = state.activeWatchGroupId;
  if (gid === "all" || gid === DEFAULT_GROUP_ID) return;
  const grpName = getGroupName(gid);
  state.watchlist.items.forEach((it) => {
    if (it.groupId === gid) {
      it.groupId = DEFAULT_GROUP_ID;
    }
  });
  state.watchlist.groups = state.watchlist.groups.filter((g) => g.id !== gid);
  state.activeWatchGroupId = "all";
  saveWatchlist();
  closeGroupEditor();
  renderWatchlist();
  if (state.company) renderCompanyCard();
  showToast(`已删除分组「${grpName}」，原公司已移入默认自选`);
}

function renderWatchlist() {
  const totalCount = state.watchlist.items.length;
  el.watchlistTotalBadge.textContent = String(totalCount);
  el.watchlistCountPill.textContent = `${totalCount} 家公司`;
  el.watchlistSection.classList.toggle("hidden", !state.watchlistOpen);

  if (!state.watchlistOpen) return;

  const isCustomGroup =
    state.activeWatchGroupId !== "all" && state.activeWatchGroupId !== DEFAULT_GROUP_ID;
  el.renameGroupBtn.classList.toggle("hidden", !isCustomGroup);
  el.deleteGroupBtn.classList.toggle("hidden", !isCustomGroup);

  const countByGroup = {};
  state.watchlist.items.forEach((it) => {
    countByGroup[it.groupId] = (countByGroup[it.groupId] || 0) + 1;
  });

  const canDrag = state.watchlist.groups.length > 1;
  const tabsHtml = [
    `<button type="button" class="tab-btn ${state.activeWatchGroupId === "all" ? "active" : ""}" data-gid="all" role="tab">
      <span>全部分组</span>
      <span class="tab-count">${totalCount}</span>
    </button>`,
    ...state.watchlist.groups.map(
      (g) => `
      <button type="button" class="tab-btn ${state.activeWatchGroupId === g.id ? "active" : ""}" data-gid="${escapeHtml(g.id)}" role="tab" ${canDrag ? 'draggable="true" title="拖动可调整分组顺序"' : ""}>
        ${canDrag ? '<span class="drag-handle" aria-hidden="true">⋮⋮</span>' : ""}
        <span>${escapeHtml(g.name)}</span>
        <span class="tab-count">${countByGroup[g.id] || 0}</span>
      </button>`
    ),
  ].join("");
  el.watchlistGroupTabs.innerHTML = tabsHtml;

  const rawVisibleItems =
    state.activeWatchGroupId === "all"
      ? state.watchlist.items
      : state.watchlist.items.filter((it) => it.groupId === state.activeWatchGroupId);
  const visibleItems = [
    ...rawVisibleItems.filter((it) => it.pinned),
    ...rawVisibleItems.filter((it) => !it.pinned),
  ];

  if (!visibleItems.length) {
    el.watchlistGrid.innerHTML = "";
    el.watchlistEmpty.classList.remove("hidden");
    return;
  }

  el.watchlistEmpty.classList.add("hidden");
  const canDragItems = visibleItems.length > 1;
  el.watchlistGrid.innerHTML = visibleItems
    .map((item) => {
      const isCurrent = state.company?.code === item.code ? "is-current" : "";
      const isPinned = item.pinned ? "is-pinned" : "";
      const optionsHtml = state.watchlist.groups
        .map(
          (g) =>
            `<option value="${escapeHtml(g.id)}" ${g.id === item.groupId ? "selected" : ""}>${escapeHtml(g.name)}</option>`
        )
        .join("");

      return `
        <div class="wl-item ${isPinned} ${isCurrent}" data-code="${escapeHtml(item.code)}" ${canDragItems ? 'draggable="true" title="拖动可调整公司顺序"' : ""}>
          <div class="wl-card-head">
            ${canDragItems ? '<span class="wl-drag-handle" aria-hidden="true">⋮⋮</span>' : ""}
            <button type="button" class="wl-item-main" data-code="${escapeHtml(item.code)}" data-org="${escapeHtml(item.org_id)}" data-type="${escapeHtml(item.type)}">
              <span class="wl-name">${escapeHtml(item.name)}</span>
            </button>
            <div class="wl-head-actions">
              <button type="button" class="wl-pin-btn ${isPinned}" data-code="${escapeHtml(item.code)}" title="${item.pinned ? "取消置顶" : "置顶该公司"}" aria-label="${item.pinned ? "取消置顶" : "置顶"} ${escapeHtml(item.name)}">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="${item.pinned ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M12 17v5"/>
                  <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>
                </svg>
              </button>
              <button type="button" class="wl-remove-btn" data-code="${escapeHtml(item.code)}" title="移出自选" aria-label="移出 ${escapeHtml(item.name)}">✕</button>
            </div>
          </div>
          <div class="wl-card-foot">
            <button type="button" class="wl-meta-btn" data-code="${escapeHtml(item.code)}" data-org="${escapeHtml(item.org_id)}" data-type="${escapeHtml(item.type)}">
              <span class="wl-code">${escapeHtml(item.code)}</span>
              <span class="wl-sub">${escapeHtml(item.board || item.category || "A股")}</span>
              ${item.pinned ? '<span class="wl-pin-badge">置顶</span>' : ""}
            </button>
            <select class="wl-group-select" data-code="${escapeHtml(item.code)}" aria-label="切换 ${escapeHtml(item.name)} 分组" title="切换分组">
              ${optionsHtml}
            </select>
          </div>
        </div>
      `;
    })
    .join("");
}

/* Status & Autocomplete */
function showLoading(message) {
  el.resultsWorkspace.classList.add("hidden");
  el.statusSection.classList.remove("hidden", "error");
  el.statusSection.innerHTML = `<div class="spinner"></div><div>${escapeHtml(message)}</div>`;
}

function showError(message) {
  el.resultsWorkspace.classList.add("hidden");
  el.statusSection.classList.remove("hidden");
  el.statusSection.classList.add("error");
  el.statusSection.textContent = message;
}

function hideStatus() {
  el.statusSection.classList.add("hidden");
  el.statusSection.classList.remove("error");
}

function closeAutocomplete() {
  el.acDropdown.classList.add("hidden");
  state.acItems = [];
  state.acIndex = -1;
}

async function fetchAutocomplete(query) {
  const q = query.trim();
  if (!q) {
    closeAutocomplete();
    return;
  }
  try {
    const resp = await fetch(`/api/stocks/search?q=${encodeURIComponent(q)}&limit=10`);
    if (!resp.ok) return;
    const data = await resp.json();
    if (el.stockInput.value.trim() !== q) return;
    state.acItems = data.items || [];
    state.acIndex = -1;
    renderAutocomplete();
  } catch {
    // Ignore transient autocomplete errors
  }
}

function renderAutocomplete() {
  if (!state.acItems.length) {
    closeAutocomplete();
    return;
  }
  el.acDropdown.innerHTML = state.acItems
    .map((item, idx) => {
      const watched = Boolean(getWatchItem(item.code));
      return `
      <div class="ac-item ${idx === state.acIndex ? "active" : ""}" data-idx="${idx}" role="option">
        <div class="ac-left">
          <span class="ac-code">${escapeHtml(item.code)}</span>
          <span class="ac-name">${escapeHtml(item.name)}</span>
          ${item.pinyin ? `<span class="ac-pinyin">${escapeHtml(item.pinyin)}</span>` : ""}
        </div>
        <div class="ac-right">
          ${watched ? `<span class="ac-star" title="已在自选列表">★</span>` : ""}
          <span>${escapeHtml(item.category || "A股")}</span>
          ${item.delisted ? `<span>(退市)</span>` : ""}
        </div>
      </div>`;
    })
    .join("");
  el.acDropdown.classList.remove("hidden");
}

async function queryCompanyReports({ query = "", code = "", orgId = "", marketType = "" }) {
  closeAutocomplete();
  el.searchSubmitBtn.disabled = true;
  showLoading("正在从巨潮资讯检索该公司历年全部年报...");

  const params = new URLSearchParams();
  if (query) params.set("query", query);
  if (code) params.set("code", code);
  if (orgId) params.set("org_id", orgId);
  if (marketType) params.set("market_type", marketType);

  try {
    const resp = await fetch(`/api/stocks/reports?${params.toString()}`);
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.detail || "查询失败，请稍后重试");
    }

    state.company = data.company;
    state.meta = data.meta || {};
    state.stats = data.stats;
    state.reports = data.reports || [];
    state.selectedIds.clear();
    state.activeKind = "all";
    state.titleFilter = "";
    state.yearFilter = "";
    state.sortOrder = "desc";

    el.titleFilterInput.value = "";
    el.sortOrderSelect.value = "desc";
    el.stockInput.value = `${data.company.code} ${data.company.name}`;
    el.clearInputBtn.classList.remove("hidden");

    saveRecentStock(data.company);
    hideStatus();
    renderWorkspace();
    renderWatchlist();
    el.resultsWorkspace.classList.remove("hidden");
  } catch (err) {
    showError(err.message || "请求发生错误");
  } finally {
    el.searchSubmitBtn.disabled = false;
  }
}

function renderWorkspace() {
  renderCompanyCard();
  populateYearFilter();
  renderTabs();
  renderReportsTable();
}

function renderCompanyCard() {
  const c = state.company;
  const m = state.meta || {};
  const s = state.stats || {};
  const counts = s.kind_counts || {};
  const yearSpan =
    s.earliest_year && s.latest_year
      ? s.earliest_year === s.latest_year
        ? `${s.latest_year}`
        : `${s.earliest_year} - ${s.latest_year}`
      : "—";

  const watchItem = getWatchItem(c.code);
  const selectedGroupId = watchItem
    ? watchItem.groupId
    : state.activeWatchGroupId !== "all"
      ? state.activeWatchGroupId
      : DEFAULT_GROUP_ID;

  const groupOptionsHtml = state.watchlist.groups
    .map(
      (g) =>
        `<option value="${escapeHtml(g.id)}" ${g.id === selectedGroupId ? "selected" : ""}>${escapeHtml(g.name)}</option>`
    )
    .join("");

  el.companyCard.innerHTML = `
    <div class="company-top">
      <div>
        <div class="company-title-row">
          <h2 class="company-name">${escapeHtml(m.canonical_name || c.name)}</h2>
          <span class="code-badge">${escapeHtml(c.code)}</span>
          ${c.category ? `<span class="meta-pill">${escapeHtml(c.category)}</span>` : ""}
          ${m.board ? `<span class="meta-pill">${escapeHtml(m.board)}</span>` : ""}
          <span class="meta-pill">数据源：巨潮资讯 API</span>
        </div>
        <div class="company-sub">
          ${c.org_id ? `<span>巨潮机构 ID：${escapeHtml(c.org_id)}</span>` : ""}
          ${m.cninfo_stock_url ? `<a href="${escapeHtml(m.cninfo_stock_url)}" target="_blank" rel="noopener noreferrer">在巨潮资讯官网查看公司主页 ↗</a>` : ""}
        </div>
        <div class="company-watch-actions">
          <select id="companyWatchGroupSelect" class="watch-select" aria-label="选择自选分组">
            ${groupOptionsHtml}
          </select>
          ${
            watchItem
              ? `<button type="button" id="companyWatchToggleBtn" class="secondary-btn btn-sm watch-btn-active">★ 已在自选（点击移出）</button>
                 <button type="button" id="companyWatchPinBtn" class="secondary-btn btn-sm ${watchItem.pinned ? "watch-btn-active" : ""}">${watchItem.pinned ? "已置顶（点击取消）" : "置顶自选"}</button>`
              : `<button type="button" id="companyWatchToggleBtn" class="secondary-btn btn-sm">☆ 加入自选</button>`
          }
        </div>
      </div>
      <div class="stats-grid">
        <div class="stat-box">
          <div class="stat-value">${s.total ?? 0}</div>
          <div class="stat-label">年报公告总数</div>
        </div>
        <div class="stat-box">
          <div class="stat-value">${counts.full ?? 0}</div>
          <div class="stat-label">年报正文</div>
        </div>
        <div class="stat-box">
          <div class="stat-value">${escapeHtml(yearSpan)}</div>
          <div class="stat-label">覆盖年度</div>
        </div>
      </div>
    </div>
  `;

  const groupSelect = document.getElementById("companyWatchGroupSelect");
  const toggleBtn = document.getElementById("companyWatchToggleBtn");
  const pinBtn = document.getElementById("companyWatchPinBtn");

  toggleBtn.addEventListener("click", () => {
    if (getWatchItem(c.code)) {
      removeWatchItem(c.code);
    } else {
      addOrUpdateWatchItem(c, m, groupSelect.value);
    }
  });

  if (pinBtn) {
    pinBtn.addEventListener("click", () => togglePinWatchItem(c.code));
  }

  groupSelect.addEventListener("change", () => {
    if (getWatchItem(c.code)) {
      addOrUpdateWatchItem(c, m, groupSelect.value);
    }
  });
}

function populateYearFilter() {
  const years = Array.from(
    new Set(state.reports.map((r) => r.fiscal_year).filter(Boolean))
  ).sort((a, b) => b - a);
  el.yearFilterSelect.innerHTML =
    `<option value="">全部年份</option>` +
    years.map((y) => `<option value="${y}">${y} 年度</option>`).join("");
  el.yearFilterSelect.value = state.yearFilter;
}

function renderTabs() {
  const counts = state.stats?.kind_counts || {};
  const total = state.reports.length;
  el.kindTabs.innerHTML = KIND_TABS.map((tab) => {
    const count = tab.id === "all" ? total : counts[tab.id] || 0;
    const activeClass = state.activeKind === tab.id ? "active" : "";
    return `
      <button type="button" class="tab-btn ${activeClass}" data-kind="${tab.id}" role="tab">
        <span>${tab.label}</span>
        <span class="tab-count">${count}</span>
      </button>
    `;
  }).join("");
}

function getFilteredReports() {
  const kw = state.titleFilter.trim().toLowerCase();
  const filtered = state.reports.filter((item) => {
    if (state.activeKind !== "all" && item.report_kind !== state.activeKind) return false;
    if (state.yearFilter && String(item.fiscal_year || "") !== state.yearFilter) return false;
    if (kw && !item.title.toLowerCase().includes(kw)) return false;
    return true;
  });

  filtered.sort((a, b) => {
    const diff = (a.publish_timestamp || 0) - (b.publish_timestamp || 0);
    return state.sortOrder === "asc" ? diff : -diff;
  });
  return filtered;
}

function updateSelectionUI(filtered) {
  const downloadableFiltered = filtered.filter((r) => Boolean(r.download_url));
  const checkedCount = downloadableFiltered.filter((r) =>
    state.selectedIds.has(r.announcement_id)
  ).length;
  el.selectAllCheckbox.checked =
    downloadableFiltered.length > 0 && checkedCount === downloadableFiltered.length;
  el.selectAllCheckbox.indeterminate =
    checkedCount > 0 && checkedCount < downloadableFiltered.length;

  const totalSelected = state.selectedIds.size;
  if (totalSelected > 0) {
    el.batchDownloadBtn.classList.remove("hidden");
    el.batchDownloadLabel.textContent = `打包下载选中 (${totalSelected})`;
  } else {
    el.batchDownloadBtn.classList.add("hidden");
  }
}

function renderReportsTable() {
  const filtered = getFilteredReports();
  updateSelectionUI(filtered);

  if (!filtered.length) {
    el.reportsTbody.innerHTML = "";
    el.emptyFilterState.classList.remove("hidden");
    return;
  }

  el.emptyFilterState.classList.add("hidden");
  el.reportsTbody.innerHTML = filtered
    .map((item) => {
      const checked = state.selectedIds.has(item.announcement_id) ? "checked" : "";
      const badgeCls = BADGE_CLASS[item.report_kind] || "badge-full";
      const canDownload = Boolean(item.download_url);
      const isPdf = (item.adjunct_type || "").toUpperCase() === "PDF";

      return `
        <tr>
          <td class="col-check">
            ${
              canDownload
                ? `<input type="checkbox" class="row-checkbox" data-id="${escapeHtml(item.announcement_id)}" ${checked} aria-label="选择 ${escapeHtml(item.title)}" />`
                : ""
            }
          </td>
          <td><span class="year-pill">${item.fiscal_year ? `${item.fiscal_year}` : "—"}</span></td>
          <td><span class="badge ${badgeCls}">${escapeHtml(item.report_kind_label)}</span></td>
          <td class="report-title">${escapeHtml(item.title)}</td>
          <td class="tabular">${escapeHtml(item.publish_date || "—")}</td>
          <td class="tabular col-size">${escapeHtml(item.size_display)}</td>
          <td>
            <div class="action-group">
              ${
                canDownload
                  ? `<a class="primary-btn btn-sm" href="${escapeHtml(item.download_url)}" download="${escapeHtml(item.suggested_filename)}">下载 PDF</a>`
                  : `<a class="primary-btn btn-sm" href="${escapeHtml(item.detail_url)}" target="_blank" rel="noopener noreferrer">前往巨潮下载</a>`
              }
              ${
                canDownload && isPdf
                  ? `<button type="button" class="secondary-btn btn-sm preview-btn" data-id="${escapeHtml(item.announcement_id)}">预览</button>`
                  : ""
              }
              <a class="secondary-btn btn-sm" href="${escapeHtml(item.detail_url)}" target="_blank" rel="noopener noreferrer" title="在巨潮资讯官网查看公告详情">详情</a>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");
}

function openPreviewModal(report) {
  if (!report?.preview_url) return;
  el.previewTitle.textContent = report.title;
  el.previewBadge.textContent = report.report_kind_label;
  el.previewBadge.className = `badge ${BADGE_CLASS[report.report_kind] || "badge-full"}`;
  el.previewDownloadLink.href = report.download_url;
  el.previewDownloadLink.setAttribute("download", report.suggested_filename);
  el.previewExternalLink.href = report.detail_url;
  el.previewFrame.src = report.preview_url;
  el.previewModal.classList.remove("hidden");
  document.body.style.overflow = "hidden";
}

function closePreviewModal() {
  el.previewModal.classList.add("hidden");
  el.previewFrame.src = "about:blank";
  document.body.style.overflow = "";
}

async function handleBatchDownload() {
  const selected = state.reports.filter(
    (r) => state.selectedIds.has(r.announcement_id) && r.adjunct_url
  );
  if (!selected.length) return;
  if (selected.length > 40) {
    showToast("单次批量打包最多支持 40 份年报，请适当减少勾选数量");
    return;
  }

  el.batchDownloadBtn.disabled = true;
  el.batchDownloadLabel.textContent = "正在打包下载...";
  try {
    const resp = await fetch("/api/reports/batch-download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        company_name: `${state.company.code}_${state.company.name}`,
        items: selected.map((r) => ({
          adjunct_url: r.adjunct_url,
          filename: r.suggested_filename,
        })),
      }),
    });
    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      throw new Error(errData.detail || "批量打包失败");
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${state.company.code}_${state.company.name}_年报合集.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`已开始下载 ${selected.length} 份年报压缩包`);
  } catch (err) {
    showToast(err.message || "批量下载失败");
  } finally {
    el.batchDownloadBtn.disabled = false;
    el.batchDownloadLabel.textContent = `打包下载选中 (${state.selectedIds.size})`;
  }
}

function resetToHome() {
  if (!el.previewModal.classList.contains("hidden")) {
    closePreviewModal();
  }
  closeAutocomplete();
  hideStatus();
  el.resultsWorkspace.classList.add("hidden");
  state.company = null;
  state.meta = null;
  state.stats = null;
  state.reports = [];
  state.selectedIds.clear();
  state.activeKind = "all";
  state.titleFilter = "";
  state.yearFilter = "";
  state.sortOrder = "desc";
  el.stockInput.value = "";
  el.clearInputBtn.classList.add("hidden");
  el.titleFilterInput.value = "";
  renderWatchlist();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

/* Event Bindings */
initTheme();
renderRecentChips();
initWatchlist();

el.brandHomeLink.addEventListener("click", (e) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  resetToHome();
});

el.themeToggle.addEventListener("click", toggleTheme);

el.clearRecentBtn.addEventListener("click", clearRecentStocks);

el.watchlistToggleBtn.addEventListener("click", () => {
  setWatchlistOpen(!state.watchlistOpen);
  if (state.watchlistOpen) {
    el.watchlistSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
});

el.collapseWatchlistBtn.addEventListener("click", () => setWatchlistOpen(false));
el.newGroupToggleBtn.addEventListener("click", () => openGroupEditor("create"));
el.renameGroupBtn.addEventListener("click", () => openGroupEditor("rename"));
el.deleteGroupBtn.addEventListener("click", deleteActiveGroup);
el.groupCancelBtn.addEventListener("click", closeGroupEditor);

el.groupEditorForm.addEventListener("submit", (e) => {
  e.preventDefault();
  saveGroupFromEditor();
});

el.watchlistGroupTabs.addEventListener("click", (e) => {
  const btn = e.target.closest(".tab-btn");
  if (!btn) return;
  state.activeWatchGroupId = btn.dataset.gid;
  closeGroupEditor();
  renderWatchlist();
});

let draggingGroupId = null;

function clearGroupDragIndicators() {
  el.watchlistGroupTabs.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.classList.remove("drag-over-before", "drag-over-after");
  });
}

el.watchlistGroupTabs.addEventListener("dragstart", (e) => {
  const btn = e.target.closest('.tab-btn[draggable="true"]');
  if (!btn || btn.dataset.gid === "all") {
    e.preventDefault();
    return;
  }
  draggingGroupId = btn.dataset.gid;
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", draggingGroupId);
  }
  requestAnimationFrame(() => btn.classList.add("dragging"));
});

el.watchlistGroupTabs.addEventListener("dragover", (e) => {
  if (!draggingGroupId) return;
  const target = e.target.closest('.tab-btn[draggable="true"]');
  if (!target || target.dataset.gid === "all" || target.dataset.gid === draggingGroupId) {
    clearGroupDragIndicators();
    return;
  }
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
  const rect = target.getBoundingClientRect();
  const placeAfter = e.clientX > rect.left + rect.width / 2;
  clearGroupDragIndicators();
  target.classList.add(placeAfter ? "drag-over-after" : "drag-over-before");
});

el.watchlistGroupTabs.addEventListener("dragleave", (e) => {
  if (!el.watchlistGroupTabs.contains(e.relatedTarget)) {
    clearGroupDragIndicators();
  }
});

el.watchlistGroupTabs.addEventListener("drop", (e) => {
  if (!draggingGroupId) return;
  const target = e.target.closest('.tab-btn[draggable="true"]');
  if (!target || target.dataset.gid === "all" || target.dataset.gid === draggingGroupId) {
    clearGroupDragIndicators();
    return;
  }
  e.preventDefault();
  const rect = target.getBoundingClientRect();
  const placeAfter = e.clientX > rect.left + rect.width / 2;
  const sourceId = draggingGroupId;
  draggingGroupId = null;
  clearGroupDragIndicators();
  reorderWatchGroups(sourceId, target.dataset.gid, placeAfter);
});

el.watchlistGroupTabs.addEventListener("dragend", () => {
  draggingGroupId = null;
  clearGroupDragIndicators();
  el.watchlistGroupTabs.querySelectorAll(".tab-btn.dragging").forEach((btn) => {
    btn.classList.remove("dragging");
  });
});

el.watchlistGrid.addEventListener("click", (e) => {
  const pinBtn = e.target.closest(".wl-pin-btn");
  if (pinBtn) {
    togglePinWatchItem(pinBtn.dataset.code);
    return;
  }
  const removeBtn = e.target.closest(".wl-remove-btn");
  if (removeBtn) {
    removeWatchItem(removeBtn.dataset.code);
    return;
  }
  const mainBtn = e.target.closest(".wl-item-main, .wl-meta-btn");
  if (mainBtn) {
    queryCompanyReports({
      code: mainBtn.dataset.code,
      orgId: mainBtn.dataset.org || "",
      marketType: mainBtn.dataset.type || "shj",
    });
  }
});

el.watchlistGrid.addEventListener("change", (e) => {
  const select = e.target.closest(".wl-group-select");
  if (!select) return;
  const item = getWatchItem(select.dataset.code);
  if (!item) return;
  item.groupId = select.value;
  saveWatchlist();
  renderWatchlist();
  if (state.company?.code === item.code) renderCompanyCard();
  showToast(`已将 ${item.name} 移动至「${getGroupName(select.value)}」`);
});

let draggingItemCode = null;

function clearItemDragIndicators() {
  el.watchlistGrid.querySelectorAll(".wl-item").forEach((card) => {
    card.classList.remove("drag-over-before", "drag-over-after");
  });
}

el.watchlistGrid.addEventListener("dragstart", (e) => {
  if (e.target.closest("select, .wl-pin-btn, .wl-remove-btn")) {
    e.preventDefault();
    return;
  }
  const card = e.target.closest('.wl-item[draggable="true"]');
  if (!card) return;
  draggingItemCode = card.dataset.code;
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", draggingItemCode);
  }
  requestAnimationFrame(() => {
    card.classList.add("dragging");
    el.watchlistGrid.classList.add("is-dragging");
  });
});

el.watchlistGrid.addEventListener("dragover", (e) => {
  if (!draggingItemCode) return;
  const target = e.target.closest('.wl-item[draggable="true"]');
  if (!target || target.dataset.code === draggingItemCode) {
    clearItemDragIndicators();
    return;
  }
  const srcItem = getWatchItem(draggingItemCode);
  const tgtItem = getWatchItem(target.dataset.code);
  if (!srcItem || !tgtItem || Boolean(srcItem.pinned) !== Boolean(tgtItem.pinned)) {
    clearItemDragIndicators();
    return;
  }
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
  const rect = target.getBoundingClientRect();
  const placeAfter = e.clientX > rect.left + rect.width / 2;
  clearItemDragIndicators();
  target.classList.add(placeAfter ? "drag-over-after" : "drag-over-before");
});

el.watchlistGrid.addEventListener("dragleave", (e) => {
  if (!el.watchlistGrid.contains(e.relatedTarget)) {
    clearItemDragIndicators();
  }
});

el.watchlistGrid.addEventListener("drop", (e) => {
  if (!draggingItemCode) return;
  const target = e.target.closest('.wl-item[draggable="true"]');
  if (!target || target.dataset.code === draggingItemCode) {
    clearItemDragIndicators();
    return;
  }
  e.preventDefault();
  const rect = target.getBoundingClientRect();
  const placeAfter = e.clientX > rect.left + rect.width / 2;
  const sourceCode = draggingItemCode;
  draggingItemCode = null;
  clearItemDragIndicators();
  el.watchlistGrid.classList.remove("is-dragging");
  reorderWatchItems(sourceCode, target.dataset.code, placeAfter);
});

el.watchlistGrid.addEventListener("dragend", () => {
  draggingItemCode = null;
  clearItemDragIndicators();
  el.watchlistGrid.classList.remove("is-dragging");
  el.watchlistGrid.querySelectorAll(".wl-item.dragging").forEach((card) => {
    card.classList.remove("dragging");
  });
});

el.stockInput.addEventListener("input", () => {
  const val = el.stockInput.value;
  el.clearInputBtn.classList.toggle("hidden", !val);
  clearTimeout(acDebounceTimer);
  if (!val.trim()) {
    closeAutocomplete();
    return;
  }
  acDebounceTimer = setTimeout(() => fetchAutocomplete(val), 180);
});

el.stockInput.addEventListener("keydown", (e) => {
  if (el.acDropdown.classList.contains("hidden") || !state.acItems.length) return;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    state.acIndex = (state.acIndex + 1) % state.acItems.length;
    renderAutocomplete();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    state.acIndex = (state.acIndex - 1 + state.acItems.length) % state.acItems.length;
    renderAutocomplete();
  } else if (e.key === "Escape") {
    closeAutocomplete();
  } else if (e.key === "Enter" && state.acIndex >= 0) {
    e.preventDefault();
    const chosen = state.acItems[state.acIndex];
    queryCompanyReports({
      code: chosen.code,
      orgId: chosen.org_id,
      marketType: chosen.type,
    });
  }
});

el.acDropdown.addEventListener("click", (e) => {
  const itemEl = e.target.closest(".ac-item");
  if (!itemEl) return;
  const idx = Number(itemEl.dataset.idx);
  const chosen = state.acItems[idx];
  if (chosen) {
    queryCompanyReports({
      code: chosen.code,
      orgId: chosen.org_id,
      marketType: chosen.type,
    });
  }
});

document.addEventListener("click", (e) => {
  if (!e.target.closest("#searchForm")) {
    closeAutocomplete();
  }
});

document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    el.stockInput.focus();
    el.stockInput.select();
  } else if (e.key === "Escape" && !el.previewModal.classList.contains("hidden")) {
    closePreviewModal();
  }
});

el.clearInputBtn.addEventListener("click", () => {
  el.stockInput.value = "";
  el.clearInputBtn.classList.add("hidden");
  closeAutocomplete();
  el.stockInput.focus();
});

el.searchForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const val = el.stockInput.value.trim();
  if (!val) {
    showToast("请输入股票名称或代码");
    el.stockInput.focus();
    return;
  }
  const firstToken = val.split(/\s+/)[0];
  queryCompanyReports({ query: /^\d{5,6}$/.test(firstToken) ? firstToken : val });
});

[el.popularChips, el.recentChips].forEach((container) => {
  container.addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    queryCompanyReports({
      code: chip.dataset.code,
      orgId: chip.dataset.org || "",
      marketType: chip.dataset.type || "shj",
    });
  });
});

el.kindTabs.addEventListener("click", (e) => {
  const btn = e.target.closest(".tab-btn");
  if (!btn) return;
  state.activeKind = btn.dataset.kind;
  renderTabs();
  renderReportsTable();
});

el.titleFilterInput.addEventListener("input", () => {
  state.titleFilter = el.titleFilterInput.value;
  renderReportsTable();
});

el.yearFilterSelect.addEventListener("change", () => {
  state.yearFilter = el.yearFilterSelect.value;
  renderReportsTable();
});

el.sortOrderSelect.addEventListener("change", () => {
  state.sortOrder = el.sortOrderSelect.value;
  renderReportsTable();
});

el.selectAllCheckbox.addEventListener("change", () => {
  const filtered = getFilteredReports().filter((r) => Boolean(r.download_url));
  if (el.selectAllCheckbox.checked) {
    filtered.forEach((r) => state.selectedIds.add(r.announcement_id));
  } else {
    filtered.forEach((r) => state.selectedIds.delete(r.announcement_id));
  }
  renderReportsTable();
});

el.reportsTbody.addEventListener("change", (e) => {
  const cb = e.target.closest(".row-checkbox");
  if (!cb) return;
  if (cb.checked) {
    state.selectedIds.add(cb.dataset.id);
  } else {
    state.selectedIds.delete(cb.dataset.id);
  }
  updateSelectionUI(getFilteredReports());
});

el.reportsTbody.addEventListener("click", (e) => {
  const btn = e.target.closest(".preview-btn");
  if (!btn) return;
  const report = state.reports.find((r) => r.announcement_id === btn.dataset.id);
  if (report) openPreviewModal(report);
});

el.batchDownloadBtn.addEventListener("click", handleBatchDownload);
el.closePreviewBtn.addEventListener("click", closePreviewModal);
el.previewModal.addEventListener("click", (e) => {
  if (e.target === el.previewModal) closePreviewModal();
});
