// QDA Codes Android — Main Application Controller
// v8: Analytical matrices (Code x Doc/Collection, Co-occurrence) + CSV/Markdown/JSON/REFI-QDA export & import

import { Storage, emptyOutbox, countOutboxItems } from "./storage.js";
import { ZoteroApiClient } from "./zotero-api.js";
import { createDemoLibrary } from "./demo-data.js";
import { t, setLanguage, getLanguage, applyDomTranslations } from "./i18n.js";
import {
  MAX_RECENT,
  MAX_PINNED,
  CODE_COLORS,
  MEMO_SEPARATOR,
  normalizeText,
  isCode,
  codeLabel,
  codeParts,
  codePathLabel,
  codeKey,
  withParentCodes,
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
  formatWorkHeader,
  normalizeColor,
  normalizeMeta,
  serializeMeta,
  metaTime,
  parseSyncNote,
  buildSyncNoteHtml,
  inVivoCandidate,
  sortSegments
} from "./qda-core.js";
import {
  isoDate,
  buildCodeDocMatrix,
  buildCooccurrenceMatrix,
  exportSegmentsCSV,
  exportSegmentsMarkdown,
  exportCodeDocMatrixCSV,
  exportCodeDocMatrixTSV,
  exportCooccurrenceCSV,
  exportCooccurrenceTSV,
  exportCodebookMarkdown,
  exportCodebookJSON,
  exportCodebookQDC,
  parseCodebookJSON,
  parseCodebookQDC,
  downloadTextFile
} from "./qda-analytics.js";

const $ = (id) => document.getElementById(id);
const PAGE_SIZE = 60;
const FLUSH_DEBOUNCE_MS = 700;
const FOCUS_SYNC_COOLDOWN_MS = 1500;

