// QDA Codes Android — Main Application Controller
// v2: Offline Outbox + Auto-sync (304) + Instant Surgical Picker & Debounced Flush + Pagination

import { Storage, emptyOutbox, countOutboxItems } from "./storage.js";
import { ZoteroApiClient } from "./zotero-api.js";
import { createDemoLibrary } from "./demo-data.js";
import {
  MAX_RECENT,
  normalizeText,
  isCode,
  codeLabel,
  codeParts,
  codePathLabel,
  codeKey,
  makeCode,
  getAnnotationCodes,
  hasTag,
  buildCodeTree,
  computeTreeCounts,
  collectDescendantCodes,
  planRename,
  parseSearchQuery,
  matchesSearch,
  highlightMatches,
  escapeHtml,
  formatSegmentsAsText,
  buildNoteHtml,
  groupSegmentsByWork,
  formatWorkHeader
} from "./qda-core.js";

const $ = (id) => document.getElementById(id);
const PAGE_SIZE = 60;
const FLUSH_DEBOUNCE_MS = 700;
const FOCUS_SYNC_COOLDOWN_MS = 4000;

const state = {
  settings: Storage.getSettings(),
  cache: null,
  outbox: emptyOutbox(""),
  codebook: new Set(),
  recent: [],

  // Derived indexes
  annByKey: new Map(),
  workByAnnKey: new Map(),
  docsList: [],
  collectionDescendants: new Map(),

  // UI state
  activeTab: "tab-inbox",
  dirtyTabs: new Set(["tab-inbox", "tab-codes", "tab-docs", "tab-segments"]),
  inboxFilter: "uncoded",
  inboxDocKey: "",
  inboxLimit: PAGE_SIZE,
  segmentsLimit: PAGE_SIZE,
  scopeCollectionKey: "",
  activeDocKeys: new Set(),
  selectedCodePaths: new Set(),
  expandedPaths: new Set(),
  hideEmptyCodes: false,
  includeSubcodes: true,
  segmentSearchRaw: "",
  codeTreeFilter: "",
  docFilter: "",
  selectedAnnKeys: new Set(),

  // Code picker state
  pickerOpen: false,
  pickerTargetKeys: [],
  pickerPath: [],
  pickerSearch: "",
  pickerDirty: false,

  // Sync / network state
  online: navigator.onLine !== false,
  syncing: false,
  flushing: false,
  lastAutoCheckAt: 0
};

let toastTimer = null;
let flushTimer = null;
let autoSyncInterval = null;

function showToast(msg, duration = 2600) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), duration);
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme || "auto");
}

function prefix() {
  return state.settings.prefix || "cod:";
}

function isCurrentCode(tag) {
  return isCode(tag, prefix());
}

function activeLibraryObj() {
  return (state.settings.libraries || []).find((l) => l.key === state.settings.activeLibraryKey) || null;
}

function isEditable() {
  if (state.settings.demoMode) return true;
  const lib = activeLibraryObj();
  return lib ? lib.editable : false;
}

function libraryCodeTags() {
  return (state.cache?.libraryTags || []).filter((t) => isCurrentCode(t));
}

function allCodes() {
  const set = new Set(state.codebook);
  for (const t of libraryCodeTags()) set.add(t);
  for (const ann of state.cache?.annotations || []) {
    for (const c of getAnnotationCodes(ann, prefix())) set.add(c);
  }
  return [...set];
}

function usedCodesSet() {
  const used = new Set(libraryCodeTags());
  for (const ann of state.cache?.annotations || []) {
    for (const c of getAnnotationCodes(ann, prefix())) used.add(c);
  }
  return used;
}

function unusedCodes() {
  const used = usedCodesSet();
  return [...state.codebook].filter((c) => !used.has(c));
}

function rememberCodes(codes) {
  let changed = false;
  for (const c of codes) {
    if (isCurrentCode(c) && !state.codebook.has(c)) {
      state.codebook.add(c);
      changed = true;
    }
  }
  if (changed && state.cache?.libraryKey) {
    Storage.saveCodebook(state.cache.libraryKey, state.codebook, isCurrentCode);
  }
}

function pushRecent(code) {
  state.recent = [code, ...state.recent.filter((c) => c !== code)].slice(0, MAX_RECENT);
  if (state.cache?.libraryKey) {
    Storage.saveRecent(state.cache.libraryKey, state.recent, isCurrentCode);
  }
}

function markAllTabsDirty() {
  state.dirtyTabs.add("tab-inbox");
  state.dirtyTabs.add("tab-codes");
  state.dirtyTabs.add("tab-docs");
  state.dirtyTabs.add("tab-segments");
}

// ---------- Outbox (Offline Queue + Delta Merge) ----------

function applyDeltaToTags(existingTags, delta) {
  const removeSet = new Set(delta?.remove || []);
  const addList = delta?.add || [];
  const seen = new Set();
  const out = [];

  for (const t of existingTags || []) {
    const name = typeof t === "string" ? t : t.tag;
    if (removeSet.has(name) || seen.has(name)) continue;
    seen.add(name);
    out.push(typeof t === "string" ? { tag: name } : { ...t });
  }
  for (const name of addList) {
    if (!seen.has(name)) {
      seen.add(name);
      out.push({ tag: name });
    }
  }
  return out;
}

function recordTagDelta(annKey, tagName, isAdd) {
  const ops = state.outbox.tagOps || (state.outbox.tagOps = {});
  const entry = ops[annKey] || { add: [], remove: [] };

  if (isAdd) {
    entry.remove = entry.remove.filter((t) => t !== tagName);
    if (!entry.add.includes(tagName)) entry.add.push(tagName);
  } else {
    entry.add = entry.add.filter((t) => t !== tagName);
    if (!entry.remove.includes(tagName)) entry.remove.push(tagName);
  }

  if (entry.add.length === 0 && entry.remove.length === 0) {
    delete ops[annKey];
  } else {
    ops[annKey] = entry;
  }
}

// Re-apply pending outbox deltas on top of freshly synced server annotations
function reapplyOutboxToCache(record) {
  const ops = state.outbox?.tagOps || {};
  if (!Object.keys(ops).length) return;
  for (const ann of record.annotations || []) {
    const delta = ops[ann.key];
    if (delta) {
      ann.data.tags = applyDeltaToTags(ann.data.tags, delta);
    }
  }
}

function scheduleFlush(immediate = false) {
  clearTimeout(flushTimer);
  if (state.settings.demoMode) {
    // Demo mode only saves locally
    if (state.cache) Storage.saveLibraryCache(state.cache);
    return;
  }
  const delay = immediate ? 0 : FLUSH_DEBOUNCE_MS;
  flushTimer = setTimeout(() => {
    flushOutbox({ silent: true });
  }, delay);
}

