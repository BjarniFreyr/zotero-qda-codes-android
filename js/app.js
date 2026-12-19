// QDA Codes Android — Main Application Controller

import { Storage } from "./storage.js";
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

const state = {
  settings: Storage.getSettings(),
  cache: null, // { libraryKey, lastVersion, lastSyncAt, collections, annotations, attachments, works }
  codebook: new Set(),
  recent: [],

  // Derived indexes
  workByAnnKey: new Map(), // annKey -> { key, title, author, year, collections: Set }
  docsList: [], // [{ key, title, author, year, collections, totalAnns, codedAnns, uncodedAnns }]
  collectionDescendants: new Map(), // colKey -> Set(colKey + subcollections)

  // UI state
  activeTab: "tab-inbox",
  inboxFilter: "uncoded", // "uncoded" | "recent" | "coded"
  inboxDocKey: "",
  scopeCollectionKey: "", // "" = entire library
  activeDocKeys: new Set(),
  selectedCodePaths: new Set(), // lowercase path keys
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
  pickerPath: [], // breadcrumb parts
  pickerSearch: "",

  // Sync lock
  syncing: false
};

let toastTimer = null;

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

function allCodes() {
  const set = new Set(state.codebook);
  for (const ann of state.cache?.annotations || []) {
    for (const c of getAnnotationCodes(ann, prefix())) {
      set.add(c);
    }
  }
  return [...set];
}