const state = {
  settings: Storage.getSettings(),
  cache: null,
  outbox: emptyOutbox(""),
  codebook: new Set(),
  recent: [],
  pinned: [],
  codeMeta: new Map(),

  // Derived indexes
  annByKey: new Map(),
  workByAnnKey: new Map(),
  docsList: [],
  collectionDescendants: new Map(),

  // UI state
  activeTab: "tab-inbox",
  dirtyTabs: new Set(["tab-inbox", "tab-codes", "tab-docs", "tab-segments", "tab-matrices"]),
  inboxFilter: "uncoded",
  inboxDocKey: "",
  inboxLimit: PAGE_SIZE,
  segmentsLimit: PAGE_SIZE,
  scopeCollectionKey: "",
  activeDocKeys: new Set(),
  selectedCodePaths: new Set(),
  excludedCodePaths: new Set(),
  codeQueryMode: "or",
  segmentSort: "docPage",
  segmentTypeFilter: "",
  segmentColorFilter: "",
  expandedPaths: new Set(),
  hideEmptyCodes: false,
  includeSubcodes: true,
  segmentSearchRaw: "",
  codeTreeFilter: "",
  docFilter: "",
  selectedAnnKeys: new Set(),

  // Matrix UI state
  matrixMode: "doc", // "doc" | "cooc"
  matrixByCollection: false,
  matrixView: "heatmap", // "heatmap" | "bubbles"
  matrixSelectedOnly: false,

  // Code picker state
  pickerOpen: false,
  pickerTargetKeys: [],
  pickerPath: [],
  pickerSearch: "",
  pickerDirty: false,

  // Sync / network state
  online: navigator.onLine !== false,
  syncing: false,
  syncMessage: "",
  syncAbort: null,
  lastSyncError: "",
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

function applyLanguage(lang) {
  setLanguage(lang || "en");
  applyDomTranslations();
  if ($("setup-language")) $("setup-language").value = getLanguage();
  if ($("set-language")) $("set-language").value = getLanguage();
  markAllTabsDirty();
  renderHeader();
  renderStatusPill();
  renderSelectionBar();
  if (state.cache) renderActiveTab();
  if (state.pickerOpen) renderPicker();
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
  return (state.cache?.libraryTags || []).filter((tag) => isCurrentCode(tag));
}

// The codes stored somewhere: in the local codebook, library tags, or annotations
function storedCodes() {
  const set = new Set(state.codebook);
  for (const tag of libraryCodeTags()) set.add(tag);
  for (const ann of state.cache?.annotations || []) {
    for (const c of getAnnotationCodes(ann, prefix())) set.add(c);
  }
  return [...set];
}

// Every code of the library: stored codes plus every ancestor hierarchy level
// ("cod:theme" when only "cod:theme/sub" is stored). Parents are derived here
// and not saved unless given a color, memo, or pin (keepParentCodes).
function allCodes() {
  return withParentCodes(storedCodes(), prefix());
}

// Saves in the codebook any derived parent codes whose keys are listed, so they
// remain even if their subcodes are later moved or deleted.
function keepParentCodes(keys) {
  const wanted = new Set(keys);
  if (!wanted.size) return;
  const stored = storedCodes();
  const parents = withParentCodes(stored, prefix())
    .slice(stored.length)
    .filter((c) => wanted.has(codeKey(c, prefix())));
  if (parents.length) {
    rememberCodes(parents);
  }
}

function remainingKeys(goneSet) {
  const left = storedCodes().filter((c) => !goneSet.has(c));
  return new Set(withParentCodes(left, prefix()).map((c) => codeKey(c, prefix())));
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
  const parentKeys = new Set(
    withParentCodes([...used], prefix())
      .slice(used.size)
      .map((c) => codeKey(c, prefix()))
  );
  return [...state.codebook].filter((c) => !used.has(c) && !parentKeys.has(codeKey(c, prefix())));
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

function metaKeyOf(codeOrPath) {
  const s = String(codeOrPath || "");
  if (isCurrentCode(s)) return codeKey(s, prefix());
  return s.split("/").map((p) => p.trim()).filter(Boolean).join("/").toLowerCase();
}

function getCodeMeta(codeOrPath) {
  const rec = state.codeMeta.get(metaKeyOf(codeOrPath));
  if (!rec || rec.removed) return { color: null, memo: "", updatedAt: rec?.updatedAt || 0 };
  return rec;
}

function getCodeColor(codeOrPath) {
  return getCodeMeta(codeOrPath).color || null;
}

function makeColorDot(color) {
  if (!color) return null;
  const dot = document.createElement("span");
  dot.className = "code-dot";
  dot.style.backgroundColor = color;
  return dot;
}

function saveCodeMetaState() {
  if (!state.cache?.libraryKey) return;
  Storage.saveCodeMeta(state.cache.libraryKey, prefix(), state.codeMeta);
}

function markCodebookDirty() {
  if (state.settings.demoMode || !isEditable() || state.settings.syncCodebookNote === false) return;
  state.outbox.syncCodebookDirty = true;
  Storage.saveOutbox(state.outbox);
  renderStatusPill();
  scheduleFlush(false);
}

function mergeSyncNotesIntoState(syncNotes) {
  if (!Array.isArray(syncNotes) || !syncNotes.length || !state.cache?.libraryKey) return false;
  if (state.settings.syncCodebookNote === false) return false;
  const pKey = prefix().toLowerCase();
  let metaChanged = false;
  let bookChanged = false;

  for (const note of syncNotes) {
    const html = note?.data?.note || "";
    const parsed = parseSyncNote(html);
    const section = parsed?.prefixes?.[pKey];
    if (!section) continue;

    for (const [k, v] of Object.entries(section.meta || {})) {
      const rec = normalizeMeta(v);
      if (!rec || !k) continue;
      const cur = state.codeMeta.get(k);
      if (!cur || rec.updatedAt > (cur.updatedAt || 0)) {
        state.codeMeta.set(k, rec);
        metaChanged = true;
      }
    }

    const used = usedCodesSet();
    const isRemoved = (c) => Boolean(state.codeMeta.get(codeKey(c, prefix()))?.removed);
    for (const code of Array.isArray(section.codes) ? section.codes : []) {
      if (typeof code !== "string" || !isCurrentCode(code) || state.codebook.has(code) || isRemoved(code)) continue;
      state.codebook.add(code);
      bookChanged = true;
    }
    for (const code of [...state.codebook]) {
      if (!used.has(code) && isRemoved(code)) {
        state.codebook.delete(code);
        bookChanged = true;
      }
    }
  }

  // Keep parent codes that have a live color or memo (e.g. synced from desktop)
  keepParentCodes(
    [...state.codeMeta.entries()]
      .filter(([, rec]) => rec && !rec.removed && (rec.color || rec.memo))
      .map(([k]) => k)
  );

  if (metaChanged) saveCodeMetaState();
  if (bookChanged) Storage.saveCodebook(state.cache.libraryKey, state.codebook, isCurrentCode);
  return metaChanged || bookChanged;
}

function buildLocalSyncSection() {
  const meta = {};
  const entries = [...state.codeMeta.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  for (const [k, rec] of entries) {
    meta[k] = serializeMeta(rec);
  }
  return { codes: [...new Set(storedCodes())].sort(), meta };
}

function togglePinCode(code) {
  const key = codeKey(code, prefix());
  const idx = state.pinned.findIndex((c) => codeKey(c, prefix()) === key);
  if (idx !== -1) {
    state.pinned.splice(idx, 1);
    Storage.savePinned(state.cache.libraryKey, state.pinned, isCurrentCode);
    showToast(t("unpinnedToast", { path: codePathLabel(code, prefix()) }));
  } else {
    if (state.pinned.length >= MAX_PINNED) {
      showToast(t("maxPinnedToast"));
      return;
    }
    keepParentCodes([key]);
    state.pinned.push(code);
    Storage.savePinned(state.cache.libraryKey, state.pinned, isCurrentCode);
    showToast(t("pinnedToast", { path: codePathLabel(code, prefix()), slot: state.pinned.length }));
  }
  renderCodeTree();
}

function markAllTabsDirty() {
  state.dirtyTabs.add("tab-inbox");
  state.dirtyTabs.add("tab-codes");
  state.dirtyTabs.add("tab-docs");
  state.dirtyTabs.add("tab-segments");
  state.dirtyTabs.add("tab-matrices");
}

// ---------- Outbox (Offline Queue + Delta Merge) ----------

function applyDeltaToTags(existingTags, delta) {
  const removeSet = new Set(delta?.remove || []);
  const addList = delta?.add || [];
  const seen = new Set();
  const out = [];

  for (const tag of existingTags || []) {
    const name = typeof tag === "string" ? tag : tag.tag;
    if (removeSet.has(name) || seen.has(name)) continue;
    seen.add(name);
    out.push(typeof tag === "string" ? { tag: name } : { ...tag });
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
    entry.remove = entry.remove.filter((x) => x !== tagName);
    if (!entry.add.includes(tagName)) entry.add.push(tagName);
  } else {
    entry.add = entry.add.filter((x) => x !== tagName);
    if (!entry.remove.includes(tagName)) entry.remove.push(tagName);
  }

  if (entry.add.length === 0 && entry.remove.length === 0) {
    delete ops[annKey];
  } else {
    ops[annKey] = entry;
  }
}

function reapplyOutboxToCache(record) {
  const ops = state.outbox?.tagOps || {};
  const commentOps = state.outbox?.commentOps || {};
  const hasTagOps = Object.keys(ops).length > 0;
  const hasCommentOps = Object.keys(commentOps).length > 0;
  if (!hasTagOps && !hasCommentOps) return;
  for (const ann of record.annotations || []) {
    const delta = ops[ann.key];
    if (delta) {
      ann.data.tags = applyDeltaToTags(ann.data.tags, delta);
    }
    if (Object.prototype.hasOwnProperty.call(commentOps, ann.key)) {
      ann.data.annotationComment = commentOps[ann.key];
    }
  }
}

function saveAnnotationComment(annKey, newComment) {
  if (!isEditable()) {
    showToast(t("readOnlyLibrary"), 3500);
    return;
  }
  const ann = state.annByKey.get(annKey);
  if (!ann) return;
  const cleaned = String(newComment || "").trim();
  if ((ann.data.annotationComment || "").trim() === cleaned) return;

  ann.data.annotationComment = cleaned;
  if (!state.settings.demoMode) {
    if (!state.outbox.commentOps) state.outbox.commentOps = {};
    state.outbox.commentOps[annKey] = cleaned;
    Storage.saveOutbox(state.outbox);
  }
  Storage.saveLibraryCache(state.cache);
  renderStatusPill();
  scheduleFlush(false);
  markAllTabsDirty();
  renderActiveTab();
  showToast(state.online || state.settings.demoMode ? t("commentSaved") : t("commentSavedOffline"), 1800);
}

function scheduleFlush(immediate = false) {
  clearTimeout(flushTimer);
  if (state.settings.demoMode) {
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
    if (!silent) showToast(t("offlineQueueMsg", { n: pendingCount }));
    return { flushed: 0, remaining: pendingCount };
  }

  state.flushing = true;
  renderStatusPill();

  let flushed = 0;
  try {
    const client = new ZoteroApiClient(state.settings.apiKey);
    const libKey = state.cache.libraryKey;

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
          tags: (ann.data.tags || []).map((x) => (typeof x === "string" ? { tag: x } : { ...x })),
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

    // Flush inline annotation comments
    const commentKeys = Object.keys(state.outbox.commentOps || {});
    if (commentKeys.length > 0) {
      const updates = [];
      for (const annKey of commentKeys) {
        const ann = state.annByKey.get(annKey);
        if (!ann) {
          delete state.outbox.commentOps[annKey];
          continue;
        }
        updates.push({
          key: ann.key,
          version: ann.version,
          comment: state.outbox.commentOps[annKey]
        });
      }

      if (updates.length > 0) {
        const { updatedItems, failed, lastVersion } = await client.updateAnnotationComments(libKey, updates);
        for (const [key, serverItem] of updatedItems) {
          if (serverItem) {
            const idx = state.cache.annotations.findIndex((a) => a.key === key);
            if (idx !== -1) state.cache.annotations[idx] = serverItem;
            state.annByKey.set(key, serverItem);
          }
          delete state.outbox.commentOps[key];
          flushed++;
        }

        const conflictKeys = failed
          .filter((f) => f.error?.code === 412 || String(f.error?.message || "").includes("changed"))
          .map((f) => f.item.key);
        if (conflictKeys.length > 0) {
          const latestItems = await client.fetchItemsByKeys(libKey, conflictKeys);
          const retryUpdates = latestItems
            .filter((fresh) => Object.prototype.hasOwnProperty.call(state.outbox.commentOps, fresh.key))
            .map((fresh) => ({
              key: fresh.key,
              version: fresh.version,
              comment: state.outbox.commentOps[fresh.key]
            }));
          if (retryUpdates.length > 0) {
            const retryRes = await client.updateAnnotationComments(libKey, retryUpdates);
            for (const [key, serverItem] of retryRes.updatedItems) {
              if (serverItem) {
                const idx = state.cache.annotations.findIndex((a) => a.key === key);
                if (idx !== -1) state.cache.annotations[idx] = serverItem;
                state.annByKey.set(key, serverItem);
              }
              delete state.outbox.commentOps[key];
              flushed++;
            }
          }
        }
        if (lastVersion > (state.cache.lastVersion || 0)) {
          state.cache.lastVersion = lastVersion;
        }
      }
    }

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

    // Flush syncable codebook note (_qda-codes-codebook)
    if (state.outbox.syncCodebookDirty && state.settings.syncCodebookNote !== false && isEditable()) {
      try {
        const freshNotes = await client.fetchSyncNotes(libKey);
        if (freshNotes && freshNotes.length) {
          state.cache.syncNotes = freshNotes;
          mergeSyncNotesIntoState(freshNotes);
        }
        const existingNote = (state.cache.syncNotes || [])[0] || null;
        const stored = existingNote ? parseSyncNote(existingNote.data?.note || "") : null;
        const section = buildLocalSyncSection();
        if (existingNote || section.codes.length || Object.keys(section.meta).length) {
          const payload = {
            qdaCodesCodebook: 1,
            prefixes: { ...(stored?.prefixes || {}), [prefix().toLowerCase()]: section }
          };
          const html = buildSyncNoteHtml(prefix(), allCodes(), state.codeMeta, payload);
          const savedNote = await client.saveSyncNote(libKey, existingNote, html);
          if (savedNote) {
            state.cache.syncNotes = [savedNote];
          }
        }
        state.outbox.syncCodebookDirty = false;
        flushed++;
      } catch (e) {
        console.warn("Codebook sync note save deferred:", e);
      }
    }

    await Storage.saveOutbox(state.outbox);
    await Storage.saveLibraryCache(state.cache);

    document.querySelectorAll(".ann-card.pending-sync").forEach((el) => {
      const k = el.dataset.annKey;
      if (!state.outbox.tagOps?.[k] && !Object.prototype.hasOwnProperty.call(state.outbox.commentOps || {}, k)) {
        el.classList.remove("pending-sync");
      }
    });

    const remaining = countOutboxItems(state.outbox);
    if (!silent && flushed > 0) {
      showToast(t("flushedToast", { n: flushed }));
    }
    return { flushed, remaining };
  } catch (err) {
    console.warn("Outbox flush deferred:", err);
    if (!silent) showToast(t("flushDeferred"), 3200);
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
    const title = workItem?.data?.title || att?.data?.title || "Untitled document";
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

function setSyncingUI(flag, message = "", silent = false) {
  state.syncing = flag;
  state.syncMessage = flag ? message || t("syncing") : "";
  $("btn-sync").classList.toggle("spinning", flag);
  if (!silent) {
    $("sync-banner").classList.toggle("hidden", !flag);
    $("sync-banner-text").textContent = message || t("syncing");
  } else if (!flag) {
    $("sync-banner").classList.add("hidden");
  }
}

function progressVars(vars = {}) {
  const locale = getLanguage() === "pt" ? "pt-BR" : "en-US";
  const out = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, Number(v).toLocaleString(locale)]));
  if (vars.total) out.percent = Math.floor((vars.done / vars.total) * 100);
  return out;
}

function showSyncProgress(message) {
  state.syncMessage = message;
  $("sync-banner-text").textContent = message;
}

// What is being synced is of a library that is no longer the one in use
function cancelSync() {
  state.syncAbort?.abort();
  state.syncAbort = null;
  setSyncingUI(false);
}

async function performSync({ full = false, silent = false } = {}) {
  if (state.syncing) {
    if (!silent) {
      $("sync-banner").classList.remove("hidden");
      $("sync-banner-text").textContent = state.syncMessage;
    }
    return;
  }
  if (state.settings.demoMode) {
    if (!silent) showToast(t("demoNoSync"));
    return;
  }
  if (!state.settings.apiKey || !state.settings.activeLibraryKey) return;
  if (!state.online) {
    renderStatusPill();
    if (!silent) showToast(t("offlineUsingCache"), 2600);
    return;
  }

  if (countOutboxItems(state.outbox) > 0) {
    await flushOutbox({ silent: true });
  }

  const client = new ZoteroApiClient(state.settings.apiKey);

  const needsTagsFetch =
    !Array.isArray(state.cache?.libraryTags) || !Array.isArray(state.cache?.syncNotes);
  if (silent && !full && !needsTagsFetch && state.cache?.lastVersion > 0) {
    try {
      const changed = await client.hasLibraryChanged(
        state.settings.activeLibraryKey,
        state.cache.lastVersion
      );
      if (!changed) return;
    } catch {
      return;
    }
  }

  if (state.syncing) return; // another one began while this one asked

  // A first download is long: it is always shown, whoever began it
  const quiet = silent && !full && state.cache?.lastVersion > 0;
  const abort = new AbortController();
  state.syncAbort = abort;
  setSyncingUI(true, full ? t("resyncing") : t("syncingZotero"), quiet);

  try {
    const patient = new ZoteroApiClient(state.settings.apiKey, { signal: abort.signal, patient: true });
    const { record, changedAnnotationCount } = await patient.syncLibrary(
      state.settings.activeLibraryKey,
      full ? null : state.cache,
      (key, vars) => {
        if (state.syncAbort === abort) showSyncProgress(t(key, progressVars(vars)));
      },
      prefix(),
      Storage.pages
    );
    if (state.syncAbort !== abort) return;

    reapplyOutboxToCache(record);
    state.cache = record;
    mergeSyncNotesIntoState(record.syncNotes);
    await Storage.saveLibraryCache(record);
    await Storage.pages.clear(record.libraryKey);
    state.lastSyncError = "";
    rebuildIndexes();
    renderActiveTab();
    renderHeader();

    if (!quiet) {
      showToast(t("syncedToast", { anns: record.annotations.length, codes: allCodes().length }));
    } else if (changedAnnotationCount > 0) {
      showToast(
        changedAnnotationCount === 1
          ? t("oneAnnUpdated")
          : t("manyAnnsUpdated", { n: changedAnnotationCount }),
        2200
      );
    }
  } catch (err) {
    if (state.syncAbort !== abort) return;
    console.error(err);
    const message = err.message || t("syncFailed");
    // One that goes on by itself says the same thing only once
    if (!silent || (!quiet && message !== state.lastSyncError)) showToast(message, 4000);
    state.lastSyncError = message;
  } finally {
    if (state.syncAbort === abort) {
      state.syncAbort = null;
      setSyncingUI(false, "", quiet);
      renderStatusPill();
    }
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
    errBox.textContent = t("enterApiKey");
    errBox.classList.remove("hidden");
    return;
  }

  $("btn-setup-connect").disabled = true;
  $("btn-setup-connect").textContent = t("verifyingKey");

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
    errBox.textContent = err.message || t("invalidKey");
    errBox.classList.remove("hidden");
  } finally {
    $("btn-setup-connect").disabled = false;
    $("btn-setup-connect").textContent = t("connectAndSync");
  }
}

async function startDemoMode() {
  const demo = createDemoLibrary();
  state.settings = Storage.saveSettings({
    demoMode: true,
    username: t("demoName"),
    activeLibraryKey: demo.libraryKey,
    libraries: [{ key: demo.libraryKey, name: t("demoLibraryName"), type: "demo", editable: true }]
  });
  await Storage.saveLibraryCache(demo);
  await loadActiveLibraryAndShow(false);
  showToast(t("demoActivated"));
}

async function loadActiveLibraryAndShow(shouldSync) {
  cancelSync();
  const libKey = state.settings.activeLibraryKey;
  state.cache = await Storage.loadLibraryCache(libKey);
  state.outbox = await Storage.loadOutbox(libKey);
  if (!state.outbox.commentOps) state.outbox.commentOps = {};
  if (state.cache) reapplyOutboxToCache(state.cache);

  state.codebook = Storage.getCodebook(libKey, isCurrentCode);
  state.recent = Storage.getRecent(libKey, isCurrentCode);
  state.pinned = Storage.getPinned(libKey, isCurrentCode);
  state.codeMeta = Storage.getCodeMeta(libKey, prefix());
  if (state.cache?.syncNotes) mergeSyncNotesIntoState(state.cache.syncNotes);

  state.activeDocKeys.clear();
  state.selectedCodePaths.clear();
  state.excludedCodePaths.clear();
  state.selectedAnnKeys.clear();
  state.scopeCollectionKey = "";
  state.inboxDocKey = "";
  state.segmentColorFilter = "";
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
  } else if (
    !state.settings.demoMode &&
    state.online &&
    (!Array.isArray(state.cache?.libraryTags) || !Array.isArray(state.cache?.syncNotes))
  ) {
    performSync({ full: false, silent: true });
  } else if (countOutboxItems(state.outbox) > 0 && state.online) {
    flushOutbox({ silent: true });
  }
}