async function flushOutbox({ silent = false } = {}) {
  if (state.flushing || state.settings.demoMode || !state.cache) return { flushed: 0, remaining: 0 };
  const pendingCount = countOutboxItems(state.outbox);
  if (pendingCount === 0) {
    renderStatusPill();
    return { flushed: 0, remaining: 0 };
  }
  if (!state.online || !state.settings.apiKey) {
    renderStatusPill();
    if (!silent) showToast(`Sem internet: ${pendingCount} alteração(ões) salva(s) na fila offline.`);
    return { flushed: 0, remaining: pendingCount };
  }

  state.flushing = true;
  renderStatusPill();

  let flushed = 0;
  try {
    const client = new ZoteroApiClient(state.settings.apiKey);
    const libKey = state.cache.libraryKey;

    // 1. Flush pending tag operations
    const tagKeys = Object.keys(state.outbox.tagOps || {});
    if (tagKeys.length > 0) {
      const updates = [];
      for (const annKey of tagKeys) {
        const ann = state.annByKey.get(annKey);
        if (!ann) {
          delete state.outbox.tagOps[annKey];
          continue;
        }
        updates.push({
          key: ann.key,
          version: ann.version,
          tags: (ann.data.tags || []).map((t) => (typeof t === "string" ? { tag: t } : { ...t })),
          delta: state.outbox.tagOps[annKey]
        });
      }

      if (updates.length > 0) {
        const { updatedItems, failed, lastVersion } = await client.updateAnnotationTags(libKey, updates);

        for (const [key, serverItem] of updatedItems) {
          if (serverItem) {
            const idx = state.cache.annotations.findIndex((a) => a.key === key);
            if (idx !== -1) state.cache.annotations[idx] = serverItem;
            state.annByKey.set(key, serverItem);
          }
          delete state.outbox.tagOps[key];
          flushed++;
        }

        // Auto-merge 412 version conflicts by fetching latest server item and re-applying delta
        const conflictKeys = failed
          .filter((f) => f.error?.code === 412 || String(f.error?.message || "").includes("changed"))
          .map((f) => f.item.key);

        if (conflictKeys.length > 0) {
          const latestItems = await client.fetchItemsByKeys(libKey, conflictKeys);
          const retryUpdates = [];
          for (const fresh of latestItems) {
            const delta = state.outbox.tagOps[fresh.key];
            if (!delta) continue;
            const mergedTags = applyDeltaToTags(fresh.data.tags, delta);
            retryUpdates.push({ key: fresh.key, version: fresh.version, tags: mergedTags });
          }
          if (retryUpdates.length > 0) {
            const retryRes = await client.updateAnnotationTags(libKey, retryUpdates);
            for (const [key, serverItem] of retryRes.updatedItems) {
              if (serverItem) {
                const idx = state.cache.annotations.findIndex((a) => a.key === key);
                if (idx !== -1) state.cache.annotations[idx] = serverItem;
                state.annByKey.set(key, serverItem);
              }
              delete state.outbox.tagOps[key];
              flushed++;
            }
          }
        }

        if (lastVersion > (state.cache.lastVersion || 0)) {
          state.cache.lastVersion = lastVersion;
        }
      }
    }

    // 2. Flush pending notes
    if ((state.outbox.notes || []).length > 0) {
      const remainingNotes = [];
      for (const n of state.outbox.notes) {
        try {
          await client.createNote(libKey, n.html, n.collections, n.tags || []);
          flushed++;
        } catch {
          remainingNotes.push(n);
        }
      }
      state.outbox.notes = remainingNotes;
    }

    await Storage.saveOutbox(state.outbox);
    await Storage.saveLibraryCache(state.cache);

    // Clear orange pending dots on visible cards without full re-render
    document.querySelectorAll(".ann-card.pending-sync").forEach((el) => {
      if (!state.outbox.tagOps[el.dataset.annKey]) {
        el.classList.remove("pending-sync");
      }
    });

    const remaining = countOutboxItems(state.outbox);
    if (!silent && flushed > 0) {
      showToast(`${flushed} alteração(ões) enviada(s) ao Zotero!`);
    }
    return { flushed, remaining };
  } catch (err) {
    console.warn("Outbox flush deferred:", err);
    if (!silent) {
      showToast("Sem conexão no momento — alterações salvas na fila offline.", 3200);
    }
    return { flushed, remaining: countOutboxItems(state.outbox) };
  } finally {
    state.flushing = false;
    renderStatusPill();
  }
}

// ---------- Derived Indexes ----------

function rebuildIndexes() {
  state.annByKey = new Map();
  state.workByAnnKey = new Map();
  state.docsList = [];
  state.collectionDescendants = new Map();

  if (!state.cache) return;

  const childrenByParent = new Map();
  for (const col of state.cache.collections || []) {
    const p = col.data?.parentCollection || "";
    if (!childrenByParent.has(p)) childrenByParent.set(p, []);
    childrenByParent.get(p).push(col.key);
  }
  function collectCols(key, acc) {
    acc.add(key);
    for (const ch of childrenByParent.get(key) || []) collectCols(ch, acc);
  }
  for (const col of state.cache.collections || []) {
    const acc = new Set();
    collectCols(col.key, acc);
    state.collectionDescendants.set(col.key, acc);
  }

  const attByKey = new Map((state.cache.attachments || []).map((a) => [a.key, a]));
  const workByKey = new Map((state.cache.works || []).map((w) => [w.key, w]));
  const docAcc = new Map();

  for (const ann of state.cache.annotations || []) {
    state.annByKey.set(ann.key, ann);
    const att = attByKey.get(ann.data?.parentItem);
    const workItem = att?.data?.parentItem ? workByKey.get(att.data.parentItem) : null;

    const docKey = workItem?.key || att?.key || ann.data?.parentItem || "unknown";
    const title = workItem?.data?.title || att?.data?.title || "Documento sem título";
    const author = workItem?.meta?.creatorSummary || "";
    const parsedDate = workItem?.meta?.parsedDate || workItem?.data?.date || "";
    const yearMatch = String(parsedDate).match(/\d{4}/);
    const year = yearMatch ? yearMatch[0] : "";
    const collections = new Set(workItem?.data?.collections || att?.data?.collections || []);

    const info = { key: docKey, title, author, year, collections };
    state.workByAnnKey.set(ann.key, info);

    let docEntry = docAcc.get(docKey);
    if (!docEntry) {
      docEntry = { ...info, totalAnns: 0, codedAnns: 0, uncodedAnns: 0 };
      docAcc.set(docKey, docEntry);
    }
    docEntry.totalAnns++;
    if (getAnnotationCodes(ann, prefix()).length > 0) {
      docEntry.codedAnns++;
    } else {
      docEntry.uncodedAnns++;
    }
  }

  state.docsList = [...docAcc.values()].sort((a, b) =>
    formatWorkHeader(a).localeCompare(formatWorkHeader(b), undefined, { sensitivity: "base" })
  );

  rememberCodes([...usedCodesSet()]);
  markAllTabsDirty();
}

function annotationsInScope() {
  const anns = state.cache?.annotations || [];
  if (!state.scopeCollectionKey) return anns;
  const allowedCols =
    state.collectionDescendants.get(state.scopeCollectionKey) || new Set([state.scopeCollectionKey]);
  return anns.filter((ann) => {
    const w = state.workByAnnKey.get(ann.key);
    if (!w) return false;
    for (const c of w.collections) {
      if (allowedCols.has(c)) return true;
    }
    return false;
  });
}

function annotationsInActiveDocs() {
  const scoped = annotationsInScope();
  if (state.activeDocKeys.size === 0) return scoped;
  return scoped.filter((ann) => {
    const w = state.workByAnnKey.get(ann.key);
    return w && state.activeDocKeys.has(w.key);
  });
}

// ---------- Sync & Auto-Sync ----------

function setSyncingUI(flag, message = "Sincronizando...", silent = false) {
  state.syncing = flag;
  $("btn-sync").classList.toggle("spinning", flag);
  if (!silent) {
    $("sync-banner").classList.toggle("hidden", !flag);
    $("sync-banner-text").textContent = message;
  } else if (!flag) {
    $("sync-banner").classList.add("hidden");
  }
}

async function performSync({ full = false, silent = false } = {}) {
  if (state.syncing) return;
  if (state.settings.demoMode) {
    if (!silent) showToast("Modo demonstração: alterações ficam salvas localmente.");
    return;
  }
  if (!state.settings.apiKey || !state.settings.activeLibraryKey) return;
  if (!state.online) {
    renderStatusPill();
    if (!silent) showToast("Você está offline. Usando cache local.", 2600);
    return;
  }

  // First flush any pending local edits before pulling remote changes
  if (countOutboxItems(state.outbox) > 0) {
    await flushOutbox({ silent: true });
  }

  const client = new ZoteroApiClient(state.settings.apiKey);

  // Fast 304 check for silent automatic syncs (skip if libraryTags has never been fetched yet)
  const needsTagsFetch = !Array.isArray(state.cache?.libraryTags);
  if (silent && !full && !needsTagsFetch && state.cache?.lastVersion > 0) {
    try {
      const changed = await client.hasLibraryChanged(
        state.settings.activeLibraryKey,
        state.cache.lastVersion
      );
      if (!changed) return;
    } catch {
      return; // Silently ignore transient network hiccups during background polling
    }
  }

  setSyncingUI(
    true,
    full ? "Ressincronizando biblioteca..." : "Sincronizando com Zotero...",
    silent
  );

  try {
    const { record, changedAnnotationCount } = await client.syncLibrary(
      state.settings.activeLibraryKey,
      full ? null : state.cache,
      (msg) => {
        if (!silent) $("sync-banner-text").textContent = msg;
      },
      prefix()
    );

    reapplyOutboxToCache(record);
    state.cache = record;
    await Storage.saveLibraryCache(record);
    rebuildIndexes();
    renderActiveTab();
    renderHeader();

    if (!silent) {
      showToast(`Sincronizado (${record.annotations.length} anotações · ${allCodes().length} códigos)`);
    } else if (changedAnnotationCount > 0) {
      showToast(
        changedAnnotationCount === 1
          ? "1 anotação atualizada do Zotero"
          : `${changedAnnotationCount} anotações atualizadas do Zotero`,
        2200
      );
    }
  } catch (err) {
    console.error(err);
    if (!silent) {
      showToast(err.message || "Falha ao sincronizar com o Zotero.", 4000);
    }
  } finally {
    setSyncingUI(false, "", silent);
    renderStatusPill();
  }
}

function setupAutoSync() {
  if (autoSyncInterval) {
    clearInterval(autoSyncInterval);
    autoSyncInterval = null;
  }
  const secs = Number(state.settings.autoSyncSeconds ?? 20);
  if (secs <= 0 || state.settings.demoMode || !state.settings.apiKey) return;

  autoSyncInterval = setInterval(() => {
    if (document.visibilityState !== "visible") return;
    if (!state.online || state.syncing || state.flushing || state.pickerOpen) return;
    performSync({ full: false, silent: true });
  }, secs * 1000);
}