function usedCodesSet() {
  const used = new Set();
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

// ---------- Derived Indexes ----------

function rebuildIndexes() {
  state.workByAnnKey = new Map();
  state.docsList = [];
  state.collectionDescendants = new Map();

  if (!state.cache) return;

  // Collection tree descendants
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

  // Sync codebook with all used codes
  rememberCodes([...usedCodesSet()]);
}

function annotationsInScope() {
  const anns = state.cache?.annotations || [];
  if (!state.scopeCollectionKey) return anns;
  const allowedCols = state.collectionDescendants.get(state.scopeCollectionKey) || new Set([state.scopeCollectionKey]);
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

// ---------- Sync & Auth ----------

function setSyncing(flag, message = "Sincronizando...") {
  state.syncing = flag;
  $("btn-sync").classList.toggle("spinning", flag);
  $("sync-banner").classList.toggle("hidden", !flag);
  $("sync-banner-text").textContent = message;
}

async function performSync(full = false) {
  if (state.syncing) return;
  if (state.settings.demoMode) {
    showToast("Modo demonstração: alterações ficam salvas localmente.");
    return;
  }
  if (!state.settings.apiKey || !state.settings.activeLibraryKey) return;

  setSyncing(true, full ? "Ressincronizando biblioteca..." : "Sincronizando com Zotero...");
  try {
    const client = new ZoteroApiClient(state.settings.apiKey);
    const updated = await client.syncLibrary(
      state.settings.activeLibraryKey,
      full ? null : state.cache,
      (msg) => { $("sync-banner-text").textContent = msg; }
    );
    state.cache = updated;
    await Storage.saveLibraryCache(updated);
    rebuildIndexes();
    renderAll();
    showToast(`Sincronizado (${updated.annotations.length} anotações)`);
  } catch (err) {
    console.error(err);
    showToast(err.message || "Falha ao sincronizar com o Zotero.", 4000);
  } finally {
    setSyncing(false);
  }
}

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
  state.codebook = Storage.getCodebook(libKey, isCurrentCode);
  state.recent = Storage.getRecent(libKey, isCurrentCode);
  state.activeDocKeys.clear();
  state.selectedCodePaths.clear();
  state.selectedAnnKeys.clear();
  state.scopeCollectionKey = "";
  state.inboxDocKey = "";

  $("setup-view").classList.add("hidden");
  $("main-app").classList.remove("hidden");
  $("bottom-nav").classList.remove("hidden");

  rebuildIndexes();
  renderAll();

  if (shouldSync && !state.settings.demoMode) {
    await performSync(false);
  }
}

// ---------- Write Operations (Apply/Remove/Rename Codes, Create Note) ----------

async function toggleCodeOnAnnotations(annKeys, codeTag, forceAdd = null) {
  if (!isEditable()) {
    showToast("Esta biblioteca é somente leitura com a API Key atual.", 3500);
    return;
  }
  const keySet = new Set(annKeys);
  const targets = (state.cache?.annotations || []).filter((a) => keySet.has(a.key));
  if (!targets.length) return;

  const allHave = targets.every((a) => hasTag(a, codeTag));
  const shouldRemove = forceAdd === null ? allHave : !forceAdd;

  const updates = [];
  for (const ann of targets) {
    const currentTags = (ann.data.tags || []).map((t) => (typeof t === "string" ? { tag: t } : { ...t }));
    const exists = currentTags.some((t) => t.tag === codeTag);
    if (shouldRemove && !exists) continue;
    if (!shouldRemove && exists) continue;

    const nextTags = shouldRemove
      ? currentTags.filter((t) => t.tag !== codeTag)
      : [...currentTags, { tag: codeTag }];
    updates.push({ ann, key: ann.key, version: ann.version, tags: nextTags });
  }

  if (!updates.length) return;

  // Optimistic local update
  const prevSnapshots = updates.map((u) => ({ ann: u.ann, tags: u.ann.data.tags }));
  for (const u of updates) {
    u.ann.data.tags = u.tags;
  }
  rememberCodes([codeTag]);
  if (!shouldRemove) pushRecent(codeTag);
  rebuildIndexes();
  renderAll();
  if (state.pickerOpen) renderPicker();

  if (state.settings.demoMode) {
    await Storage.saveLibraryCache(state.cache);
    return;
  }

  try {
    const client = new ZoteroApiClient(state.settings.apiKey);
    const { updatedItems, failed } = await client.updateAnnotationTags(
      state.cache.libraryKey,
      updates
    );
    for (const [key, item] of updatedItems) {
      const idx = state.cache.annotations.findIndex((a) => a.key === key);
      if (idx !== -1) state.cache.annotations[idx] = item;
    }
    if (failed.length) {
      showToast(`${failed.length} anotação(ões) tiveram conflito de versão. Sincronize e tente de novo.`, 4000);
      await performSync(false);
      return;
    }
    await Storage.saveLibraryCache(state.cache);
    rebuildIndexes();
    renderAll();
    if (state.pickerOpen) renderPicker();
  } catch (err) {
    // Rollback on failure
    for (const snap of prevSnapshots) snap.ann.data.tags = snap.tags;
    rebuildIndexes();
    renderAll();
    if (state.pickerOpen) renderPicker();
    showToast(err.message || "Erro ao salvar no Zotero.", 4000);
  }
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
    if (!confirm(`O código de destino já existe (${list}). Deseja fundir os códigos?`)) {
      return;
    }
  }

  const renameMap = new Map(plan.renames);
  const updates = [];

  for (const ann of state.cache.annotations) {
    const tags = ann.data.tags || [];
    let changed = false;
    const seen = new Set();
    const nextTags = [];
    for (const t of tags) {
      const name = typeof t === "string" ? t : t.tag;
      const mapped = renameMap.get(name) || name;
      if (mapped !== name) changed = true;
      if (!seen.has(mapped)) {
        seen.add(mapped);
        nextTags.push(typeof t === "string" ? { tag: mapped } : { ...t, tag: mapped });
      }
    }
    if (changed) {
      updates.push({ ann, key: ann.key, version: ann.version, tags: nextTags });
    }
  }

  setSyncing(true, `Renomeando em ${updates.length} anotação(ões)...`);
  try {
    if (!state.settings.demoMode && updates.length > 0) {
      const client = new ZoteroApiClient(state.settings.apiKey);
      const { updatedItems, failed } = await client.updateAnnotationTags(state.cache.libraryKey, updates);
      for (const [key, item] of updatedItems) {
        const idx = state.cache.annotations.findIndex((a) => a.key === key);
        if (idx !== -1) state.cache.annotations[idx] = item;
      }
      if (failed.length) {
        showToast("Houve conflito em alguns itens. Sincronizando...", 3500);
        await performSync(false);
        return;
      }
    } else {
      for (const u of updates) u.ann.data.tags = u.tags;
    }

    // Update codebook & recent
    state.codebook = new Set([...state.codebook].map((c) => renameMap.get(c) || c));
    Storage.saveCodebook(state.cache.libraryKey, state.codebook, isCurrentCode);
    state.recent = [...new Set(state.recent.map((c) => renameMap.get(c) || c))];
    Storage.saveRecent(state.cache.libraryKey, state.recent, isCurrentCode);

    await Storage.saveLibraryCache(state.cache);
    rebuildIndexes();
    renderAll();
    showToast(`Código renomeado para ${plan.targetPath.replace(/\//g, " › ")}`);
  } catch (err) {
    showToast(err.message || "Erro ao renomear código.", 4000);
  } finally {
    setSyncing(false);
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

  setSyncing(true, "Criando nota no Zotero...");
  try {
    const client = new ZoteroApiClient(state.settings.apiKey);
    const cols = state.scopeCollectionKey ? [state.scopeCollectionKey] : [];
    await client.createNote(state.cache.libraryKey, html, cols);
    showToast(`Nota "${title}" criada no Zotero!`);
  } catch (err) {
    showToast(err.message || "Erro ao criar nota no Zotero.", 4000);
  } finally {
    setSyncing(false);
  }
}

// ---------- Rendering ----------

function renderAll() {
  renderHeader();
  renderSelectionBar();
  renderInbox();
  renderCodeTree();
  renderDocs();
  renderSegments();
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

  // Document filter dropdown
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

  // Repeat quickbar
  const lastCode = state.recent[0];
  const quickbar = $("repeat-quickbar");
  if (lastCode) {
    quickbar.classList.remove("hidden");
    $("repeat-code-name").textContent = codePathLabel(lastCode, prefix());
  } else {
    quickbar.classList.add("hidden");
  }

  // Filter & sort annotations (newest first)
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

  for (const ann of list) {
    container.appendChild(createAnnotationCard(ann, null, true));
  }
}

function createAnnotationCard(ann, parsedSearch = null, showWorkHeader = false) {
  const card = document.createElement("article");
  card.className = "ann-card" + (state.selectedAnnKeys.has(ann.key) ? " selected" : "");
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
      switchTab("tab-segments");
      renderAll();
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
      toggleCodeOnAnnotations([ann.key], lastCode, true);
      showToast(`Aplicado: ${codePathLabel(lastCode, prefix())}`);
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
      renderCodeTree();
      renderSegments();
    });

    container.appendChild(row);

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
  }
}