// ---------- Instant Coding ----------

function toggleCodeInstant(annKeys, codeTag, forceAdd = null, { fromPicker = false } = {}) {
  if (!isEditable()) {
    showToast(t("readOnlyLibrary"), 3500);
    return;
  }

  const targets = annKeys.map((k) => state.annByKey.get(k)).filter(Boolean);
  if (!targets.length) return;

  const allHave = targets.every((a) => hasTag(a, codeTag));
  const shouldRemove = forceAdd === null ? allHave : !forceAdd;

  let changedAny = false;
  for (const ann of targets) {
    const currentTags = (ann.data.tags || []).map((x) => (typeof x === "string" ? { tag: x } : { ...x }));
    const exists = currentTags.some((x) => x.tag === codeTag);
    if (shouldRemove && !exists) continue;
    if (!shouldRemove && exists) continue;

    ann.data.tags = shouldRemove
      ? currentTags.filter((x) => x.tag !== codeTag)
      : [...currentTags, { tag: codeTag }];

    if (!state.settings.demoMode) {
      recordTagDelta(ann.key, codeTag, !shouldRemove);
    }
    changedAny = true;
  }

  if (!changedAny) return;

  rememberCodes([codeTag]);
  if (!shouldRemove) pushRecent(codeTag);

  Storage.saveLibraryCache(state.cache);
  if (!state.settings.demoMode) {
    Storage.saveOutbox(state.outbox);
  }
  renderStatusPill();
  scheduleFlush(false);

  if (fromPicker) {
    state.pickerDirty = true;
    updatePickerVisualState(codeTag);
  } else {
    rebuildIndexes();
    renderActiveTab();
    renderSelectionBar();
  }
}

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