function triggerFocusAutoSync() {
  const secs = Number(state.settings.autoSyncSeconds ?? 20);
  if (secs <= 0 || state.settings.demoMode || !state.settings.apiKey) return;
  if (!state.online || state.syncing || state.pickerOpen) return;
  const now = Date.now();
  if (now - state.lastAutoCheckAt < FOCUS_SYNC_COOLDOWN_MS) return;
  state.lastAutoCheckAt = now;
  performSync({ full: false, silent: true });
}

// ---------- Auth & Library Boot ----------

async function connectWithKey(rawKey) {
  const apiKey = (rawKey || "").trim();
  const errBox = $("setup-error");
  errBox.classList.add("hidden");

  if (!apiKey) {
    errBox.textContent = "Informe sua Zotero API Key.";
    errBox.classList.remove("hidden");
    return;
  }

  $("btn-setup-connect").disabled = true;
  $("btn-setup-connect").textContent = "Verificando chave...";

  try {
    const client = new ZoteroApiClient(apiKey);
    const { userId, username, libraries } = await client.validateKey();
    state.settings = Storage.saveSettings({
      apiKey,
      userId,
      username,
      libraries,
      activeLibraryKey: libraries[0]?.key || `users/${userId}`,
      demoMode: false
    });
    await loadActiveLibraryAndShow(true);
  } catch (err) {
    errBox.textContent = err.message || "Não foi possível validar a API Key.";
    errBox.classList.remove("hidden");
  } finally {
    $("btn-setup-connect").disabled = false;
    $("btn-setup-connect").textContent = "Conectar e sincronizar";
  }
}

async function startDemoMode() {
  const demo = createDemoLibrary();
  state.settings = Storage.saveSettings({
    demoMode: true,
    username: "Demonstração",
    activeLibraryKey: demo.libraryKey,
    libraries: [{ key: demo.libraryKey, name: "Biblioteca de Demonstração", type: "demo", editable: true }]
  });
  await Storage.saveLibraryCache(demo);
  await loadActiveLibraryAndShow(false);
  showToast("Modo demonstração ativado");
}

async function loadActiveLibraryAndShow(shouldSync) {
  const libKey = state.settings.activeLibraryKey;
  state.cache = await Storage.loadLibraryCache(libKey);
  state.outbox = await Storage.loadOutbox(libKey);
  if (state.cache) reapplyOutboxToCache(state.cache);

  state.codebook = Storage.getCodebook(libKey, isCurrentCode);
  state.recent = Storage.getRecent(libKey, isCurrentCode);
  state.activeDocKeys.clear();
  state.selectedCodePaths.clear();
  state.selectedAnnKeys.clear();
  state.scopeCollectionKey = "";
  state.inboxDocKey = "";
  state.inboxLimit = PAGE_SIZE;
  state.segmentsLimit = PAGE_SIZE;

  $("setup-view").classList.add("hidden");
  $("main-app").classList.remove("hidden");
  $("bottom-nav").classList.remove("hidden");

  rebuildIndexes();
  renderHeader();
  renderStatusPill();
  renderSelectionBar();
  renderActiveTab();
  setupAutoSync();

  if (shouldSync && !state.settings.demoMode) {
    await performSync({ full: false, silent: false });
  } else if (!state.settings.demoMode && state.online && !Array.isArray(state.cache?.libraryTags)) {
    performSync({ full: false, silent: true });
  } else if (countOutboxItems(state.outbox) > 0 && state.online) {
    flushOutbox({ silent: true });
  }
}

// ---------- Instant Coding (Surgical UI + Outbox + Debounced Flush) ----------

function toggleCodeInstant(annKeys, codeTag, forceAdd = null, { fromPicker = false } = {}) {
  if (!isEditable()) {
    showToast("Esta biblioteca é somente leitura com a API Key atual.", 3500);
    return;
  }

  const targets = annKeys.map((k) => state.annByKey.get(k)).filter(Boolean);
  if (!targets.length) return;

  const allHave = targets.every((a) => hasTag(a, codeTag));
  const shouldRemove = forceAdd === null ? allHave : !forceAdd;

  let changedAny = false;
  for (const ann of targets) {
    const currentTags = (ann.data.tags || []).map((t) => (typeof t === "string" ? { tag: t } : { ...t }));
    const exists = currentTags.some((t) => t.tag === codeTag);
    if (shouldRemove && !exists) continue;
    if (!shouldRemove && exists) continue;

    ann.data.tags = shouldRemove
      ? currentTags.filter((t) => t.tag !== codeTag)
      : [...currentTags, { tag: codeTag }];

    if (!state.settings.demoMode) {
      recordTagDelta(ann.key, codeTag, !shouldRemove);
    }
    changedAny = true;
  }

  if (!changedAny) return;

  rememberCodes([codeTag]);
  if (!shouldRemove) pushRecent(codeTag);

  // Persist local cache & outbox asynchronously (non-blocking)
  Storage.saveLibraryCache(state.cache);
  if (!state.settings.demoMode) {
    Storage.saveOutbox(state.outbox);
  }
  renderStatusPill();
  scheduleFlush(false);

  if (fromPicker) {
    // Fast path: update ONLY the affected DOM elements inside the picker (< 2ms!)
    state.pickerDirty = true;
    updatePickerVisualState(codeTag);
  } else {
    rebuildIndexes();
    renderActiveTab();
    renderSelectionBar();
  }
}

// Surgical DOM update inside open Code Picker (zero full re-renders!)
function updatePickerVisualState(codeTag) {
  const st = pickerTagState(codeTag);
  const symbol = st === "all" ? "✓" : st === "some" ? "–" : "";

  document.querySelectorAll(`#picker-list .picker-check[data-code]`).forEach((btn) => {
    if (btn.dataset.code === codeTag) {
      btn.className = "picker-check" + (st === "all" ? " all" : st === "some" ? " some" : "");
      btn.textContent = symbol;
    }
  });

  document.querySelectorAll(`#picker-recent .chip[data-code]`).forEach((chip) => {
    if (chip.dataset.code === codeTag) {
      chip.classList.toggle("active", st === "all");
      chip.textContent = `${symbol ? symbol + " " : ""}${codePathLabel(codeTag, prefix())}`;
    }
  });
}

async function renameCodeBranch(oldPath, newRawPath) {
  if (!isEditable()) {
    showToast("Biblioteca somente leitura.");
    return;
  }
  const plan = planRename(oldPath, newRawPath, allCodes(), prefix());
  if (!plan) {
    showToast("Nenhuma alteração necessária.");
    return;
  }
  if (plan.merges.length > 0) {
    const list = plan.merges.map(([, to]) => codePathLabel(to, prefix())).join(", ");
    if (!confirm(`O código de destino já existe (${list}). Deseja fundir os códigos?`)) return;
  }

  const renameMap = new Map(plan.renames);
  let touched = 0;

  for (const ann of state.cache.annotations) {
    const tags = ann.data.tags || [];
    let changed = false;
    const seen = new Set();
    const nextTags = [];

    for (const t of tags) {
      const name = typeof t === "string" ? t : t.tag;
      const mapped = renameMap.get(name) || name;
      if (mapped !== name) {
        changed = true;
        if (!state.settings.demoMode) {
          recordTagDelta(ann.key, name, false);
          recordTagDelta(ann.key, mapped, true);
        }
      }
      if (!seen.has(mapped)) {
        seen.add(mapped);
        nextTags.push(typeof t === "string" ? { tag: mapped } : { ...t, tag: mapped });
      }
    }
    if (changed) {
      ann.data.tags = nextTags;
      touched++;
    }
  }

  state.codebook = new Set([...state.codebook].map((c) => renameMap.get(c) || c));
  Storage.saveCodebook(state.cache.libraryKey, state.codebook, isCurrentCode);
  state.recent = [...new Set(state.recent.map((c) => renameMap.get(c) || c))];
  Storage.saveRecent(state.cache.libraryKey, state.recent, isCurrentCode);

  await Storage.saveLibraryCache(state.cache);
  if (!state.settings.demoMode) await Storage.saveOutbox(state.outbox);

  rebuildIndexes();
  renderActiveTab();
  renderStatusPill();

  showToast(
    state.online || state.settings.demoMode
      ? `Renomeado para ${plan.targetPath.replace(/\//g, " › ")} (${touched} anotações)`
      : `Renomeado offline (${touched} anotações na fila)`
  );

  if (!state.settings.demoMode && state.online) {
    flushOutbox({ silent: true });
  }
}