function renderDocs() {
  // Scope selector (Collections)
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

  // Filter docs in scope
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
    listEl.appendChild(row);
  }
}

function toggleDocActive(docKey) {
  if (state.activeDocKeys.has(docKey)) state.activeDocKeys.delete(docKey);
  else state.activeDocKeys.add(docKey);
  renderDocs();
  renderCodeTree();
  renderSegments();
}

function getFilteredSegments() {
  const activeAnns = annotationsInActiveDocs();
  const parsed = parseSearchQuery(state.segmentSearchRaw);

  // Build allowed full code set if specific codes are selected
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
      // With no code picked, show every coded segment (matching desktop panel.js)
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

  // Context chips showing active code/doc filters
  const ctxWrap = $("segments-context-chips");
  ctxWrap.innerHTML = "";
  for (const pathKey of state.selectedCodePaths) {
    const chip = document.createElement("button");
    chip.className = "chip active";
    chip.textContent = `${pathKey.replace(/\//g, " › ")} ✕`;
    chip.addEventListener("click", () => {
      state.selectedCodePaths.delete(pathKey);
      renderCodeTree();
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
      renderDocs();
      renderCodeTree();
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
  for (const { work, items } of grouped) {
    const header = document.createElement("div");
    header.className = "work-group-header";
    header.textContent = formatWorkHeader(work);
    listEl.appendChild(header);
    for (const ann of items) {
      listEl.appendChild(createAnnotationCard(ann, parsed, false));
    }
  }
}

// ---------- Hierarchical Code Picker Bottom Sheet ----------

function openCodePicker(annKeys) {
  if (!annKeys.length) return;
  state.pickerOpen = true;
  state.pickerTargetKeys = [...annKeys];
  state.pickerPath = [];
  state.pickerSearch = "";
  $("picker-search").value = "";
  $("picker-title").textContent =
    annKeys.length === 1 ? "Codificar anotação" : `Codificar ${annKeys.length} anotações`;
  $("picker-subtitle").textContent = "Toque para aplicar/remover — o seletor permanece aberto";
  $("picker-backdrop").classList.remove("hidden");
  renderPicker();
}

function closeCodePicker() {
  state.pickerOpen = false;
  $("picker-backdrop").classList.add("hidden");
}

function pickerTagState(codeTag) {
  const keySet = new Set(state.pickerTargetKeys);
  const targets = (state.cache?.annotations || []).filter((a) => keySet.has(a.key));
  const withTag = targets.filter((a) => hasTag(a, codeTag)).length;
  if (withTag === 0) return "none";
  if (withTag === targets.length) return "all";
  return "some";
}

function renderPicker() {
  const codes = allCodes();
  const root = buildCodeTree(codes, prefix());

  // Recent quick chips
  const recWrap = $("picker-recent");
  const validRecents = state.recent.filter((c) => codes.includes(c)).slice(0, 6);
  if (validRecents.length && !state.pickerSearch.trim()) {
    recWrap.classList.remove("hidden");
    recWrap.innerHTML = "";
    for (const code of validRecents) {
      const st = pickerTagState(code);
      const btn = document.createElement("button");
      btn.className = "chip" + (st === "all" ? " active" : "");
      btn.textContent = `${st === "all" ? "✓ " : st === "some" ? "– " : ""}${codePathLabel(code, prefix())}`;
      btn.addEventListener("click", () => toggleCodeOnAnnotations(state.pickerTargetKeys, code));
      recWrap.appendChild(btn);
    }
  } else {
    recWrap.classList.add("hidden");
  }

  const listEl = $("picker-list");
  listEl.innerHTML = "";
  const query = state.pickerSearch.trim();

  // Search mode (across all levels, accent-insensitive)
  if (query) {
    $("picker-breadcrumb").classList.add("hidden");
    const normQ = normalizeText(query);
    const matches = codes
      .filter((c) => normalizeText(codeLabel(c, prefix())).includes(normQ))
      .sort((a, b) => codePathLabel(a, prefix()).localeCompare(codePathLabel(b, prefix()), undefined, { sensitivity: "base" }));

    for (const code of matches) {
      listEl.appendChild(createPickerCodeRow(codePathLabel(code, prefix()), code, false, null));
    }

    const candidate = makeCode(query, codes, prefix());
    const exactExists = candidate && codes.some((c) => codeKey(c, prefix()) === codeKey(candidate, prefix()));
    if (candidate && !exactExists) {
      const createRow = document.createElement("div");
      createRow.className = "picker-row picker-create";
      createRow.textContent = `+ Criar código "${codePathLabel(candidate, prefix())}" e aplicar`;
      createRow.addEventListener("click", async () => {
        await toggleCodeOnAnnotations(state.pickerTargetKeys, candidate, true);
        state.pickerSearch = "";
        $("picker-search").value = "";
        renderPicker();
      });
      listEl.appendChild(createRow);
    }
    return;
  }

  // Breadcrumb navigation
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

  // Walk to current node
  let node = root;
  for (const part of state.pickerPath) {
    node = node.children.get(part.toLowerCase());
    if (!node) {
      state.pickerPath = [];
      node = root;
      break;
    }
  }

  // If current branch is also a code itself, show "(o próprio)" at top
  if (node !== root && node.code) {
    listEl.appendChild(createPickerCodeRow(`${node.name} (o próprio)`, node.code, false, null));
  }

  if (node.children.size === 0 && !node.code) {
    listEl.innerHTML = `<div class="empty-state">Digite acima para criar seu primeiro código (ex.: <code>tema/subtema</code>).</div>`;
    return;
  }

  for (const child of node.children.values()) {
    const hasKids = child.children.size > 0;
    const codeForRow = child.code || makeCode(child.path, codes, prefix());
    listEl.appendChild(
      createPickerCodeRow(child.name, codeForRow, hasKids, () => {
        state.pickerPath = [...state.pickerPath, child.name];
        renderPicker();
      })
    );
  }
}

function createPickerCodeRow(label, codeTag, hasChildren, onDrill) {
  const row = document.createElement("div");
  row.className = "picker-row";
  const st = pickerTagState(codeTag);

  const check = document.createElement("button");
  check.className = "picker-check" + (st === "all" ? " all" : st === "some" ? " some" : "");
  check.textContent = st === "all" ? "✓" : st === "some" ? "–" : "";
  check.title = "Aplicar / remover este código";
  check.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleCodeOnAnnotations(state.pickerTargetKeys, codeTag);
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
    row.addEventListener("click", () => toggleCodeOnAnnotations(state.pickerTargetKeys, codeTag));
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
  $("set-prefix").value = state.settings.prefix || "cod:";
  $("set-theme").value = state.settings.theme || "auto";

  const lastSync = state.cache?.lastSyncAt
    ? new Date(state.cache.lastSyncAt).toLocaleString("pt-BR")
    : "nunca";
  $("set-sync-info").textContent = `Última sincronização: ${lastSync} · Versão local: ${state.cache?.lastVersion || 0}`;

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
}

// ---------- Event Wiring ----------

function wireEvents() {
  // Setup
  $("btn-setup-connect").addEventListener("click", () => connectWithKey($("setup-api-key").value));
  $("setup-api-key").addEventListener("keydown", (e) => {
    if (e.key === "Enter") connectWithKey($("setup-api-key").value);
  });
  $("btn-setup-demo").addEventListener("click", startDemoMode);

  // Header
  $("btn-sync").addEventListener("click", () => performSync(false));
  $("btn-settings").addEventListener("click", openSettings);

  // Bottom nav
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Selection bar
  $("btn-sel-clear").addEventListener("click", () => {
    state.selectedAnnKeys.clear();
    renderAll();
  });
  $("btn-sel-code").addEventListener("click", () => openCodePicker([...state.selectedAnnKeys]));
  $("btn-sel-repeat").addEventListener("click", () => {
    const last = state.recent[0];
    if (last) {
      toggleCodeOnAnnotations([...state.selectedAnnKeys], last, true);
      showToast(`Aplicado: ${codePathLabel(last, prefix())}`);
    }
  });
  $("btn-sel-copy").addEventListener("click", async () => {
    const segs = (state.cache?.annotations || []).filter((a) => state.selectedAnnKeys.has(a.key));
    const txt = formatSegmentsAsText(segs, state.workByAnnKey, prefix());
    await navigator.clipboard.writeText(txt);
    showToast(`${segs.length} segmento(s) copiado(s)!`);
  });
  $("btn-sel-note").addEventListener("click", () => {
    const segs = (state.cache?.annotations || []).filter((a) => state.selectedAnnKeys.has(a.key));
    createZoteroNoteFromSegments(segs);
  });

  // Inbox tab
  document.querySelectorAll("#inbox-filter-chips .chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll("#inbox-filter-chips .chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      state.inboxFilter = chip.dataset.filter;
      renderInbox();
    });
  });
  $("inbox-doc-filter").addEventListener("change", (e) => {
    state.inboxDocKey = e.target.value;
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
  $("btn-view-selected-segments").addEventListener("click", () => switchTab("tab-segments"));
  $("btn-clear-selected-codes").addEventListener("click", () => {
    state.selectedCodePaths.clear();
    renderCodeTree();
    renderSegments();
  });

  // Docs tab
  $("scope-select").addEventListener("change", (e) => {
    state.scopeCollectionKey = e.target.value;
    state.activeDocKeys.clear();
    renderAll();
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
    renderDocs();
    renderCodeTree();
    renderSegments();
  });
  $("btn-docs-none").addEventListener("click", () => {
    state.activeDocKeys.clear();
    renderDocs();
    renderCodeTree();
    renderSegments();
  });

  // Segments tab
  $("segment-search").addEventListener("input", (e) => {
    state.segmentSearchRaw = e.target.value;
    renderSegments();
  });
  $("chk-include-subcodes").addEventListener("change", (e) => {
    state.includeSubcodes = e.target.checked;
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
  $("set-prefix").addEventListener("change", (e) => {
    const next = (e.target.value || "").trim() || "cod:";
    state.settings = Storage.saveSettings({ prefix: next });
    if (state.cache?.libraryKey) {
      state.codebook = Storage.getCodebook(state.cache.libraryKey, isCurrentCode);
      state.recent = Storage.getRecent(state.cache.libraryKey, isCurrentCode);
    }
    rebuildIndexes();
    renderAll();
    showToast(`Prefixo alterado para "${next}"`);
  });
  $("set-theme").addEventListener("change", (e) => {
    state.settings = Storage.saveSettings({ theme: e.target.value });
    applyTheme(e.target.value);
  });
  $("btn-full-resync").addEventListener("click", () => {
    closeSettings();
    performSync(true);
  });
  $("btn-disconnect").addEventListener("click", async () => {
    if (!confirm("Desconectar esta conta Zotero deste aparelho?")) return;
    if (state.cache?.libraryKey) await Storage.deleteLibraryCache(state.cache.libraryKey);
    Storage.clearCredentials();
    state.settings = Storage.getSettings();
    state.cache = null;
    closeSettings();
    $("main-app").classList.add("hidden");
    $("bottom-nav").classList.add("hidden");
    $("setup-view").classList.remove("hidden");
    $("header-subtitle").textContent = "Não conectado";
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
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  if ((state.settings.apiKey || state.settings.demoMode) && state.settings.activeLibraryKey) {
    await loadActiveLibraryAndShow(false);
  } else {
    $("setup-view").classList.remove("hidden");
  }
}

init();