async function renameCodeBranch(oldPath, newRawPath, { skipMergeConfirm = false } = {}) {
  if (!isEditable()) {
    showToast(t("readOnlyLibrary"));
    return;
  }
  const plan = planRename(oldPath, newRawPath, allCodes(), prefix());
  if (!plan) {
    showToast(t("noChangesNeeded"));
    return;
  }
  if (!skipMergeConfirm && plan.merges.length > 0) {
    const list = plan.merges.map(([, to]) => codePathLabel(to, prefix())).join(", ");
    if (!confirm(t("mergeConfirm", { list }))) return;
  }

  const renameMap = new Map(plan.renames);
  let touched = 0;

  for (const ann of state.cache.annotations) {
    const tags = ann.data.tags || [];
    let changed = false;
    const seen = new Set();
    const nextTags = [];

    for (const tagObj of tags) {
      const name = typeof tagObj === "string" ? tagObj : tagObj.tag;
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
        nextTags.push(typeof tagObj === "string" ? { tag: mapped } : { ...tagObj, tag: mapped });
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
  state.pinned = [...new Set(state.pinned.map((c) => renameMap.get(c) || c))].slice(0, MAX_PINNED);
  Storage.savePinned(state.cache.libraryKey, state.pinned, isCurrentCode);

  // Migrate code metadata (colors & memos), merging memos with MEMO_SEPARATOR when merging
  for (const [oldCode, newCode] of plan.renames) {
    const oldKey = codeKey(oldCode, prefix());
    const newKey = codeKey(newCode, prefix());
    if (oldKey === newKey) continue;
    const oldRec = state.codeMeta.get(oldKey);
    if (oldRec && !oldRec.removed) {
      const dstRec = state.codeMeta.get(newKey);
      const hasDst = dstRec && !dstRec.removed;
      const mergedMemo =
        hasDst && dstRec.memo && oldRec.memo && dstRec.memo !== oldRec.memo
          ? `${dstRec.memo}${MEMO_SEPARATOR}${oldRec.memo}`
          : (hasDst && dstRec.memo) || oldRec.memo || "";
      const mergedColor = (hasDst && dstRec.color) || oldRec.color || null;
      state.codeMeta.set(newKey, {
        color: mergedColor,
        memo: mergedMemo,
        updatedAt: metaTime(hasDst ? dstRec : oldRec)
      });
      state.codeMeta.set(oldKey, { color: null, memo: "", removed: true, updatedAt: metaTime(oldRec) });
    }
  }
  saveCodeMetaState();

  await Storage.saveLibraryCache(state.cache);
  if (!state.settings.demoMode) {
    markCodebookDirty();
    await Storage.saveOutbox(state.outbox);
  }

  rebuildIndexes();
  renderActiveTab();
  renderStatusPill();

  const prettyPath = plan.targetPath.replace(/\//g, " › ");
  showToast(
    state.online || state.settings.demoMode
      ? t("renamedOnline", { path: prettyPath, n: touched })
      : t("renamedOffline", { n: touched })
  );

  if (!state.settings.demoMode && state.online) {
    flushOutbox({ silent: true });
  }
}

async function mergeCodeBranch(oldPath, targetRawPath) {
  if (!isEditable()) {
    showToast(t("readOnlyLibrary"));
    return;
  }
  const cleanTarget = String(targetRawPath || "")
    .trim()
    .replace(new RegExp(`^${prefix().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i"), "")
    .split("/")
    .map((p) => p.trim())
    .filter(Boolean)
    .join("/");
  if (!cleanTarget) return;

  const srcLower = oldPath.toLowerCase();
  const dstLower = cleanTarget.toLowerCase();
  if (dstLower === srcLower || dstLower.startsWith(srcLower + "/")) {
    showToast(t("mergeSameCode"), 3200);
    return;
  }

  const codes = allCodes();
  const targetExists = codes.some((c) => codeKey(c, prefix()) === dstLower);
  if (!targetExists) {
    showToast(t("mergeTargetNotFound", { path: cleanTarget.replace(/\//g, " › ") }), 3200);
    return;
  }

  const plan = planRename(oldPath, cleanTarget, codes, prefix());
  if (!plan) return;
  const oldSet = new Set(plan.renames.map(([o]) => o));
  const affectedCount = (state.cache?.annotations || []).filter((a) =>
    getAnnotationCodes(a, prefix()).some((c) => oldSet.has(c))
  ).length;

  const srcPretty = oldPath.replace(/\//g, " › ");
  const dstPretty = cleanTarget.replace(/\//g, " › ");
  if (!confirm(t("mergeConfirmCount", { src: srcPretty, dst: dstPretty, n: affectedCount }))) return;

  await renameCodeBranch(oldPath, cleanTarget, { skipMergeConfirm: true });
  showToast(t("mergedToast", { src: srcPretty, dst: dstPretty, n: affectedCount }));
}

async function deleteCodeBranch(node) {
  if (!isEditable()) {
    showToast(t("readOnlyLibrary"));
    return;
  }
  const toDelete = collectDescendantCodes(node);
  if (!toDelete.length) return;
  const delSet = new Set(toDelete);
  const subCount = Math.max(0, toDelete.length - (node.code ? 1 : 0));
  const affected = (state.cache?.annotations || []).filter((a) =>
    getAnnotationCodes(a, prefix()).some((c) => delSet.has(c))
  );

  const pretty = node.path.replace(/\//g, " › ");
  const subPart = subCount > 0 ? t("deleteSubcodesPart", { m: subCount }) : "";
  if (!confirm(t("deleteCodeConfirm", { path: pretty, sub: subPart, n: affected.length }))) return;

  for (const ann of affected) {
    const tags = ann.data.tags || [];
    ann.data.tags = tags.filter((tagObj) => {
      const name = typeof tagObj === "string" ? tagObj : tagObj.tag;
      if (delSet.has(name)) {
        if (!state.settings.demoMode) recordTagDelta(ann.key, name, false);
        return false;
      }
      return true;
    });
  }

  const remaining = remainingKeys(delSet);
  for (const c of toDelete) {
    state.codebook.delete(c);
    const k = codeKey(c, prefix());
    if (!remaining.has(k)) {
      state.codeMeta.set(k, { color: null, memo: "", removed: true, updatedAt: metaTime(state.codeMeta.get(k)) });
    }
    state.selectedCodePaths.delete(k);
    state.excludedCodePaths.delete(k);
  }
  if (Array.isArray(state.cache?.libraryTags)) {
    state.cache.libraryTags = state.cache.libraryTags.filter((tag) => !delSet.has(tag));
  }
  state.recent = state.recent.filter((c) => !delSet.has(c));
  state.pinned = state.pinned.filter((c) => !delSet.has(c));

  Storage.saveCodebook(state.cache.libraryKey, state.codebook, isCurrentCode);
  Storage.saveRecent(state.cache.libraryKey, state.recent, isCurrentCode);
  Storage.savePinned(state.cache.libraryKey, state.pinned, isCurrentCode);
  saveCodeMetaState();

  await Storage.saveLibraryCache(state.cache);
  if (!state.settings.demoMode) {
    markCodebookDirty();
    await Storage.saveOutbox(state.outbox);
  }

  rebuildIndexes();
  renderActiveTab();
  renderStatusPill();
  showToast(t("deletedCodeToast", { path: pretty, n: affected.length }));

  if (!state.settings.demoMode && state.online) {
    flushOutbox({ silent: true });
  }
}

async function createZoteroNoteFromSegments(segments) {
  if (!segments.length) {
    showToast(t("noSegmentsNote"));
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
    showToast(t("demoNoteCreated", { title }));
    return;
  }

  if (!isEditable()) {
    showToast(t("readOnlyLibrary"));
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
    showToast(t("offlineNoteQueued", { title }));
    return;
  }

  setSyncingUI(true, t("creatingNote"), false);
  try {
    const client = new ZoteroApiClient(state.settings.apiKey);
    await client.createNote(state.cache.libraryKey, html, cols);
    showToast(t("noteCreated", { title }));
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
    showToast(t("noteQueuedError"), 3500);
  } finally {
    setSyncingUI(false, "", false);
  }
}

// ---------- Backup Export / Import ----------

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
  showToast(t("backupExported"));
}

async function importBackupJson(file) {
  if (!file) return;
  if (!state.cache) {
    showToast(t("backupNeedsLibrary"), 5000);
    return;
  }
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (data.app !== "qda-codes-zotero-android") {
      throw new Error(t("invalidBackup"));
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
        for (const tag of delta.add || []) recordTagDelta(annKey, tag, true);
        for (const tag of delta.remove || []) recordTagDelta(annKey, tag, false);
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
    showToast(t("backupImported"));
    if (state.online && countOutboxItems(state.outbox) > 0) {
      flushOutbox({ silent: false });
    }
  } catch (err) {
    showToast(err.message || t("backupImportFailed"), 3500);
  }
}

// ---------- Rendering ----------

function renderActiveTab() {
  const tab = state.activeTab;
  if (tab === "tab-inbox") renderInbox();
  else if (tab === "tab-codes") renderCodeTree();
  else if (tab === "tab-docs") renderDocs();
  else if (tab === "tab-segments") renderSegments();
  else if (tab === "tab-matrices") renderMatrices();
  state.dirtyTabs.delete(tab);
}

function renderHeader() {
  const lib = activeLibraryObj();
  if (!lib) {
    $("header-subtitle").textContent = t("notConnected");
    return;
  }
  const total = state.cache?.annotations?.length || 0;
  $("header-subtitle").textContent = `${lib.name} · ${t("annotationsCount", { n: total })}`;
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
    pill.textContent = pending > 0 ? t("offlinePending", { n: pending }) : t("offline");
    pill.classList.remove("hidden");
  } else if (state.flushing) {
    pill.className = "status-pill saving";
    pill.textContent = t("saving");
    pill.classList.remove("hidden");
  } else if (pending > 0) {
    pill.className = "status-pill pending";
    pill.textContent = t("pendingCount", { n: pending });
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

  $("selection-count").textContent = count === 1 ? t("oneSelected") : t("manySelected", { n: count });
  const last = state.recent[0];
  const repBtn = $("btn-sel-repeat");
  if (last) {
    repBtn.classList.remove("hidden");
    repBtn.textContent = `↻ ${codeParts(last, prefix()).slice(-1)[0]}`;
    repBtn.title = t("applyCodeTitle", { code: codePathLabel(last, prefix()) });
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
  select.innerHTML = `<option value="">${escapeHtml(t("allDocs", { n: state.docsList.length }))}</option>`;
  for (const doc of state.docsList) {
    const opt = document.createElement("option");
    opt.value = doc.key;
    opt.textContent = `${formatWorkHeader(doc)} (${t("docUncodedSuffix", { n: doc.uncodedAnns })})`;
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
    container.innerHTML = `<div class="empty-state">${escapeHtml(
      state.inboxFilter === "uncoded" ? t("emptyUncoded") : t("emptyAnnotations")
    )}</div>`;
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
    moreBtn.textContent = t("loadMore", { n: rem });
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
  const isPending =
    Boolean(state.outbox?.tagOps?.[ann.key]) ||
    Object.prototype.hasOwnProperty.call(state.outbox?.commentOps || {}, ann.key);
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
    textP.innerHTML = `<em class="muted">${escapeHtml(
      t("annotationNoText", { type: ann.data?.annotationType || "annotation" })
    )}</em>`;
  }
  card.appendChild(textP);

  const commentWrap = document.createElement("div");
  const comment = (ann.data?.annotationComment || "").trim();
  if (comment) {
    const comDiv = document.createElement("div");
    comDiv.className = "ann-comment";
    comDiv.innerHTML = parsedSearch ? highlightMatches(comment, parsedSearch) : escapeHtml(comment);
    commentWrap.appendChild(comDiv);
  }
  card.appendChild(commentWrap);

  const openInlineCommentEditor = () => {
    if (!isEditable()) {
      showToast(t("readOnlyLibrary"), 3500);
      return;
    }
    if (commentWrap.querySelector(".inline-comment-editor")) return;
    commentWrap.innerHTML = "";
    const editor = document.createElement("div");
    editor.className = "inline-comment-editor";
    const ta = document.createElement("textarea");
    ta.className = "textarea-input";
    ta.rows = 3;
    ta.placeholder = t("commentPlaceholder");
    ta.value = ann.data?.annotationComment || "";
    const row = document.createElement("div");
    row.className = "inline-actions";
    const saveBtn = document.createElement("button");
    saveBtn.className = "btn btn-primary btn-xs";
    saveBtn.textContent = t("saveBtn");
    const cancelBtn = document.createElement("button");
    cancelBtn.className = "btn btn-ghost btn-xs";
    cancelBtn.textContent = t("cancelBtn");

    saveBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      saveAnnotationComment(ann.key, ta.value);
    });
    cancelBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      commentWrap.innerHTML = "";
      if (comment) {
        const comDiv = document.createElement("div");
        comDiv.className = "ann-comment";
        comDiv.innerHTML = parsedSearch ? highlightMatches(comment, parsedSearch) : escapeHtml(comment);
        commentWrap.appendChild(comDiv);
      }
    });
    ta.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        saveAnnotationComment(ann.key, ta.value);
      } else if (e.key === "Escape") {
        cancelBtn.click();
      }
    });

    row.appendChild(saveBtn);
    row.appendChild(cancelBtn);
    editor.appendChild(ta);
    editor.appendChild(row);
    commentWrap.appendChild(editor);
    ta.focus();
  };

  const footer = document.createElement("div");
  footer.className = "ann-footer";

  const chipsWrap = document.createElement("div");
  chipsWrap.className = "code-chips";
  for (const c of codes) {
    const chip = document.createElement("button");
    chip.className = "code-chip";
    const dot = makeColorDot(getCodeColor(c));
    if (dot) chip.appendChild(dot);
    chip.appendChild(document.createTextNode(codePathLabel(c, prefix())));
    chip.addEventListener("click", (e) => {
      e.stopPropagation();
      state.selectedCodePaths = new Set([codeKey(c, prefix())]);
      state.excludedCodePaths.clear();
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

  // In-vivo quick coding for short highlights (<= 60 chars)
  const inVivoRaw = inVivoCandidate(text);
  if (inVivoRaw && isEditable()) {
    const existingCodes = allCodes();
    const candidateTag = makeCode(inVivoRaw, existingCodes, prefix());
    if (candidateTag && !hasTag(ann, candidateTag)) {
      const ivBtn = document.createElement("button");
      ivBtn.className = "ann-btn invivo";
      ivBtn.textContent = t("inVivoBtn");
      ivBtn.title = `“${inVivoRaw}”`;
      ivBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleCodeInstant([ann.key], candidateTag, true);
        markCodebookDirty();
        showToast(t("inVivoApplied", { name: inVivoRaw }), 1800);
      });
      actions.appendChild(ivBtn);
    }
  }

  if (isEditable()) {
    const comBtn = document.createElement("button");
    comBtn.className = "ann-btn";
    comBtn.textContent = comment ? t("editCommentBtn") : t("addCommentBtn");
    comBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openInlineCommentEditor();
    });
    actions.appendChild(comBtn);
  }

  if (lastCode && !hasTag(ann, lastCode)) {
    const repBtn = document.createElement("button");
    repBtn.className = "ann-btn repeat";
    repBtn.textContent = "↻";
    repBtn.title = t("applyCodeTitle", { code: codePathLabel(lastCode, prefix()) });
    repBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleCodeInstant([ann.key], lastCode, true);
      showToast(t("appliedToast", { code: codePathLabel(lastCode, prefix()) }), 1500);
    });
    actions.appendChild(repBtn);
  }

  const codeBtn = document.createElement("button");
  codeBtn.className = "ann-btn";
  codeBtn.textContent = codes.length ? t("codesBtn") : t("addCodeBtn");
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
    forgetBtn.textContent = t("forgetUnused", { n: unused.length });
  } else {
    forgetBtn.classList.add("hidden");
  }

  const activeBar = $("active-codes-bar");
  const selCount = state.selectedCodePaths.size;
  const excCount = state.excludedCodePaths.size;
  if (selCount > 0 || excCount > 0) {
    activeBar.classList.remove("hidden");
    const parts = [];
    if (selCount > 0) {
      parts.push(selCount === 1 ? t("oneCodeSelected") : t("manyCodesSelected", { n: selCount }));
    }
    if (excCount > 0) {
      parts.push(`NOT ${excCount}`);
    }
    $("active-codes-summary").textContent = parts.join(" · ");
  } else {
    activeBar.classList.add("hidden");
  }

  const pinnedKeys = new Map(state.pinned.map((c, i) => [codeKey(c, prefix()), i + 1]));
  const filterNorm = normalizeText(state.codeTreeFilter.trim());
  const container = $("code-tree-container");
  container.innerHTML = "";

  if (root.children.size === 0) {
    container.innerHTML = `<div class="empty-state">${t("emptyCodes", { prefix: escapeHtml(prefix()) })}</div>`;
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
    const isExcluded = state.excludedCodePaths.has(pathKey);
    const meta = getCodeMeta(node.code || node.path);
    const pinSlot = pinnedKeys.get(pathKey);

    const row = document.createElement("div");
    row.className =
      "tree-row" +
      (isSelected ? " selected" : "") +
      (isExcluded ? " excluded" : "") +
      (node.totalCount === 0 ? " dimmed" : "");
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

    if (meta.color) {
      row.appendChild(makeColorDot(meta.color));
    }
    if (pinSlot) {
      const star = document.createElement("span");
      star.className = "tree-pin-star";
      star.textContent = "★";
      star.title = `#${pinSlot}`;
      row.appendChild(star);
    }

    const nameSpan = document.createElement("span");
    nameSpan.className = "tree-name tree-label";
    nameSpan.textContent = (isExcluded ? "− " : "") + node.name;
    row.appendChild(nameSpan);

    if (meta.memo) {
      const memoBtn = document.createElement("button");
      memoBtn.className = "tree-memo-badge";
      memoBtn.textContent = "✎";
      memoBtn.title = meta.memo.slice(0, 140);
      memoBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openCodeMetaModal(node);
      });
      row.appendChild(memoBtn);
    }

    const countSpan = document.createElement("span");
    countSpan.className = "tree-count";
    countSpan.textContent = String(node.totalCount);
    row.appendChild(countSpan);

    const menuBtn = document.createElement("button");
    menuBtn.className = "tree-menu-btn";
    menuBtn.textContent = "⋮";
    menuBtn.title = node.path.replace(/\//g, " › ");
    menuBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openCodeActionsSheet(node);
    });
    row.appendChild(menuBtn);

    row.addEventListener("click", () => {
      if (state.excludedCodePaths.has(pathKey)) {
        state.excludedCodePaths.delete(pathKey);
        state.selectedCodePaths.add(pathKey);
      } else if (state.selectedCodePaths.has(pathKey)) {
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
    container.innerHTML = `<div class="empty-state">${escapeHtml(t("emptyCodesFilter"))}</div>`;
  } else {
    container.appendChild(frag);
  }
}

function closeCodeActionsSheet() {
  $("code-actions-backdrop").classList.add("hidden");
}

function openCodeActionsSheet(node) {
  const pathKey = node.path.toLowerCase();
  const pretty = node.path.replace(/\//g, " › ");
  const codeTag = node.code || makeCode(node.path, allCodes(), prefix());
  const isPinned = state.pinned.some((c) => codeKey(c, prefix()) === pathKey);
  const isExcluded = state.excludedCodePaths.has(pathKey);
  const editable = isEditable();

  $("code-actions-title").textContent = pretty;
  const list = $("code-actions-list");
  list.innerHTML = "";

  const addAction = (label, onClick, { danger = false } = {}) => {
    const btn = document.createElement("button");
    btn.className = "action-sheet-item" + (danger ? " danger" : "");
    btn.textContent = label;
    btn.addEventListener("click", () => {
      closeCodeActionsSheet();
      onClick();
    });
    list.appendChild(btn);
  };

  if (codeTag) {
    addAction(isPinned ? t("actionUnpin") : t("actionPin"), () => togglePinCode(codeTag));
  }

  addAction(isExcluded ? t("actionStopExclude") : t("actionExclude"), () => {
    if (isExcluded) {
      state.excludedCodePaths.delete(pathKey);
    } else {
      state.selectedCodePaths.delete(pathKey);
      state.excludedCodePaths.add(pathKey);
    }
    state.segmentsLimit = PAGE_SIZE;
    state.dirtyTabs.add("tab-segments");
    renderCodeTree();
  });

  if (editable) {
    addAction(t("actionMemoColor"), () => openCodeMetaModal(node));

    addAction(t("actionNewSubcode"), () => {
      openPromptModal({
        title: t("newSubcodeTitle", { path: pretty }),
        desc: t("newCodeDesc"),
        initialValue: `${node.path}/`,
        onConfirm: (val) => {
          const created = makeCode(val, allCodes(), prefix());
          if (!created) return;
          rememberCodes([created]);
          state.expandedPaths.add(pathKey);
          markCodebookDirty();
          renderCodeTree();
          showToast(t("codeCreated", { code: codePathLabel(created, prefix()) }));
        }
      });
    });

    addAction(t("actionRenameMove"), () => {
      openPromptModal({
        title: t("renameMoveTitle"),
        desc: t("renameMoveDesc", { path: pretty }),
        initialValue: node.path,
        onConfirm: (val) => renameCodeBranch(node.path, val)
      });
    });

    addAction(t("actionMergeInto"), () => {
      openPromptModal({
        title: t("mergeTitle"),
        desc: t("mergeDesc", { path: pretty }),
        initialValue: "",
        onConfirm: (val) => mergeCodeBranch(node.path, val)
      });
    });

    addAction(t("actionDeleteCode"), () => deleteCodeBranch(node), { danger: true });
  }

  $("code-actions-backdrop").classList.remove("hidden");
}

let activeMetaNode = null;
let selectedMetaColor = null;

function closeCodeMetaModal() {
  $("code-meta-backdrop").classList.add("hidden");
  activeMetaNode = null;
}

function openCodeMetaModal(node) {
  activeMetaNode = node;
  const pathKey = node.path.toLowerCase();
  const pretty = node.path.replace(/\//g, " › ");
  const meta = getCodeMeta(node.code || node.path);
  selectedMetaColor = meta.color || null;

  $("code-meta-title").textContent = t("codeMetaTitle", { path: pretty });
  $("meta-memo-input").value = meta.memo || "";

  const hasSubcodes = node.children && node.children.size > 0;
  $("meta-apply-subcodes-wrap").classList.toggle("hidden", !hasSubcodes);
  $("meta-apply-subcodes").checked = false;

  const swatches = $("meta-color-swatches");
  swatches.innerHTML = "";

  const noneBtn = document.createElement("button");
  noneBtn.type = "button";
  noneBtn.className = "color-swatch" + (!selectedMetaColor ? " selected" : "");
  noneBtn.textContent = "∅";
  noneBtn.title = "None";
  noneBtn.addEventListener("click", () => {
    selectedMetaColor = null;
    swatches.querySelectorAll(".color-swatch").forEach((b) => b.classList.remove("selected"));
    noneBtn.classList.add("selected");
  });
  swatches.appendChild(noneBtn);

  for (const c of CODE_COLORS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "color-swatch" + (selectedMetaColor === c.value ? " selected" : "");
    btn.style.backgroundColor = c.value;
    btn.title = c.name;
    btn.addEventListener("click", () => {
      selectedMetaColor = c.value;
      swatches.querySelectorAll(".color-swatch").forEach((b) => b.classList.remove("selected"));
      btn.classList.add("selected");
    });
    swatches.appendChild(btn);
  }

  $("code-meta-backdrop").classList.remove("hidden");
  setTimeout(() => $("meta-memo-input").focus(), 40);
}

function saveCodeMetaModal() {
  if (!activeMetaNode) return;
  const node = activeMetaNode;
  const pathKey = node.path.toLowerCase();
  const prev = state.codeMeta.get(pathKey);
  const memo = $("meta-memo-input").value.trim();
  const color = normalizeColor(selectedMetaColor);

  state.codeMeta.set(pathKey, {
    color,
    memo,
    updatedAt: metaTime(prev)
  });

  const keysToKeep = [];
  if (color || memo) keysToKeep.push(pathKey);

  if ($("meta-apply-subcodes").checked && node.children && node.children.size > 0) {
    const descendants = collectDescendantCodes(node);
    for (const c of descendants) {
      const dk = codeKey(c, prefix());
      if (dk === pathKey) continue;
      const dPrev = state.codeMeta.get(dk);
      state.codeMeta.set(dk, {
        color,
        memo: dPrev && !dPrev.removed ? dPrev.memo || "" : "",
        updatedAt: metaTime(dPrev)
      });
      if (color) keysToKeep.push(dk);
    }
  }

  if (keysToKeep.length) keepParentCodes(keysToKeep);
  saveCodeMetaState();
  markCodebookDirty();
  closeCodeMetaModal();
  markAllTabsDirty();
  renderActiveTab();
  showToast(t("codeMetaSaved"), 1800);
}

function renderDocs() {
  const scopeSelect = $("scope-select");
  const prevScope = state.scopeCollectionKey;
  scopeSelect.innerHTML = `<option value="">${escapeHtml(t("scopeEntireLibrary"))}</option>`;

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
      ? t("docsActiveHint", { n: state.activeDocKeys.size })
      : t("docsDefaultHint");

  const listEl = $("docs-list");
  listEl.innerHTML = "";

  if (!visibleDocs.length) {
    listEl.innerHTML = `<div class="empty-state">${escapeHtml(t("emptyDocs"))}</div>`;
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
      [doc.author, doc.year].filter(Boolean).join(" · ") || t("noAuthorYear")
    )}</div>`;
    row.appendChild(info);

    const counts = document.createElement("div");
    counts.className = "doc-counts";
    counts.innerHTML = `<span><strong>${doc.codedAnns}</strong> ${escapeHtml(t("codedShort"))}</span><span class="muted">${doc.totalAnns} ${escapeHtml(t("totalShort"))}</span>`;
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
  state.dirtyTabs.add("tab-matrices");
  state.segmentsLimit = PAGE_SIZE;
  renderDocs();
}

function codesMatchingPath(root, pathKey) {
  const out = new Set();
  function visit(node) {
    if (node.path && node.path.toLowerCase() === pathKey) {
      if (state.includeSubcodes) {
        for (const c of collectDescendantCodes(node)) out.add(c);
      } else if (node.code) {
        out.add(node.code);
      }
      return;
    }
    for (const ch of node.children.values()) visit(ch);
  }
  visit(root);
  return out;
}

function getFilteredSegments() {
  const activeAnns = annotationsInActiveDocs();
  const parsed = parseSearchQuery(state.segmentSearchRaw);
  const root = buildCodeTree(allCodes(), prefix());

  const selectedSets = [...state.selectedCodePaths].map((pk) => codesMatchingPath(root, pk));
  const excludedCodes = new Set();
  for (const pk of state.excludedCodePaths) {
    for (const c of codesMatchingPath(root, pk)) excludedCodes.add(c);
  }

  // Filter before color filter so we know available highlight colors in this slice
  const preColor = activeAnns.filter((ann) => {
    const codes = getAnnotationCodes(ann, prefix());
    if (selectedSets.length > 0) {
      if (state.codeQueryMode === "and" && selectedSets.length >= 2) {
        if (!selectedSets.every((set) => codes.some((c) => set.has(c)))) return false;
      } else {
        if (!selectedSets.some((set) => codes.some((c) => set.has(c)))) return false;
      }
    } else {
      if (codes.length === 0) return false;
    }

    if (excludedCodes.size > 0 && codes.some((c) => excludedCodes.has(c))) {
      return false;
    }

    if (state.segmentTypeFilter) {
      const aType = (ann.data?.annotationType || "highlight").toLowerCase();
      if (aType !== state.segmentTypeFilter) return false;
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

  const availableColors = [...new Set(preColor.map((a) => (a.data?.annotationColor || "").toLowerCase()).filter(Boolean))];
  if (state.segmentColorFilter && !availableColors.includes(state.segmentColorFilter)) {
    state.segmentColorFilter = "";
  }

  const filtered = state.segmentColorFilter
    ? preColor.filter((a) => (a.data?.annotationColor || "").toLowerCase() === state.segmentColorFilter)
    : preColor;

  const segments = sortSegments(filtered, state.segmentSort, state.workByAnnKey);
  return { segments, parsed, availableColors, root };
}

function renderSegments() {
  const { segments, parsed, availableColors, root } = getFilteredSegments();
  $("segments-count").textContent =
    segments.length === 1 ? t("oneSegment") : t("manySegments", { n: segments.length });

  // Sync toolbar selects & boolean OR/AND switch
  $("seg-sort").value = state.segmentSort;
  $("seg-type-filter").value = state.segmentTypeFilter;
  const boolWrap = $("seg-bool-switch");
  boolWrap.classList.toggle("hidden", state.selectedCodePaths.size < 2);
  $("btn-seg-or").classList.toggle("active", state.codeQueryMode !== "and");
  $("btn-seg-and").classList.toggle("active", state.codeQueryMode === "and");

  // Dynamic highlight color filter dots (shown when >1 color present)
  const dotsWrap = $("seg-color-dots");
  dotsWrap.innerHTML = "";
  if (availableColors.length > 1) {
    dotsWrap.classList.remove("hidden");
    for (const col of availableColors) {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = "hl-color-dot" + (state.segmentColorFilter === col ? " active" : "");
      dot.style.backgroundColor = col;
      dot.title = col;
      dot.addEventListener("click", () => {
        state.segmentColorFilter = state.segmentColorFilter === col ? "" : col;
        state.segmentsLimit = PAGE_SIZE;
        renderSegments();
      });
      dotsWrap.appendChild(dot);
    }
  } else {
    dotsWrap.classList.add("hidden");
  }

  // Context chips (selected codes + excluded NOT codes + active docs)
  const ctxWrap = $("segments-context-chips");
  ctxWrap.innerHTML = "";
  for (const pathKey of state.selectedCodePaths) {
    const chip = document.createElement("button");
    chip.className = "chip active";
    const dot = makeColorDot(getCodeColor(pathKey));
    if (dot) chip.appendChild(dot);
    chip.appendChild(document.createTextNode(`${pathKey.replace(/\//g, " › ")} ✕`));
    chip.addEventListener("click", () => {
      state.selectedCodePaths.delete(pathKey);
      state.dirtyTabs.add("tab-codes");
      renderSegments();
    });
    ctxWrap.appendChild(chip);
  }
  for (const pathKey of state.excludedCodePaths) {
    const chip = document.createElement("button");
    chip.className = "chip excluded-chip";
    chip.textContent = `NOT ${pathKey.replace(/\//g, " › ")} ✕`;
    chip.addEventListener("click", () => {
      state.excludedCodePaths.delete(pathKey);
      state.dirtyTabs.add("tab-codes");
      renderSegments();
    });
    ctxWrap.appendChild(chip);
  }
  if (state.activeDocKeys.size > 0) {
    const chip = document.createElement("button");
    chip.className = "chip";
    chip.textContent = t("activeDocsChip", { n: state.activeDocKeys.size });
    chip.addEventListener("click", () => {
      state.activeDocKeys.clear();
      state.dirtyTabs.add("tab-docs");
      state.dirtyTabs.add("tab-codes");
      renderSegments();
    });
    ctxWrap.appendChild(chip);
  }

  // Code memo banner when exactly 1 code is selected
  const memoBar = $("seg-code-memo");
  if (state.selectedCodePaths.size === 1) {
    const singleKey = [...state.selectedCodePaths][0];
    let matchedNode = null;
    function findNode(n) {
      if (n.path && n.path.toLowerCase() === singleKey) {
        matchedNode = n;
        return;
      }
      for (const ch of n.children.values()) if (!matchedNode) findNode(ch);
    }
    findNode(root);
    const meta = getCodeMeta(singleKey);
    memoBar.innerHTML = "";
    const textEl = document.createElement("div");
    textEl.className = meta.memo ? "seg-memo-text" : "seg-memo-text seg-memo-empty";
    textEl.textContent = meta.memo || t("noMemoYet");
    memoBar.appendChild(textEl);
    if (isEditable() && matchedNode) {
      const editBtn = document.createElement("button");
      editBtn.className = "btn btn-ghost btn-xs";
      editBtn.textContent = meta.memo ? t("editBtn") : t("addMemoBtn");
      editBtn.addEventListener("click", () => openCodeMetaModal(matchedNode));
      memoBar.appendChild(editBtn);
    }
    memoBar.classList.remove("hidden");
  } else {
    memoBar.classList.add("hidden");
  }

  const listEl = $("segments-list");
  listEl.innerHTML = "";
  if (!segments.length) {
    listEl.innerHTML = `<div class="empty-state">${escapeHtml(t("emptySegments"))}</div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  let shown = 0;

  if (state.segmentSort === "newest" || state.segmentSort === "oldest") {
    for (const ann of segments) {
      if (shown >= state.segmentsLimit) break;
      frag.appendChild(createAnnotationCard(ann, parsed, true));
      shown++;
    }
  } else if (state.segmentSort === "color") {
    const byColor = new Map();
    for (const ann of segments) {
      const col = (ann.data?.annotationColor || "#ffd400").toLowerCase();
      if (!byColor.has(col)) byColor.set(col, []);
      byColor.get(col).push(ann);
    }
    for (const [col, items] of byColor) {
      if (shown >= state.segmentsLimit) break;
      const header = document.createElement("div");
      header.className = "work-group-header";
      const dot = makeColorDot(col);
      if (dot) header.appendChild(dot);
      header.appendChild(document.createTextNode(` ${col.toUpperCase()} (${items.length})`));
      frag.appendChild(header);
      for (const ann of items) {
        if (shown >= state.segmentsLimit) break;
        frag.appendChild(createAnnotationCard(ann, parsed, true));
        shown++;
      }
    }
  } else {
    const grouped = groupSegmentsByWork(segments, state.workByAnnKey);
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
  }

  if (segments.length > shown) {
    const rem = segments.length - shown;
    const moreBtn = document.createElement("button");
    moreBtn.className = "load-more-btn";
    moreBtn.textContent = t("loadMore", { n: rem });
    moreBtn.addEventListener("click", () => {
      state.segmentsLimit += PAGE_SIZE;
      renderSegments();
    });
    frag.appendChild(moreBtn);
  }

  listEl.appendChild(frag);
}

// ---------- Analytical Matrices (Tab 5) ----------

function currentScopeLabel() {
  if (!state.scopeCollectionKey) return t("scopeEntireLibrary");
  const col = (state.cache?.collections || []).find((c) => c.key === state.scopeCollectionKey);
  return col?.data?.name || state.scopeCollectionKey;
}

function getCurrentCodeDocMatrix() {
  const codes = allCodes();
  const root = buildCodeTree(codes, prefix());
  const anns = state.matrixByCollection ? annotationsInScope() : annotationsInActiveDocs();
  computeTreeCounts(root, anns, prefix());
  return buildCodeDocMatrix({
    root,
    annotations: anns,
    docsList: state.docsList,
    collections: state.cache?.collections || [],
    collectionDescendants: state.collectionDescendants,
    scopeCollectionKey: state.scopeCollectionKey,
    activeDocKeys: state.activeDocKeys,
    workByAnnKey: state.workByAnnKey,
    prefix: prefix(),
    includeSubcodes: state.includeSubcodes,
    byCollection: state.matrixByCollection,
    hideEmpty: true,
    expandedPaths: null,
    getCodeColor,
    unfiledLabel: t("matUnfiled")
  });
}

function getCurrentCoocMatrix() {
  const codes = allCodes();
  const root = buildCodeTree(codes, prefix());
  const anns = annotationsInActiveDocs();
  computeTreeCounts(root, anns, prefix());
  return buildCooccurrenceMatrix({
    root,
    annotations: anns,
    prefix: prefix(),
    includeSubcodes: state.includeSubcodes,
    selectedCodePaths: state.selectedCodePaths,
    selectedOnly: state.matrixSelectedOnly,
    getCodeColor
  });
}

function heatBg(count, maxVal) {
  if (!count || !maxVal) return "";
  const alpha = 0.12 + 0.52 * (count / maxVal);
  return `rgba(37, 99, 235, ${alpha.toFixed(2)})`;
}

function makeBubbleEl(count, maxVal) {
  const wrap = document.createElement("span");
  wrap.className = "matrix-bubble-wrap";
  const b = document.createElement("span");
  b.className = "matrix-bubble";
  const ratio = maxVal > 0 ? Math.sqrt(count / maxVal) : 0;
  const size = Math.round(16 + 18 * ratio);
  b.style.width = `${size}px`;
  b.style.height = `${size}px`;
  b.textContent = String(count);
  wrap.appendChild(b);
  return wrap;
}

function drillDownDocCell(row, col) {
  state.selectedCodePaths = new Set([row.pathKey]);
  state.excludedCodePaths.clear();
  state.codeQueryMode = "or";
  state.segmentsLimit = PAGE_SIZE;

  if (col.type === "doc") {
    state.activeDocKeys = new Set([col.key]);
    state.dirtyTabs.add("tab-codes");
    state.dirtyTabs.add("tab-docs");
    state.dirtyTabs.add("tab-segments");
  } else if (col.type === "collection") {
    state.scopeCollectionKey = col.key;
    state.activeDocKeys.clear();
    markAllTabsDirty();
  } else if (col.type === "unfiled") {
    state.activeDocKeys = new Set(col.docKeys || []);
    state.dirtyTabs.add("tab-codes");
    state.dirtyTabs.add("tab-docs");
    state.dirtyTabs.add("tab-segments");
  }
  switchTab("tab-segments");
}

function drillDownCoocCell(codeA, codeB) {
  state.excludedCodePaths.clear();
  state.segmentsLimit = PAGE_SIZE;
  if (codeA.pathKey === codeB.pathKey) {
    state.selectedCodePaths = new Set([codeA.pathKey]);
    state.codeQueryMode = "or";
  } else {
    state.selectedCodePaths = new Set([codeA.pathKey, codeB.pathKey]);
    state.codeQueryMode = "and";
  }
  state.dirtyTabs.add("tab-codes");
  state.dirtyTabs.add("tab-segments");
  switchTab("tab-segments");
}

function renderMatrices() {
  const isDocMode = state.matrixMode === "doc";
  $("btn-mat-mode-doc").classList.toggle("active", isDocMode);
  $("btn-mat-mode-cooc").classList.toggle("active", !isDocMode);

  $("mat-dim-select").classList.toggle("hidden", !isDocMode);
  $("mat-dim-select").value = state.matrixByCollection ? "collections" : "docs";
  $("mat-view-select").value = state.matrixView;
  $("chk-mat-include-subcodes").checked = state.includeSubcodes;

  const canFilterSel = !isDocMode && state.selectedCodePaths.size >= 2;
  $("mat-selected-only-wrap").classList.toggle("hidden", !canFilterSel);
  $("chk-mat-selected-only").checked = state.matrixSelectedOnly;

  const container = $("matrix-container");
  container.innerHTML = "";

  if (isDocMode) {
    const data = getCurrentCodeDocMatrix();
    $("mat-summary").textContent = t("matSummaryDoc", {
      rows: data.rows.length,
      cols: data.columns.length,
      dim: state.matrixByCollection ? t("matDimCols") : t("matDimDocs")
    });

    if (!data.rows.length || !data.columns.length) {
      container.innerHTML = `<div class="empty-state">${escapeHtml(t("matEmptyDoc"))}</div>`;
      return;
    }

    const scroll = document.createElement("div");
    scroll.className = "matrix-scroll";
    const table = document.createElement("table");
    table.className = "matrix-table";

    const thead = document.createElement("thead");
    const trH = document.createElement("tr");
    const thCode = document.createElement("th");
    thCode.textContent = t("matColCode");
    trH.appendChild(thCode);

    const thTotal = document.createElement("th");
    thTotal.textContent = t("matColTotal");
    trH.appendChild(thTotal);

    for (const col of data.columns) {
      const th = document.createElement("th");
      th.textContent = col.label;
      th.title = col.fullTitle;
      trH.appendChild(th);
    }
    thead.appendChild(trH);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const row of data.rows) {
      const tr = document.createElement("tr");

      const tdCode = document.createElement("td");
      tdCode.title = row.fullPath;
      const codeWrap = document.createElement("span");
      codeWrap.className = "matrix-code-cell";
      if (row.depth > 0) codeWrap.style.paddingLeft = `${row.depth * 12}px`;
      const dot = makeColorDot(row.color);
      if (dot) codeWrap.appendChild(dot);
      const nameEl = document.createElement("span");
      nameEl.className = "matrix-code-name";
      nameEl.textContent = row.name;
      codeWrap.appendChild(nameEl);
      tdCode.appendChild(codeWrap);
      tr.appendChild(tdCode);

      const tdTot = document.createElement("td");
      tdTot.className = "matrix-total";
      tdTot.textContent = String(row.total);
      tr.appendChild(tdTot);

      row.cells.forEach((count, colIdx) => {
        const td = document.createElement("td");
        td.className = "matrix-cell" + (count > 0 ? " clickable" : " matrix-zero");
        if (count > 0) {
          if (state.matrixView === "bubbles") {
            td.appendChild(makeBubbleEl(count, data.maxCount));
          } else {
            td.textContent = String(count);
            td.style.backgroundColor = heatBg(count, data.maxCount);
          }
          td.title = `${row.fullPath} × ${data.columns[colIdx].fullTitle}: ${count}`;
          td.addEventListener("click", () => drillDownDocCell(row, data.columns[colIdx]));
        } else {
          td.textContent = "·";
        }
        tr.appendChild(td);
      });

      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    scroll.appendChild(table);
    container.appendChild(scroll);

    const hint = document.createElement("div");
    hint.className = "matrix-hint";
    hint.textContent = t("matHintDrill");
    container.appendChild(hint);
  } else {
    const data = getCurrentCoocMatrix();
    $("mat-summary").textContent = t("matSummaryCooc", { n: data.codes.length });

    if (data.codes.length < 2) {
      container.innerHTML = `<div class="empty-state">${escapeHtml(t("matEmptyCooc"))}</div>`;
      return;
    }

    const scroll = document.createElement("div");
    scroll.className = "matrix-scroll";
    const table = document.createElement("table");
    table.className = "matrix-table";

    const thead = document.createElement("thead");
    const trH = document.createElement("tr");
    const thCorner = document.createElement("th");
    thCorner.textContent = t("matColCode");
    trH.appendChild(thCorner);
    for (const c of data.codes) {
      const th = document.createElement("th");
      th.textContent = c.shortLabel;
      th.title = c.fullPath;
      trH.appendChild(th);
    }
    thead.appendChild(trH);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    data.codes.forEach((rowCode, i) => {
      const tr = document.createElement("tr");

      const tdCode = document.createElement("td");
      tdCode.title = rowCode.fullPath;
      const codeWrap = document.createElement("span");
      codeWrap.className = "matrix-code-cell";
      const dot = makeColorDot(rowCode.color);
      if (dot) codeWrap.appendChild(dot);
      const nameEl = document.createElement("span");
      nameEl.className = "matrix-code-name";
      nameEl.textContent = rowCode.shortLabel;
      codeWrap.appendChild(nameEl);
      tdCode.appendChild(codeWrap);
      tr.appendChild(tdCode);

      data.codes.forEach((colCode, j) => {
        const count = data.matrix[i][j];
        const td = document.createElement("td");
        if (i === j) {
          td.className = "matrix-cell matrix-diag clickable";
          td.textContent = String(count);
          td.title = `${rowCode.fullPath}: ${count}`;
          td.addEventListener("click", () => drillDownCoocCell(rowCode, rowCode));
        } else if (count > 0) {
          td.className = "matrix-cell clickable";
          if (state.matrixView === "bubbles") {
            td.appendChild(makeBubbleEl(count, data.maxOffDiag));
          } else {
            td.textContent = String(count);
            td.style.backgroundColor = heatBg(count, data.maxOffDiag);
          }
          td.title = `${rowCode.fullPath} + ${colCode.fullPath}: ${count}`;
          td.addEventListener("click", () => drillDownCoocCell(rowCode, colCode));
        } else {
          td.className = "matrix-cell matrix-zero";
          td.textContent = "·";
        }
        tr.appendChild(td);
      });

      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    scroll.appendChild(table);
    container.appendChild(scroll);

    const hint = document.createElement("div");
    hint.className = "matrix-hint";
    hint.textContent = t("matHintDrill");
    container.appendChild(hint);
  }
}

// ---------- Export & Import Sheet ----------

function openExportSheet() {
  if (!state.cache) return;
  const { segments } = getFilteredSegments();
  $("exp-seg-count").textContent = `${segments.length}`;
  $("export-backdrop").classList.remove("hidden");
}

function closeExportSheet() {
  $("export-backdrop").classList.add("hidden");
}

function collectionsByKeyMap() {
  const m = new Map();
  for (const c of state.cache?.collections || []) m.set(c.key, c);
  return m;
}

function doExportSegmentsCSV() {
  const { segments } = getFilteredSegments();
  if (!segments.length) return showToast(t("nothingToExport"));
  const csv = exportSegmentsCSV(
    segments,
    state.workByAnnKey,
    collectionsByKeyMap(),
    state.cache.libraryKey,
    prefix()
  );
  const name = `qda-segments-${isoDate()}.csv`;
  downloadTextFile(name, csv, "text/csv;charset=utf-8");
  closeExportSheet();
  showToast(t("exportedToast", { name }));
}

function doExportSegmentsMarkdown() {
  const { segments } = getFilteredSegments();
  if (!segments.length) return showToast(t("nothingToExport"));
  const selLabels = [...state.selectedCodePaths].map((p) => p.replace(/\//g, " › "));
  const queryTitle = selLabels.length ? `QDA Segments — ${selLabels.join(", ")}` : "QDA Segments";
  const md = exportSegmentsMarkdown(segments, state.workByAnnKey, {
    queryTitle,
    scopeLabel: currentScopeLabel(),
    sortMode: state.segmentSort,
    libraryKey: state.cache.libraryKey,
    prefix: prefix()
  });
  const name = `qda-segments-${isoDate()}.md`;
  downloadTextFile(name, md, "text/markdown;charset=utf-8");
  closeExportSheet();
  showToast(t("exportedToast", { name }));
}

function doExportCodeDocMatrixCSV() {
  const data = getCurrentCodeDocMatrix();
  if (!data.rows.length || !data.columns.length) return showToast(t("nothingToExport"));
  const csv = exportCodeDocMatrixCSV(data);
  const dim = state.matrixByCollection ? "collections" : "docs";
  const name = `qda-matrix-${dim}-${isoDate()}.csv`;
  downloadTextFile(name, csv, "text/csv;charset=utf-8");
  closeExportSheet();
  showToast(t("exportedToast", { name }));
}

function doExportCoocMatrixCSV() {
  const data = getCurrentCoocMatrix();
  if (data.codes.length < 2) return showToast(t("nothingToExport"));
  const csv = exportCooccurrenceCSV(data);
  const name = `qda-cooccurrence-${isoDate()}.csv`;
  downloadTextFile(name, csv, "text/csv;charset=utf-8");
  closeExportSheet();
  showToast(t("exportedToast", { name }));
}

async function doCopyCurrentMatrixTSV() {
  if (state.matrixMode === "doc") {
    const data = getCurrentCodeDocMatrix();
    if (!data.rows.length || !data.columns.length) return showToast(t("nothingToExport"));
    await navigator.clipboard.writeText(exportCodeDocMatrixTSV(data));
  } else {
    const data = getCurrentCoocMatrix();
    if (data.codes.length < 2) return showToast(t("nothingToExport"));
    await navigator.clipboard.writeText(exportCooccurrenceTSV(data));
  }
  showToast(t("matCopiedTsv"));
}

function doExportCodebookMarkdown() {
  const codes = allCodes();
  if (!codes.length) return showToast(t("nothingToExport"));
  const root = buildCodeTree(codes, prefix());
  computeTreeCounts(root, annotationsInActiveDocs(), prefix());
  const md = exportCodebookMarkdown({
    libraryName: activeLibraryObj()?.name || "Zotero",
    prefix: prefix(),
    scopeLabel: currentScopeLabel(),
    root,
    allCodes: codes,
    getCodeMeta
  });
  const name = `qda-codebook-${isoDate()}.md`;
  downloadTextFile(name, md, "text/markdown;charset=utf-8");
  closeExportSheet();
  showToast(t("exportedToast", { name }));
}

function doExportCodebookJSON() {
  const codes = allCodes();
  if (!codes.length) return showToast(t("nothingToExport"));
  const json = exportCodebookJSON({
    libraryName: activeLibraryObj()?.name || "Zotero",
    prefix: prefix(),
    allCodes: codes,
    codeMetaMap: state.codeMeta,
    pinned: state.pinned
  });
  const name = `qda-codebook-${isoDate()}.json`;
  downloadTextFile(name, json, "application/json;charset=utf-8");
  closeExportSheet();
  showToast(t("exportedToast", { name }));
}

function doExportCodebookQDC() {
  const codes = allCodes();
  if (!codes.length) return showToast(t("nothingToExport"));
  const root = buildCodeTree(codes, prefix());
  const { xml, count } = exportCodebookQDC({ root, getCodeMeta });
  if (!count) return showToast(t("nothingToExport"));
  const name = `qda-codebook-${isoDate()}.qdc`;
  downloadTextFile(name, xml, "application/xml;charset=utf-8");
  closeExportSheet();
  showToast(t("exportedToast", { name }));
}

function importCodebookEntries({ entries, pinned = [] }) {
  if (!isEditable()) {
    showToast(t("readOnlyLibrary"));
    return;
  }
  if (!entries.length) {
    showToast(t("importEmptyFile"));
    return;
  }

  let conflicts = 0;
  for (const e of entries) {
    const local = getCodeMeta(e.path);
    const colorDiff = e.color && local.color && e.color !== local.color;
    const memoDiff = e.memo && local.memo && e.memo !== local.memo;
    if (colorDiff || memoDiff) conflicts++;
  }

  const overwrite = conflicts > 0 ? confirm(t("importConflictPrompt", { n: conflicts })) : true;
  const existing = allCodes();
  let added = 0;
  let updated = 0;

  for (const e of entries) {
    const codeTag = makeCode(e.path, existing, prefix());
    if (!codeTag) continue;
    if (!state.codebook.has(codeTag)) {
      state.codebook.add(codeTag);
      existing.push(codeTag);
      added++;
    }
    const pk = codeKey(codeTag, prefix());
    const prev = state.codeMeta.get(pk);
    const prevLive = prev && !prev.removed ? prev : { color: null, memo: "" };
    const nextColor = e.color ? (!prevLive.color || overwrite ? e.color : prevLive.color) : prevLive.color;
    const nextMemo = e.memo ? (!prevLive.memo || overwrite ? e.memo : prevLive.memo) : prevLive.memo;

    if (nextColor !== prevLive.color || nextMemo !== prevLive.memo) {
      state.codeMeta.set(pk, {
        color: nextColor || null,
        memo: nextMemo || "",
        updatedAt: metaTime(prev)
      });
      updated++;
    }
  }

  if (pinned.length > 0 && state.pinned.length === 0) {
    const mapped = [];
    const seen = new Set();
    for (const p of pinned) {
      const codeTag = makeCode(p, existing, prefix());
      if (!codeTag) continue;
      const k = codeKey(codeTag, prefix());
      if (seen.has(k)) continue;
      seen.add(k);
      mapped.push(codeTag);
      if (mapped.length >= MAX_PINNED) break;
    }
    if (mapped.length) {
      state.pinned = mapped;
      Storage.savePinned(state.cache.libraryKey, state.pinned, isCurrentCode);
    }
  }

  Storage.saveCodebook(state.cache.libraryKey, state.codebook, isCurrentCode);
  saveCodeMetaState();
  markCodebookDirty();
  markAllTabsDirty();
  renderActiveTab();
  closeExportSheet();
  showToast(t("importDoneToast", { added, updated }), 3200);
}

async function handleImportCodebookFile(file, kind) {
  if (!file || !state.cache) return;
  try {
    const text = await file.text();
    const parsed = kind === "json" ? parseCodebookJSON(text) : parseCodebookQDC(text);
    importCodebookEntries(parsed);
  } catch {
    showToast(kind === "json" ? t("importInvalidJson") : t("importInvalidQdc"), 3500);
  }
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
    annKeys.length === 1 ? t("pickerTitleOne") : t("pickerTitleMany", { n: annKeys.length });
  $("picker-subtitle").textContent = t("pickerSubtitle");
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
  const codeSet = new Set(codes);
  const validPinned = state.pinned.filter((c) => codeSet.has(c));
  const pinnedKeySet = new Set(validPinned.map((c) => codeKey(c, prefix())));
  const validRecents = state.recent
    .filter((c) => codeSet.has(c) && !pinnedKeySet.has(codeKey(c, prefix())))
    .slice(0, 6);
  const quickStrip = [
    ...validPinned.map((c, idx) => ({ code: c, pinned: true, slot: idx + 1 })),
    ...validRecents.map((c) => ({ code: c, pinned: false, slot: null }))
  ];

  if (quickStrip.length && !state.pickerSearch.trim()) {
    recWrap.classList.remove("hidden");
    recWrap.innerHTML = "";
    for (const item of quickStrip) {
      const st = pickerTagState(item.code);
      const btn = document.createElement("button");
      btn.className = "chip" + (st === "all" ? " active" : "");
      btn.dataset.code = item.code;
      const dot = makeColorDot(getCodeColor(item.code));
      if (dot) btn.appendChild(dot);
      const prefixMark = `${item.pinned ? `★${item.slot} ` : ""}${st === "all" ? "✓ " : st === "some" ? "– " : ""}`;
      btn.appendChild(document.createTextNode(`${prefixMark}${codePathLabel(item.code, prefix())}`));
      btn.addEventListener("click", () =>
        toggleCodeInstant(state.pickerTargetKeys, item.code, null, { fromPicker: true })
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
      createRow.textContent = t("pickerCreate", { code: codePathLabel(candidate, prefix()) });
      createRow.addEventListener("click", () => {
        toggleCodeInstant(state.pickerTargetKeys, candidate, true, { fromPicker: true });
        markCodebookDirty();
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
    rootBtn.textContent = t("pickerRoot");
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
    frag.appendChild(createPickerCodeRow(t("pickerItself", { name: node.name }), node.code, false, null));
  }

  if (node.children.size === 0 && !node.code) {
    listEl.innerHTML = `<div class="empty-state">${t("pickerEmpty")}</div>`;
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
  check.title = t("toggleCodeTitle");
  check.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleCodeInstant(state.pickerTargetKeys, codeTag, null, { fromPicker: true });
  });
  row.appendChild(check);

  const dot = makeColorDot(getCodeColor(codeTag));
  if (dot) row.appendChild(dot);

  const labelEl = document.createElement("div");
  labelEl.className = "picker-label";
  labelEl.textContent = label;
  row.appendChild(labelEl);

  if (hasChildren && onDrill) {
    const drill = document.createElement("button");
    drill.className = "picker-drill";
    drill.textContent = t("pickerSubcodes");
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
  $("set-language").value = state.settings.language || "en";

  const libSel = $("set-library");
  libSel.innerHTML = "";
  for (const lib of state.settings.libraries || []) {
    const opt = document.createElement("option");
    opt.value = lib.key;
    opt.textContent = lib.name + (lib.editable ? "" : t("readOnlySuffix"));
    libSel.appendChild(opt);
  }
  libSel.value = state.settings.activeLibraryKey;
  $("set-autosync").value = String(state.settings.autoSyncSeconds ?? 20);
  $("set-prefix").value = state.settings.prefix || "cod:";
  $("set-sync-codebook-note").checked = state.settings.syncCodebookNote !== false;
  $("set-theme").value = state.settings.theme || "auto";

  const locale = getLanguage() === "pt" ? "pt-BR" : "en-US";
  const lastSync = state.cache?.lastSyncAt
    ? new Date(state.cache.lastSyncAt).toLocaleString(locale)
    : t("never");
  const pending = countOutboxItems(state.outbox);
  const libTagCount = libraryCodeTags().length;
  $("set-sync-info").textContent = t("syncInfoLine", {
    prefix: prefix(),
    tags: libTagCount,
    last: lastSync,
    pending
  });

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
  window.addEventListener("online", () => {
    state.online = true;
    renderStatusPill();
    showToast(t("backOnline"), 2000);
    flushOutbox({ silent: false }).then(() => performSync({ full: false, silent: true }));
  });

  window.addEventListener("offline", () => {
    state.online = false;
    renderStatusPill();
    showToast(t("offlineModeActive"), 3000);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") triggerFocusAutoSync();
  });

  window.addEventListener("focus", () => {
    triggerFocusAutoSync();
  });

  // Setup
  $("setup-language").addEventListener("change", (e) => {
    state.settings = Storage.saveSettings({ language: e.target.value });
    applyLanguage(e.target.value);
  });
  $("btn-setup-connect").addEventListener("click", () => connectWithKey($("setup-api-key").value));
  $("setup-api-key").addEventListener("keydown", (e) => {
    if (e.key === "Enter") connectWithKey($("setup-api-key").value);
  });
  $("btn-setup-demo").addEventListener("click", startDemoMode);

  // Header
  $("btn-export-menu").addEventListener("click", openExportSheet);
  $("btn-sync").addEventListener("click", () => performSync({ full: false, silent: false }));
  $("btn-settings").addEventListener("click", openSettings);
  $("btn-status-pill").addEventListener("click", () => {
    if (!state.online) {
      showToast(t("offlineStatusTap"), 3200);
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
      showToast(t("appliedToast", { code: codePathLabel(last, prefix()) }), 1800);
    }
  });
  $("btn-sel-copy").addEventListener("click", async () => {
    const segs = [...state.selectedAnnKeys].map((k) => state.annByKey.get(k)).filter(Boolean);
    const txt = formatSegmentsAsText(segs, state.workByAnnKey, prefix());
    await navigator.clipboard.writeText(txt);
    showToast(t("copiedSegments", { n: segs.length }));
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
      title: t("newCodeTitle"),
      desc: t("newCodeDesc"),
      initialValue: "",
      onConfirm: (val) => {
        const code = makeCode(val, allCodes(), prefix());
        if (!code) return;
        rememberCodes([code]);
        markCodebookDirty();
        renderCodeTree();
        showToast(t("codeCreated", { code: codePathLabel(code, prefix()) }));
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
    if (!confirm(t("forgetConfirm", { n: unused.length }))) return;
    const used = usedCodesSet();
    state.codebook = new Set([...state.codebook].filter((c) => used.has(c)));
    Storage.saveCodebook(state.cache.libraryKey, state.codebook, isCurrentCode);
    markCodebookDirty();
    renderCodeTree();
    showToast(t("unusedRemoved"));
  });
  $("btn-view-selected-segments").addEventListener("click", () => {
    state.dirtyTabs.add("tab-segments");
    switchTab("tab-segments");
  });
  $("btn-clear-selected-codes").addEventListener("click", () => {
    state.selectedCodePaths.clear();
    state.excludedCodePaths.clear();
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
    state.dirtyTabs.add("tab-matrices");
    renderDocs();
  });
  $("btn-docs-none").addEventListener("click", () => {
    state.activeDocKeys.clear();
    state.dirtyTabs.add("tab-codes");
    state.dirtyTabs.add("tab-segments");
    state.dirtyTabs.add("tab-matrices");
    renderDocs();
  });

  // Segments tab
  $("segment-search").addEventListener("input", (e) => {
    state.segmentSearchRaw = e.target.value;
    state.segmentsLimit = PAGE_SIZE;
    renderSegments();
  });
  $("seg-sort").addEventListener("change", (e) => {
    state.segmentSort = e.target.value;
    state.segmentsLimit = PAGE_SIZE;
    renderSegments();
  });
  $("seg-type-filter").addEventListener("change", (e) => {
    state.segmentTypeFilter = e.target.value;
    state.segmentsLimit = PAGE_SIZE;
    renderSegments();
  });
  $("btn-seg-or").addEventListener("click", () => {
    state.codeQueryMode = "or";
    state.segmentsLimit = PAGE_SIZE;
    renderSegments();
  });
  $("btn-seg-and").addEventListener("click", () => {
    state.codeQueryMode = "and";
    state.segmentsLimit = PAGE_SIZE;
    renderSegments();
  });
  $("chk-include-subcodes").addEventListener("change", (e) => {
    state.includeSubcodes = e.target.checked;
    state.segmentsLimit = PAGE_SIZE;
    state.dirtyTabs.add("tab-matrices");
    renderSegments();
  });
  $("btn-seg-copy-all").addEventListener("click", async () => {
    const { segments } = getFilteredSegments();
    if (!segments.length) return showToast(t("noSegmentsListed"));
    await navigator.clipboard.writeText(formatSegmentsAsText(segments, state.workByAnnKey, prefix()));
    showToast(t("copiedSegments", { n: segments.length }));
  });
  $("btn-seg-note-all").addEventListener("click", () => {
    const { segments } = getFilteredSegments();
    createZoteroNoteFromSegments(segments);
  });

  // Matrices tab
  $("btn-mat-mode-doc").addEventListener("click", () => {
    state.matrixMode = "doc";
    renderMatrices();
  });
  $("btn-mat-mode-cooc").addEventListener("click", () => {
    state.matrixMode = "cooc";
    renderMatrices();
  });
  $("mat-dim-select").addEventListener("change", (e) => {
    state.matrixByCollection = e.target.value === "collections";
    renderMatrices();
  });
  $("mat-view-select").addEventListener("change", (e) => {
    state.matrixView = e.target.value;
    renderMatrices();
  });
  $("chk-mat-selected-only").addEventListener("change", (e) => {
    state.matrixSelectedOnly = e.target.checked;
    renderMatrices();
  });
  $("chk-mat-include-subcodes").addEventListener("change", (e) => {
    state.includeSubcodes = e.target.checked;
    $("chk-include-subcodes").checked = e.target.checked;
    state.dirtyTabs.add("tab-segments");
    renderMatrices();
  });
  $("btn-mat-copy-tsv").addEventListener("click", doCopyCurrentMatrixTSV);
  $("btn-mat-export-csv").addEventListener("click", () => {
    if (state.matrixMode === "doc") doExportCodeDocMatrixCSV();
    else doExportCoocMatrixCSV();
  });

  // Export & Import Sheet
  $("btn-export-close").addEventListener("click", closeExportSheet);
  $("export-backdrop").addEventListener("click", (e) => {
    if (e.target === $("export-backdrop")) closeExportSheet();
  });
  $("btn-exp-seg-csv").addEventListener("click", doExportSegmentsCSV);
  $("btn-exp-seg-md").addEventListener("click", doExportSegmentsMarkdown);
  $("btn-exp-mat-doc-csv").addEventListener("click", doExportCodeDocMatrixCSV);
  $("btn-exp-mat-cooc-csv").addEventListener("click", doExportCoocMatrixCSV);
  $("btn-exp-cb-md").addEventListener("click", doExportCodebookMarkdown);
  $("btn-exp-cb-json").addEventListener("click", doExportCodebookJSON);
  $("btn-exp-cb-qdc").addEventListener("click", doExportCodebookQDC);
  $("btn-imp-cb-json").addEventListener("click", () => $("input-import-codebook-json").click());
  $("btn-imp-cb-qdc").addEventListener("click", () => $("input-import-codebook-qdc").click());
  $("input-import-codebook-json").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) handleImportCodebookFile(file, "json");
    e.target.value = "";
  });
  $("input-import-codebook-qdc").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) handleImportCodebookFile(file, "qdc");
    e.target.value = "";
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

  // Code Actions Sheet & Code Memo/Color Modal
  $("btn-code-actions-close").addEventListener("click", closeCodeActionsSheet);
  $("code-actions-backdrop").addEventListener("click", (e) => {
    if (e.target === $("code-actions-backdrop")) closeCodeActionsSheet();
  });
  $("btn-code-meta-cancel").addEventListener("click", closeCodeMetaModal);
  $("btn-code-meta-save").addEventListener("click", saveCodeMetaModal);
  $("code-meta-backdrop").addEventListener("click", (e) => {
    if (e.target === $("code-meta-backdrop")) closeCodeMetaModal();
  });
  $("meta-memo-input").addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      saveCodeMetaModal();
    } else if (e.key === "Escape") {
      closeCodeMetaModal();
    }
  });

  // Settings
  $("btn-settings-close").addEventListener("click", closeSettings);
  $("settings-backdrop").addEventListener("click", (e) => {
    if (e.target === $("settings-backdrop")) closeSettings();
  });
  $("set-language").addEventListener("change", (e) => {
    state.settings = Storage.saveSettings({ language: e.target.value });
    applyLanguage(e.target.value);
    openSettings();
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
        ? t("autoSyncSet", { n: e.target.value })
        : t("autoSyncOff")
    );
  });
  $("set-prefix").addEventListener("change", (e) => {
    const next = (e.target.value || "").trim() || "cod:";
    state.settings = Storage.saveSettings({ prefix: next });
    if (state.cache?.libraryKey) {
      state.codebook = Storage.getCodebook(state.cache.libraryKey, isCurrentCode);
      state.recent = Storage.getRecent(state.cache.libraryKey, isCurrentCode);
      state.pinned = Storage.getPinned(state.cache.libraryKey, isCurrentCode);
      state.codeMeta = Storage.getCodeMeta(state.cache.libraryKey, next);
      if (state.cache?.syncNotes) mergeSyncNotesIntoState(state.cache.syncNotes);
    }
    rebuildIndexes();
    renderActiveTab();
    showToast(t("prefixChanged", { prefix: next }));
  });
  $("set-sync-codebook-note").addEventListener("change", (e) => {
    state.settings = Storage.saveSettings({ syncCodebookNote: e.target.checked });
    if (e.target.checked && state.cache?.syncNotes) {
      mergeSyncNotesIntoState(state.cache.syncNotes);
      rebuildIndexes();
      renderActiveTab();
    }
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
    if (!confirm(t("disconnectConfirm"))) return;
    // The key goes first: closing the question gives the focus back, which would begin another sync
    const libraryKey = state.settings.activeLibraryKey;
    const cachedKey = state.cache?.libraryKey;
    Storage.clearCredentials();
    state.settings = Storage.getSettings();
    cancelSync();
    state.cache = null;
    await Storage.pages.clear(libraryKey);
    if (cachedKey) await Storage.deleteLibraryCache(cachedKey);
    state.outbox = emptyOutbox("");
    setupAutoSync();
    closeSettings();
    $("main-app").classList.add("hidden");
    $("bottom-nav").classList.add("hidden");
    $("setup-view").classList.remove("hidden");
    $("header-subtitle").textContent = t("notConnected");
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
  applyLanguage(state.settings.language || "en");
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