async function createZoteroNoteFromSegments(segments) {
  if (!segments.length) {
    showToast("Nenhum segmento para criar nota.");
    return;
  }
  const codeLabels = [...state.selectedCodePaths].map((p) => p.replace(/\//g, " › "));
  const title =
    codeLabels.length === 1
      ? `Code: ${codeLabels[0]}`
      : codeLabels.length > 1
        ? `Codes: ${codeLabels.join(", ")}`
        : "QDA Segments";

  const html = buildNoteHtml(title, segments, state.workByAnnKey, prefix());

  if (state.settings.demoMode) {
    await navigator.clipboard?.writeText(formatSegmentsAsText(segments, state.workByAnnKey, prefix())).catch(() => {});
    showToast(`Modo demo: nota "${title}" preparada (texto copiado).`);
    return;
  }

  if (!isEditable()) {
    showToast("Biblioteca somente leitura.");
    return;
  }

  const cols = state.scopeCollectionKey ? [state.scopeCollectionKey] : [];

  if (!state.online) {
    state.outbox.notes.push({
      id: `note_${Date.now()}`,
      title,
      html,
      collections: cols,
      tags: [],
      createdAt: new Date().toISOString()
    });
    await Storage.saveOutbox(state.outbox);
    renderStatusPill();
    showToast(`Offline: nota "${title}" salva na fila para enviar ao reconectar.`);
    return;
  }

  setSyncingUI(true, "Criando nota no Zotero...", false);
  try {
    const client = new ZoteroApiClient(state.settings.apiKey);
    await client.createNote(state.cache.libraryKey, html, cols);
    showToast(`Nota "${title}" criada no Zotero!`);
  } catch {
    state.outbox.notes.push({
      id: `note_${Date.now()}`,
      title,
      html,
      collections: cols,
      tags: [],
      createdAt: new Date().toISOString()
    });
    await Storage.saveOutbox(state.outbox);
    renderStatusPill();
    showToast("Sem conexão — nota salva na fila offline para enviar depois.", 3500);
  } finally {
    setSyncingUI(false, "", false);
  }
}

// ---------- Backup Export / Import (JSON) ----------

function exportBackupJson() {
  if (!state.cache) return;
  const payload = {
    app: "qda-codes-zotero-android",
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    libraryKey: state.cache.libraryKey,
    prefix: prefix(),
    codebook: [...state.codebook],
    recent: state.recent,
    outbox: state.outbox
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `qda-codes-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast("Backup JSON exportado!");
}

async function importBackupJson(file) {
  if (!file || !state.cache) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (data.app !== "qda-codes-zotero-android") {
      throw new Error("Arquivo não é um backup válido do QDA Codes.");
    }
    if (Array.isArray(data.codebook)) {
      rememberCodes(data.codebook);
    }
    if (Array.isArray(data.recent)) {
      state.recent = [...new Set([...data.recent.filter(isCurrentCode), ...state.recent])].slice(0, MAX_RECENT);
      Storage.saveRecent(state.cache.libraryKey, state.recent, isCurrentCode);
    }
    if (data.outbox?.tagOps) {
      for (const [annKey, delta] of Object.entries(data.outbox.tagOps)) {
        for (const t of delta.add || []) recordTagDelta(annKey, t, true);
        for (const t of delta.remove || []) recordTagDelta(annKey, t, false);
      }
      reapplyOutboxToCache(state.cache);
    }
    if (Array.isArray(data.outbox?.notes)) {
      const existingIds = new Set(state.outbox.notes.map((n) => n.id));
      for (const n of data.outbox.notes) {
        if (!existingIds.has(n.id)) state.outbox.notes.push(n);
      }
    }
    await Storage.saveOutbox(state.outbox);
    await Storage.saveLibraryCache(state.cache);
    rebuildIndexes();
    renderActiveTab();
    renderStatusPill();
    showToast("Backup importado com sucesso!");
    if (state.online && countOutboxItems(state.outbox) > 0) {
      flushOutbox({ silent: false });
    }
  } catch (err) {
    showToast(err.message || "Falha ao importar backup.", 3500);
  }
}

// ---------- Rendering (Lazy per-tab + Paginated) ----------

function renderActiveTab() {
  const tab = state.activeTab;
  if (tab === "tab-inbox") renderInbox();
  else if (tab === "tab-codes") renderCodeTree();
  else if (tab === "tab-docs") renderDocs();
  else if (tab === "tab-segments") renderSegments();
  state.dirtyTabs.delete(tab);
}

function renderHeader() {
  const lib = activeLibraryObj();
  if (!lib) {
    $("header-subtitle").textContent = "Não conectado";
    return;
  }
  const total = state.cache?.annotations?.length || 0;
  $("header-subtitle").textContent = `${lib.name} · ${total} anotações`;
}

function renderStatusPill() {
  const pill = $("btn-status-pill");
  if (!state.cache || state.settings.demoMode) {
    pill.classList.add("hidden");
    return;
  }
  const pending = countOutboxItems(state.outbox);

  if (!state.online) {
    pill.className = "status-pill offline";
    pill.textContent = pending > 0 ? `Offline · ${pending} pend.` : "Offline";
    pill.classList.remove("hidden");
  } else if (state.flushing) {
    pill.className = "status-pill saving";
    pill.textContent = "Salvando…";
    pill.classList.remove("hidden");
  } else if (pending > 0) {
    pill.className = "status-pill pending";
    pill.textContent = `${pending} pend.`;
    pill.classList.remove("hidden");
  } else {
    pill.classList.add("hidden");
  }
}

function renderSelectionBar() {
  const count = state.selectedAnnKeys.size;
  const bar = $("selection-bar");
  bar.classList.toggle("hidden", count === 0);
  if (count === 0) return;

  $("selection-count").textContent = count === 1 ? "1 selecionada" : `${count} selecionadas`;
  const last = state.recent[0];
  const repBtn = $("btn-sel-repeat");
  if (last) {
    repBtn.classList.remove("hidden");
    repBtn.textContent = `↻ ${codeParts(last, prefix()).slice(-1)[0]}`;
    repBtn.title = `Aplicar ${codePathLabel(last, prefix())}`;
  } else {
    repBtn.classList.add("hidden");
  }
}

function renderInbox() {
  const allAnns = annotationsInScope();
  const uncodedCount = allAnns.filter((a) => getAnnotationCodes(a, prefix()).length === 0).length;
  $("badge-uncoded").textContent = String(uncodedCount);

  const select = $("inbox-doc-filter");
  const prevVal = state.inboxDocKey;
  select.innerHTML = `<option value="">Todos os documentos (${state.docsList.length})</option>`;
  for (const doc of state.docsList) {
    const opt = document.createElement("option");
    opt.value = doc.key;
    opt.textContent = `${formatWorkHeader(doc)} (${doc.uncodedAnns} sem cód.)`;
    select.appendChild(opt);
  }
  select.value = prevVal;

  const lastCode = state.recent[0];
  const quickbar = $("repeat-quickbar");
  if (lastCode) {
    quickbar.classList.remove("hidden");
    $("repeat-code-name").textContent = codePathLabel(lastCode, prefix());
  } else {
    quickbar.classList.add("hidden");
  }

  let list = allAnns.filter((ann) => {
    const codes = getAnnotationCodes(ann, prefix());
    if (state.inboxFilter === "uncoded" && codes.length > 0) return false;
    if (state.inboxFilter === "coded" && codes.length === 0) return false;
    if (state.inboxDocKey) {
      const w = state.workByAnnKey.get(ann.key);
      if (!w || w.key !== state.inboxDocKey) return false;
    }
    return true;
  });

  list.sort((a, b) =>
    String(b.data?.dateModified || b.data?.dateAdded || "").localeCompare(
      String(a.data?.dateModified || a.data?.dateAdded || "")
    )
  );

  const container = $("inbox-list");
  container.innerHTML = "";
  if (!list.length) {
    container.innerHTML = `<div class="empty-state">${
      state.inboxFilter === "uncoded"
        ? "Nenhuma anotação sem código neste filtro. Tudo codificado!"
        : "Nenhuma anotação encontrada."
    }</div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  const slice = list.slice(0, state.inboxLimit);
  for (const ann of slice) {
    frag.appendChild(createAnnotationCard(ann, null, true));
  }

  if (list.length > state.inboxLimit) {
    const rem = list.length - state.inboxLimit;
    const moreBtn = document.createElement("button");
    moreBtn.className = "load-more-btn";
    moreBtn.textContent = `Carregar mais (${rem} restantes)`;
    moreBtn.addEventListener("click", () => {
      state.inboxLimit += PAGE_SIZE;
      renderInbox();
    });
    frag.appendChild(moreBtn);
  }

  container.appendChild(frag);
}

function createAnnotationCard(ann, parsedSearch = null, showWorkHeader = false) {
  const card = document.createElement("article");
  const isPending = Boolean(state.outbox?.tagOps?.[ann.key]);
  card.className =
    "ann-card" +
    (state.selectedAnnKeys.has(ann.key) ? " selected" : "") +
    (isPending ? " pending-sync" : "");
  card.dataset.annKey = ann.key;
  card.style.borderLeftColor = ann.data?.annotationColor || "#ffd400";

  const work = state.workByAnnKey.get(ann.key);
  const page = ann.data?.annotationPageLabel ? `p. ${ann.data.annotationPageLabel}` : "";
  const codes = getAnnotationCodes(ann, prefix());
  const lastCode = state.recent[0];

  const meta = document.createElement("div");
  meta.className = "ann-meta";

  const metaLeft = document.createElement("div");
  metaLeft.className = "ann-meta-left";

  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.className = "ann-checkbox";
  cb.checked = state.selectedAnnKeys.has(ann.key);
  cb.addEventListener("change", (e) => {
    e.stopPropagation();
    if (cb.checked) state.selectedAnnKeys.add(ann.key);
    else state.selectedAnnKeys.delete(ann.key);
    card.classList.toggle("selected", cb.checked);
    renderSelectionBar();
  });
  metaLeft.appendChild(cb);

  if (showWorkHeader && work) {
    const titleSpan = document.createElement("span");
    titleSpan.className = "ann-work-title";
    titleSpan.textContent = formatWorkHeader(work);
    metaLeft.appendChild(titleSpan);
  }
  meta.appendChild(metaLeft);

  if (page) {
    const pageSpan = document.createElement("span");
    pageSpan.textContent = page;
    meta.appendChild(pageSpan);
  }
  card.appendChild(meta);

  const text = (ann.data?.annotationText || "").trim();
  const textP = document.createElement("p");
  textP.className = "ann-text";
  if (text) {
    textP.innerHTML = parsedSearch ? highlightMatches(text, parsedSearch) : escapeHtml(text);
  } else {
    textP.innerHTML = `<em class="muted">(${escapeHtml(ann.data?.annotationType || "anotação")} sem texto)</em>`;
  }
  card.appendChild(textP);

  const comment = (ann.data?.annotationComment || "").trim();
  if (comment) {
    const comDiv = document.createElement("div");
    comDiv.className = "ann-comment";
    comDiv.innerHTML = parsedSearch ? highlightMatches(comment, parsedSearch) : escapeHtml(comment);
    card.appendChild(comDiv);
  }

  const footer = document.createElement("div");
  footer.className = "ann-footer";

  const chipsWrap = document.createElement("div");
  chipsWrap.className = "code-chips";
  for (const c of codes) {
    const chip = document.createElement("button");
    chip.className = "code-chip";
    chip.textContent = codePathLabel(c, prefix());
    chip.addEventListener("click", (e) => {
      e.stopPropagation();
      state.selectedCodePaths = new Set([codeKey(c, prefix())]);
      state.segmentsLimit = PAGE_SIZE;
      state.dirtyTabs.add("tab-codes");
      state.dirtyTabs.add("tab-segments");
      switchTab("tab-segments");
    });
    chipsWrap.appendChild(chip);
  }
  footer.appendChild(chipsWrap);

  const actions = document.createElement("div");
  actions.className = "ann-actions";

  if (lastCode && !hasTag(ann, lastCode)) {
    const repBtn = document.createElement("button");
    repBtn.className = "ann-btn repeat";
    repBtn.textContent = "↻";
    repBtn.title = `Aplicar ${codePathLabel(lastCode, prefix())}`;
    repBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleCodeInstant([ann.key], lastCode, true);
      showToast(`Aplicado: ${codePathLabel(lastCode, prefix())}`, 1500);
    });
    actions.appendChild(repBtn);
  }

  const codeBtn = document.createElement("button");
  codeBtn.className = "ann-btn";
  codeBtn.textContent = codes.length ? "Códigos…" : "+ Codificar";
  codeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    openCodePicker([ann.key]);
  });
  actions.appendChild(codeBtn);

  footer.appendChild(actions);
  card.appendChild(footer);

  return card;
}

function renderCodeTree() {
  const codes = allCodes();
  const root = buildCodeTree(codes, prefix());
  const activeAnns = annotationsInActiveDocs();
  computeTreeCounts(root, activeAnns, prefix());

  const unused = unusedCodes();
  const forgetBtn = $("btn-forget-unused");
  if (unused.length > 0) {
    forgetBtn.classList.remove("hidden");
    forgetBtn.textContent = `Esquecer ${unused.length} sem uso`;
  } else {
    forgetBtn.classList.add("hidden");
  }

  const activeBar = $("active-codes-bar");
  if (state.selectedCodePaths.size > 0) {
    activeBar.classList.remove("hidden");
    $("active-codes-summary").textContent =
      state.selectedCodePaths.size === 1
        ? "1 código selecionado"
        : `${state.selectedCodePaths.size} códigos selecionados`;
  } else {
    activeBar.classList.add("hidden");
  }

  const filterNorm = normalizeText(state.codeTreeFilter.trim());
  const container = $("code-tree-container");
  container.innerHTML = "";

  if (root.children.size === 0) {
    container.innerHTML = `<div class="empty-state">Nenhum código com prefixo <code>${escapeHtml(prefix())}</code> ainda. Toque em <strong>+ Novo</strong> ou codifique uma anotação.</div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  let renderedAny = false;

  function matchesSubtree(node) {
    if (!filterNorm) return true;
    if (normalizeText(node.path).includes(filterNorm)) return true;
    for (const ch of node.children.values()) {
      if (matchesSubtree(ch)) return true;
    }
    return false;
  }

  function renderNode(node, depth) {
    if (state.hideEmptyCodes && node.totalCount === 0) return;
    if (!matchesSubtree(node)) return;

    renderedAny = true;
    const pathKey = node.path.toLowerCase();
    const hasChildren = node.children.size > 0;
    const isExpanded = filterNorm ? true : state.expandedPaths.has(pathKey);
    const isSelected = state.selectedCodePaths.has(pathKey);

    const row = document.createElement("div");
    row.className = "tree-row" + (isSelected ? " selected" : "") + (node.totalCount === 0 ? " dimmed" : "");
    row.style.paddingLeft = `${8 + depth * 20}px`;

    const toggle = document.createElement("button");
    toggle.className = "tree-toggle";
    toggle.textContent = hasChildren ? (isExpanded ? "▾" : "▸") : "•";
    if (hasChildren) {
      toggle.addEventListener("click", (e) => {
        e.stopPropagation();
        if (state.expandedPaths.has(pathKey)) state.expandedPaths.delete(pathKey);
        else state.expandedPaths.add(pathKey);
        renderCodeTree();
      });
    }
    row.appendChild(toggle);

    const nameSpan = document.createElement("span");
    nameSpan.className = "tree-name";
    nameSpan.textContent = node.name;
    row.appendChild(nameSpan);

    const countSpan = document.createElement("span");
    countSpan.className = "tree-count";
    countSpan.textContent = String(node.totalCount);
    row.appendChild(countSpan);

    const menuBtn = document.createElement("button");
    menuBtn.className = "tree-menu-btn";
    menuBtn.textContent = "⋮";
    menuBtn.title = "Renomear ou mover código";
    menuBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openPromptModal({
        title: "Renomear ou mover código",
        desc: `Atual: ${node.path.replace(/\//g, " › ")}. Use "/" para mover de nível (ex.: tema/subtema). Subcódigos acompanham a mudança.`,
        initialValue: node.path,
        onConfirm: (val) => renameCodeBranch(node.path, val)
      });
    });
    row.appendChild(menuBtn);

    row.addEventListener("click", () => {
      if (state.selectedCodePaths.has(pathKey)) {
        state.selectedCodePaths.delete(pathKey);
      } else {
        state.selectedCodePaths.add(pathKey);
      }
      state.segmentsLimit = PAGE_SIZE;
      state.dirtyTabs.add("tab-segments");
      renderCodeTree();
    });

    frag.appendChild(row);

    if (hasChildren && isExpanded) {
      for (const child of node.children.values()) {
        renderNode(child, depth + 1);
      }
    }
  }

  for (const child of root.children.values()) {
    renderNode(child, 0);
  }

  if (!renderedAny) {
    container.innerHTML = `<div class="empty-state">Nenhum código corresponde ao filtro atual.</div>`;
  } else {
    container.appendChild(frag);
  }
}

function renderDocs() {
  const scopeSelect = $("scope-select");
  const prevScope = state.scopeCollectionKey;
  scopeSelect.innerHTML = `<option value="">Escopo: Toda a biblioteca</option>`;

  const cols = state.cache?.collections || [];
  const byParent = new Map();
  for (const c of cols) {
    const p = c.data?.parentCollection || "";
    if (!byParent.has(p)) byParent.set(p, []);
    byParent.get(p).push(c);
  }
  function appendColOptions(parentKey, depth) {
    const list = (byParent.get(parentKey) || []).sort((a, b) =>
      (a.data?.name || "").localeCompare(b.data?.name || "", undefined, { sensitivity: "base" })
    );
    for (const c of list) {
      const opt = document.createElement("option");
      opt.value = c.key;
      opt.textContent = `${"— ".repeat(depth)}${c.data?.name || c.key}`;
      scopeSelect.appendChild(opt);
      appendColOptions(c.key, depth + 1);
    }
  }
  appendColOptions("", 0);
  scopeSelect.value = prevScope;

  const scopedAnns = annotationsInScope();
  const scopedDocKeys = new Set(scopedAnns.map((a) => state.workByAnnKey.get(a.key)?.key).filter(Boolean));
  const filterNorm = normalizeText(state.docFilter.trim());

  const visibleDocs = state.docsList.filter((d) => {
    if (!scopedDocKeys.has(d.key)) return false;
    if (!filterNorm) return true;
    return normalizeText(formatWorkHeader(d)).includes(filterNorm);
  });

  const hint = $("active-docs-hint");
  hint.textContent =
    state.activeDocKeys.size > 0
      ? `${state.activeDocKeys.size} documento(s) ativo(s) filtrando códigos e segmentos.`
      : "Toque em documentos para ativá-los (estilo MAXQDA). Sem nenhum ativo, todos entram na contagem.";

  const listEl = $("docs-list");
  listEl.innerHTML = "";

  if (!visibleDocs.length) {
    listEl.innerHTML = `<div class="empty-state">Nenhum documento com anotações neste escopo.</div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  for (const doc of visibleDocs) {
    const active = state.activeDocKeys.has(doc.key);
    const row = document.createElement("div");
    row.className = "doc-row" + (active ? " active" : "");

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.className = "ann-checkbox";
    cb.checked = active;
    cb.addEventListener("click", (e) => e.stopPropagation());
    cb.addEventListener("change", () => toggleDocActive(doc.key));
    row.appendChild(cb);

    const info = document.createElement("div");
    info.className = "doc-info";
    info.innerHTML = `<div class="doc-title">${escapeHtml(doc.title)}</div><div class="doc-meta">${escapeHtml(
      [doc.author, doc.year].filter(Boolean).join(" · ") || "Sem autor/ano"
    )}</div>`;
    row.appendChild(info);

    const counts = document.createElement("div");
    counts.className = "doc-counts";
    counts.innerHTML = `<span><strong>${doc.codedAnns}</strong> cod.</span><span class="muted">${doc.totalAnns} total</span>`;
    row.appendChild(counts);

    row.addEventListener("click", () => toggleDocActive(doc.key));
    frag.appendChild(row);
  }
  listEl.appendChild(frag);
}

function toggleDocActive(docKey) {
  if (state.activeDocKeys.has(docKey)) state.activeDocKeys.delete(docKey);
  else state.activeDocKeys.add(docKey);
  state.dirtyTabs.add("tab-codes");
  state.dirtyTabs.add("tab-segments");
  state.segmentsLimit = PAGE_SIZE;
  renderDocs();
}

function getFilteredSegments() {
  const activeAnns = annotationsInActiveDocs();
  const parsed = parseSearchQuery(state.segmentSearchRaw);

  let allowedCodes = null;
  if (state.selectedCodePaths.size > 0) {
    allowedCodes = new Set();
    const root = buildCodeTree(allCodes(), prefix());
    function visit(node) {
      if (node.path && state.selectedCodePaths.has(node.path.toLowerCase())) {
        if (state.includeSubcodes) {
          for (const c of collectDescendantCodes(node)) allowedCodes.add(c);
        } else if (node.code) {
          allowedCodes.add(node.code);
        }
      }
      for (const ch of node.children.values()) visit(ch);
    }
    visit(root);
  }

  const segments = activeAnns.filter((ann) => {
    const codes = getAnnotationCodes(ann, prefix());
    if (allowedCodes) {
      if (!codes.some((c) => allowedCodes.has(c))) return false;
    } else {
      if (codes.length === 0) return false;
    }

    if (parsed) {
      const w = state.workByAnnKey.get(ann.key);
      const haystack = [
        ann.data?.annotationText || "",
        ann.data?.annotationComment || "",
        ann.data?.annotationPageLabel || "",
        codes.map((c) => codePathLabel(c, prefix())).join(" "),
        w ? formatWorkHeader(w) : ""
      ].join(" ");
      if (!matchesSearch(parsed, haystack)) return false;
    }
    return true;
  });

  return { segments, parsed };
}

function renderSegments() {
  const { segments, parsed } = getFilteredSegments();
  $("segments-count").textContent =
    segments.length === 1 ? "1 segmento" : `${segments.length} segmentos`;

  const ctxWrap = $("segments-context-chips");
  ctxWrap.innerHTML = "";
  for (const pathKey of state.selectedCodePaths) {
    const chip = document.createElement("button");
    chip.className = "chip active";
    chip.textContent = `${pathKey.replace(/\//g, " › ")} ✕`;
    chip.addEventListener("click", () => {
      state.selectedCodePaths.delete(pathKey);
      state.dirtyTabs.add("tab-codes");
      renderSegments();
    });
    ctxWrap.appendChild(chip);
  }
  if (state.activeDocKeys.size > 0) {
    const chip = document.createElement("button");
    chip.className = "chip";
    chip.textContent = `${state.activeDocKeys.size} doc(s) ativo(s) ✕`;
    chip.addEventListener("click", () => {
      state.activeDocKeys.clear();
      state.dirtyTabs.add("tab-docs");
      state.dirtyTabs.add("tab-codes");
      renderSegments();
    });
    ctxWrap.appendChild(chip);
  }

  const listEl = $("segments-list");
  listEl.innerHTML = "";
  if (!segments.length) {
    listEl.innerHTML = `<div class="empty-state">Nenhum segmento encontrado com os filtros atuais.</div>`;
    return;
  }

  const grouped = groupSegmentsByWork(segments, state.workByAnnKey);
  const frag = document.createDocumentFragment();
  let shown = 0;

  for (const { work, items } of grouped) {
    if (shown >= state.segmentsLimit) break;
    const header = document.createElement("div");
    header.className = "work-group-header";
    header.textContent = formatWorkHeader(work);
    frag.appendChild(header);
    for (const ann of items) {
      if (shown >= state.segmentsLimit) break;
      frag.appendChild(createAnnotationCard(ann, parsed, false));
      shown++;
    }
  }

  if (segments.length > shown) {
    const rem = segments.length - shown;
    const moreBtn = document.createElement("button");
    moreBtn.className = "load-more-btn";
    moreBtn.textContent = `Carregar mais (${rem} restantes)`;
    moreBtn.addEventListener("click", () => {
      state.segmentsLimit += PAGE_SIZE;
      renderSegments();
    });
    frag.appendChild(moreBtn);
  }

  listEl.appendChild(frag);
}

// ---------- Hierarchical Code Picker Bottom Sheet ----------

function openCodePicker(annKeys) {
  if (!annKeys.length) return;
  state.pickerOpen = true;
  state.pickerTargetKeys = [...annKeys];
  state.pickerPath = [];
  state.pickerSearch = "";
  state.pickerDirty = false;
  $("picker-search").value = "";
  $("picker-title").textContent =
    annKeys.length === 1 ? "Codificar anotação" : `Codificar ${annKeys.length} anotações`;
  $("picker-subtitle").textContent = "Toque para aplicar/remover — resposta imediata";
  $("picker-backdrop").classList.remove("hidden");
  renderPicker();
}

function closeCodePicker() {
  state.pickerOpen = false;
  $("picker-backdrop").classList.add("hidden");

  if (state.pickerDirty) {
    state.pickerDirty = false;
    rebuildIndexes();
    renderActiveTab();
    renderSelectionBar();
    // Flush queued changes right away in background
    scheduleFlush(true);
  }
}

function pickerTagState(codeTag) {
  let total = 0;
  let withTag = 0;
  for (const key of state.pickerTargetKeys) {
    const ann = state.annByKey.get(key);
    if (!ann) continue;
    total++;
    if (hasTag(ann, codeTag)) withTag++;
  }
  if (withTag === 0) return "none";
  if (withTag === total) return "all";
  return "some";
}

function renderPicker() {
  const codes = allCodes();
  const root = buildCodeTree(codes, prefix());

  const recWrap = $("picker-recent");
  const validRecents = state.recent.filter((c) => codes.includes(c)).slice(0, 6);
  if (validRecents.length && !state.pickerSearch.trim()) {
    recWrap.classList.remove("hidden");
    recWrap.innerHTML = "";
    for (const code of validRecents) {
      const st = pickerTagState(code);
      const btn = document.createElement("button");
      btn.className = "chip" + (st === "all" ? " active" : "");
      btn.dataset.code = code;
      btn.textContent = `${st === "all" ? "✓ " : st === "some" ? "– " : ""}${codePathLabel(code, prefix())}`;
      btn.addEventListener("click", () =>
        toggleCodeInstant(state.pickerTargetKeys, code, null, { fromPicker: true })
      );
      recWrap.appendChild(btn);
    }
  } else {
    recWrap.classList.add("hidden");
  }

  const listEl = $("picker-list");
  listEl.innerHTML = "";
  const query = state.pickerSearch.trim();

  if (query) {
    $("picker-breadcrumb").classList.add("hidden");
    const normQ = normalizeText(query);
    const matches = codes
      .filter((c) => normalizeText(codeLabel(c, prefix())).includes(normQ))
      .sort((a, b) =>
        codePathLabel(a, prefix()).localeCompare(codePathLabel(b, prefix()), undefined, {
          sensitivity: "base"
        })
      );

    const frag = document.createDocumentFragment();
    for (const code of matches) {
      frag.appendChild(createPickerCodeRow(codePathLabel(code, prefix()), code, false, null));
    }

    const candidate = makeCode(query, codes, prefix());
    const exactExists =
      candidate && codes.some((c) => codeKey(c, prefix()) === codeKey(candidate, prefix()));
    if (candidate && !exactExists) {
      const createRow = document.createElement("div");
      createRow.className = "picker-row picker-create";
      createRow.textContent = `+ Criar código "${codePathLabel(candidate, prefix())}" e aplicar`;
      createRow.addEventListener("click", () => {
        toggleCodeInstant(state.pickerTargetKeys, candidate, true, { fromPicker: true });
        state.pickerSearch = "";
        $("picker-search").value = "";
        renderPicker();
      });
      frag.appendChild(createRow);
    }
    listEl.appendChild(frag);
    return;
  }

  const crumbWrap = $("picker-breadcrumb");
  if (state.pickerPath.length > 0) {
    crumbWrap.classList.remove("hidden");
    crumbWrap.innerHTML = "";
    const rootBtn = document.createElement("button");
    rootBtn.className = "crumb-btn";
    rootBtn.textContent = "Raiz";
    rootBtn.addEventListener("click", () => {
      state.pickerPath = [];
      renderPicker();
    });
    crumbWrap.appendChild(rootBtn);

    state.pickerPath.forEach((part, idx) => {
      const sep = document.createElement("span");
      sep.textContent = "›";
      crumbWrap.appendChild(sep);
      const btn = document.createElement("button");
      btn.className = "crumb-btn";
      btn.textContent = part;
      btn.addEventListener("click", () => {
        state.pickerPath = state.pickerPath.slice(0, idx + 1);
        renderPicker();
      });
      crumbWrap.appendChild(btn);
    });
  } else {
    crumbWrap.classList.add("hidden");
  }

  let node = root;
  for (const part of state.pickerPath) {
    node = node.children.get(part.toLowerCase());
    if (!node) {
      state.pickerPath = [];
      node = root;
      break;
    }
  }

  const frag = document.createDocumentFragment();
  if (node !== root && node.code) {
    frag.appendChild(createPickerCodeRow(`${node.name} (o próprio)`, node.code, false, null));
  }

  if (node.children.size === 0 && !node.code) {
    listEl.innerHTML = `<div class="empty-state">Digite acima para criar seu primeiro código (ex.: <code>tema/subtema</code>).</div>`;
    return;
  }

  for (const child of node.children.values()) {
    const hasKids = child.children.size > 0;
    const codeForRow = child.code || makeCode(child.path, codes, prefix());
    frag.appendChild(
      createPickerCodeRow(child.name, codeForRow, hasKids, () => {
        state.pickerPath = [...state.pickerPath, child.name];
        renderPicker();
      })
    );
  }
  listEl.appendChild(frag);
}

function createPickerCodeRow(label, codeTag, hasChildren, onDrill) {
  const row = document.createElement("div");
  row.className = "picker-row";
  const st = pickerTagState(codeTag);

  const check = document.createElement("button");
  check.className = "picker-check" + (st === "all" ? " all" : st === "some" ? " some" : "");
  check.dataset.code = codeTag;
  check.textContent = st === "all" ? "✓" : st === "some" ? "–" : "";
  check.title = "Aplicar / remover este código";
  check.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleCodeInstant(state.pickerTargetKeys, codeTag, null, { fromPicker: true });
  });
  row.appendChild(check);

  const labelEl = document.createElement("div");
  labelEl.className = "picker-label";
  labelEl.textContent = label;
  row.appendChild(labelEl);

  if (hasChildren && onDrill) {
    const drill = document.createElement("button");
    drill.className = "picker-drill";
    drill.textContent = "Subcódigos ›";
    drill.addEventListener("click", (e) => {
      e.stopPropagation();
      onDrill();
    });
    row.appendChild(drill);
    row.addEventListener("click", onDrill);
  } else {
    row.addEventListener("click", () =>
      toggleCodeInstant(state.pickerTargetKeys, codeTag, null, { fromPicker: true })
    );
  }

  return row;
}

// ---------- Modals & Navigation ----------

let promptCallback = null;

function openPromptModal({ title, desc, initialValue = "", onConfirm }) {
  $("prompt-title").textContent = title;
  $("prompt-desc").textContent = desc || "";
  $("prompt-input").value = initialValue;
  promptCallback = onConfirm;
  $("prompt-backdrop").classList.remove("hidden");
  setTimeout(() => $("prompt-input").focus(), 50);
}

function closePromptModal() {
  $("prompt-backdrop").classList.add("hidden");
  promptCallback = null;
}

function openSettings() {
  const libSel = $("set-library");
  libSel.innerHTML = "";
  for (const lib of state.settings.libraries || []) {
    const opt = document.createElement("option");
    opt.value = lib.key;
    opt.textContent = lib.name + (lib.editable ? "" : " (somente leitura)");
    libSel.appendChild(opt);
  }
  libSel.value = state.settings.activeLibraryKey;
  $("set-autosync").value = String(state.settings.autoSyncSeconds ?? 20);
  $("set-prefix").value = state.settings.prefix || "cod:";
  $("set-theme").value = state.settings.theme || "auto";

  const lastSync = state.cache?.lastSyncAt
    ? new Date(state.cache.lastSyncAt).toLocaleString("pt-BR")
    : "nunca";
  const pending = countOutboxItems(state.outbox);
  const libTagCount = libraryCodeTags().length;
  $("set-sync-info").textContent = `App v4 · Tags "${prefix()}" na biblioteca: ${libTagCount} · Último sync: ${lastSync} · Pendências: ${pending}`;

  $("settings-backdrop").classList.remove("hidden");
}

function closeSettings() {
  $("settings-backdrop").classList.add("hidden");
}

function switchTab(tabId) {
  state.activeTab = tabId;
  document.querySelectorAll(".tab-panel").forEach((el) => {
    el.classList.toggle("active", el.id === tabId);
  });
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabId);
  });
  if (state.dirtyTabs.has(tabId)) {
    renderActiveTab();
  }
}

// ---------- Event Wiring ----------

function wireEvents() {
  // Network & visibility lifecycle for offline queue + silent auto-sync
  window.addEventListener("online", () => {
    state.online = true;
    renderStatusPill();
    showToast("Conexão restabelecida — sincronizando…", 2000);
    flushOutbox({ silent: false }).then(() => performSync({ full: false, silent: true }));
  });

  window.addEventListener("offline", () => {
    state.online = false;
    renderStatusPill();
    showToast("Modo offline ativo — suas alterações serão salvas localmente.", 3000);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      triggerFocusAutoSync();
    }
  });

  window.addEventListener("focus", () => {
    triggerFocusAutoSync();
  });

  // Setup
  $("btn-setup-connect").addEventListener("click", () => connectWithKey($("setup-api-key").value));
  $("setup-api-key").addEventListener("keydown", (e) => {
    if (e.key === "Enter") connectWithKey($("setup-api-key").value);
  });
  $("btn-setup-demo").addEventListener("click", startDemoMode);

  // Header
  $("btn-sync").addEventListener("click", () => performSync({ full: false, silent: false }));
  $("btn-settings").addEventListener("click", openSettings);
  $("btn-status-pill").addEventListener("click", () => {
    if (!state.online) {
      showToast("Sem internet. As alterações pendentes serão enviadas assim que reconectar.", 3200);
    } else {
      flushOutbox({ silent: false });
    }
  });

  // Bottom nav
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Selection bar
  $("btn-sel-clear").addEventListener("click", () => {
    state.selectedAnnKeys.clear();
    renderSelectionBar();
    renderActiveTab();
  });
  $("btn-sel-code").addEventListener("click", () => openCodePicker([...state.selectedAnnKeys]));
  $("btn-sel-repeat").addEventListener("click", () => {
    const last = state.recent[0];
    if (last) {
      toggleCodeInstant([...state.selectedAnnKeys], last, true);
      showToast(`Aplicado: ${codePathLabel(last, prefix())}`, 1800);
    }
  });
  $("btn-sel-copy").addEventListener("click", async () => {
    const segs = [...state.selectedAnnKeys].map((k) => state.annByKey.get(k)).filter(Boolean);
    const txt = formatSegmentsAsText(segs, state.workByAnnKey, prefix());
    await navigator.clipboard.writeText(txt);
    showToast(`${segs.length} segmento(s) copiado(s)!`);
  });
  $("btn-sel-note").addEventListener("click", () => {
    const segs = [...state.selectedAnnKeys].map((k) => state.annByKey.get(k)).filter(Boolean);
    createZoteroNoteFromSegments(segs);
  });

  // Inbox tab
  document.querySelectorAll("#inbox-filter-chips .chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll("#inbox-filter-chips .chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      state.inboxFilter = chip.dataset.filter;
      state.inboxLimit = PAGE_SIZE;
      renderInbox();
    });
  });
  $("inbox-doc-filter").addEventListener("change", (e) => {
    state.inboxDocKey = e.target.value;
    state.inboxLimit = PAGE_SIZE;
    renderInbox();
  });
  $("btn-inbox-select-all").addEventListener("click", () => {
    const cards = $("inbox-list").querySelectorAll(".ann-checkbox");
    const allChecked = cards.length > 0 && [...cards].every((c) => c.checked);
    cards.forEach((c) => {
      c.checked = !allChecked;
      c.dispatchEvent(new Event("change"));
    });
  });

  // Codes tab
  $("code-tree-filter").addEventListener("input", (e) => {
    state.codeTreeFilter = e.target.value;
    renderCodeTree();
  });
  $("btn-new-code").addEventListener("click", () => {
    openPromptModal({
      title: "Novo código no codebook",
      desc: "Use / para criar subcódigos (ex.: metodologia/entrevistas).",
      initialValue: "",
      onConfirm: (val) => {
        const code = makeCode(val, allCodes(), prefix());
        if (!code) return;
        rememberCodes([code]);
        renderCodeTree();
        showToast(`Código criado: ${codePathLabel(code, prefix())}`);
      }
    });
  });
  $("btn-tree-expand").addEventListener("click", () => {
    const root = buildCodeTree(allCodes(), prefix());
    function addAll(n) {
      if (n.path && n.children.size) state.expandedPaths.add(n.path.toLowerCase());
      for (const ch of n.children.values()) addAll(ch);
    }
    addAll(root);
    renderCodeTree();
  });
  $("btn-tree-collapse").addEventListener("click", () => {
    state.expandedPaths.clear();
    renderCodeTree();
  });
  $("chk-hide-empty").addEventListener("change", (e) => {
    state.hideEmptyCodes = e.target.checked;
    renderCodeTree();
  });
  $("btn-forget-unused").addEventListener("click", () => {
    const unused = unusedCodes();
    if (!unused.length) return;
    if (!confirm(`Remover ${unused.length} código(s) sem segmentos do codebook local?`)) return;
    const used = usedCodesSet();
    state.codebook = new Set([...state.codebook].filter((c) => used.has(c)));
    Storage.saveCodebook(state.cache.libraryKey, state.codebook, isCurrentCode);
    renderCodeTree();
    showToast("Códigos sem uso removidos do codebook.");
  });
  $("btn-view-selected-segments").addEventListener("click", () => {
    state.dirtyTabs.add("tab-segments");
    switchTab("tab-segments");
  });
  $("btn-clear-selected-codes").addEventListener("click", () => {
    state.selectedCodePaths.clear();
    state.dirtyTabs.add("tab-segments");
    renderCodeTree();
  });

  // Docs tab
  $("scope-select").addEventListener("change", (e) => {
    state.scopeCollectionKey = e.target.value;
    state.activeDocKeys.clear();
    markAllTabsDirty();
    renderDocs();
  });
  $("doc-filter-input").addEventListener("input", (e) => {
    state.docFilter = e.target.value;
    renderDocs();
  });
  $("btn-docs-all").addEventListener("click", () => {
    const filterNorm = normalizeText(state.docFilter.trim());
    for (const d of state.docsList) {
      if (!filterNorm || normalizeText(formatWorkHeader(d)).includes(filterNorm)) {
        state.activeDocKeys.add(d.key);
      }
    }
    state.dirtyTabs.add("tab-codes");
    state.dirtyTabs.add("tab-segments");
    renderDocs();
  });
  $("btn-docs-none").addEventListener("click", () => {
    state.activeDocKeys.clear();
    state.dirtyTabs.add("tab-codes");
    state.dirtyTabs.add("tab-segments");
    renderDocs();
  });

  // Segments tab
  $("segment-search").addEventListener("input", (e) => {
    state.segmentSearchRaw = e.target.value;
    state.segmentsLimit = PAGE_SIZE;
    renderSegments();
  });
  $("chk-include-subcodes").addEventListener("change", (e) => {
    state.includeSubcodes = e.target.checked;
    state.segmentsLimit = PAGE_SIZE;
    renderSegments();
  });
  $("btn-seg-copy-all").addEventListener("click", async () => {
    const { segments } = getFilteredSegments();
    if (!segments.length) return showToast("Nenhum segmento listado.");
    await navigator.clipboard.writeText(formatSegmentsAsText(segments, state.workByAnnKey, prefix()));
    showToast(`${segments.length} segmento(s) copiado(s)!`);
  });
  $("btn-seg-note-all").addEventListener("click", () => {
    const { segments } = getFilteredSegments();
    createZoteroNoteFromSegments(segments);
  });

  // Code Picker
  $("btn-picker-close").addEventListener("click", closeCodePicker);
  $("picker-backdrop").addEventListener("click", (e) => {
    if (e.target === $("picker-backdrop")) closeCodePicker();
  });
  $("picker-search").addEventListener("input", (e) => {
    state.pickerSearch = e.target.value;
    renderPicker();
  });

  // Settings
  $("btn-settings-close").addEventListener("click", closeSettings);
  $("settings-backdrop").addEventListener("click", (e) => {
    if (e.target === $("settings-backdrop")) closeSettings();
  });
  $("set-library").addEventListener("change", async (e) => {
    state.settings = Storage.saveSettings({ activeLibraryKey: e.target.value });
    closeSettings();
    await loadActiveLibraryAndShow(true);
  });
  $("set-autosync").addEventListener("change", (e) => {
    state.settings = Storage.saveSettings({ autoSyncSeconds: Number(e.target.value) });
    setupAutoSync();
    showToast(
      Number(e.target.value) > 0
        ? `Sincronização automática: a cada ${e.target.value}s`
        : "Sincronização automática desligada"
    );
  });
  $("set-prefix").addEventListener("change", (e) => {
    const next = (e.target.value || "").trim() || "cod:";
    state.settings = Storage.saveSettings({ prefix: next });
    if (state.cache?.libraryKey) {
      state.codebook = Storage.getCodebook(state.cache.libraryKey, isCurrentCode);
      state.recent = Storage.getRecent(state.cache.libraryKey, isCurrentCode);
    }
    rebuildIndexes();
    renderActiveTab();
    showToast(`Prefixo alterado para "${next}"`);
  });
  $("set-theme").addEventListener("change", (e) => {
    state.settings = Storage.saveSettings({ theme: e.target.value });
    applyTheme(e.target.value);
  });
  $("btn-export-backup").addEventListener("click", exportBackupJson);
  $("btn-import-backup").addEventListener("click", () => $("input-import-backup").click());
  $("input-import-backup").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) importBackupJson(file);
    e.target.value = "";
  });
  $("btn-full-resync").addEventListener("click", () => {
    closeSettings();
    performSync({ full: true, silent: false });
  });
  $("btn-disconnect").addEventListener("click", async () => {
    if (!confirm("Desconectar esta conta Zotero deste aparelho?")) return;
    if (state.cache?.libraryKey) await Storage.deleteLibraryCache(state.cache.libraryKey);
    Storage.clearCredentials();
    state.settings = Storage.getSettings();
    state.cache = null;
    state.outbox = emptyOutbox("");
    setupAutoSync();
    closeSettings();
    $("main-app").classList.add("hidden");
    $("bottom-nav").classList.add("hidden");
    $("setup-view").classList.remove("hidden");
    $("header-subtitle").textContent = "Não conectado";
    renderStatusPill();
  });

  // Prompt modal
  $("btn-prompt-cancel").addEventListener("click", closePromptModal);
  $("btn-prompt-ok").addEventListener("click", () => {
    const val = $("prompt-input").value;
    const cb = promptCallback;
    closePromptModal();
    if (cb) cb(val);
  });
  $("prompt-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("btn-prompt-ok").click();
    if (e.key === "Escape") closePromptModal();
  });
}

// ---------- Boot ----------

async function init() {
  applyTheme(state.settings.theme);
  wireEvents();

  if ("serviceWorker" in navigator) {
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    });
    navigator.serviceWorker.register("./sw.js").then((reg) => reg.update()).catch(() => {});
  }

  if ((state.settings.apiKey || state.settings.demoMode) && state.settings.activeLibraryKey) {
    await loadActiveLibraryAndShow(false);
  } else {
    $("setup-view").classList.remove("hidden");
  }
}

init();
