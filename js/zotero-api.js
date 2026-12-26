// Zotero Web API v3 client (direct browser CORS calls to https://api.zotero.org)

const API_BASE = "https://api.zotero.org";

export class ZoteroApiError extends Error {
  constructor(message, status, details = null) {
    super(message);
    this.name = "ZoteroApiError";
    this.status = status;
    this.details = details;
  }
}

const PAGE = 100;
const MAX_CONCURRENT = 4; // what Zotero asks clients to stay within
const READ_TIMEOUT_MS = 45000;
const WRITE_TIMEOUT_MS = 120000;
const PATIENT_TRIES = 6;
const LONGEST_WAIT_S = 300;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Every client shares the same slots and the same pause: the limits are those of the account.
let running = 0;
const waitingForSlot = [];
let pausedUntil = 0;

async function takeSlot() {
  if (running >= MAX_CONCURRENT) await new Promise((r) => waitingForSlot.push(r));
  else running++;
}

function freeSlot() {
  const next = waitingForSlot.shift();
  if (next) next();
  else running--;
}

function whenVisible() {
  if (typeof document === "undefined" || document.visibilityState !== "hidden") return Promise.resolve();
  return new Promise((resolve) => {
    const look = () => {
      if (document.visibilityState === "hidden") return;
      document.removeEventListener("visibilitychange", look);
      resolve();
    };
    document.addEventListener("visibilitychange", look);
  });
}

export class ZoteroApiClient {
  // `patient` tries again what failed for a moment, for long downloads; `signal` gives up everything at once
  constructor(apiKey, { signal = null, patient = false } = {}) {
    this.apiKey = (apiKey || "").trim();
    this.signal = signal;
    this.patient = patient;
  }

  headers(extra = {}) {
    return {
      "Zotero-API-Version": "3",
      "Zotero-API-Key": this.apiKey,
      ...extra
    };
  }

  async request(path, options = {}) {
    const isWrite = Boolean(options.method && options.method !== "GET");
    for (let attempt = 1; ; attempt++) {
      await takeSlot();
      try {
        while (pausedUntil > Date.now()) await sleep(Math.min(1000, pausedUntil - Date.now()));
        this.signal?.throwIfAborted();
        return await this.requestOnce(path, options, isWrite ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS);
      } catch (e) {
        const passing = e instanceof ZoteroApiError && (e.status === 0 || e.status === 429 || e.status >= 500);
        const offline = typeof navigator !== "undefined" && navigator.onLine === false;
        // A write that got no answer may have been done: only reads are asked again
        if (!this.patient || isWrite || !passing || offline || this.signal?.aborted || attempt >= PATIENT_TRIES) throw e;
        if (e.retryAfter > LONGEST_WAIT_S) throw e;
        if (!e.retryAfter) pausedUntil = Math.max(pausedUntil, Date.now() + Math.min(30, 2 ** (attempt - 1)) * 1000);
      } finally {
        freeSlot();
      }
      await whenVisible(); // with the screen off, Android cuts the network: that does not count as tries
    }
  }

  async requestOnce(path, options, timeoutMs) {
    const url = path.startsWith("http") ? path : `${API_BASE}${path}`;
    const abort = new AbortController();
    const giveUp = () => abort.abort();
    this.signal?.addEventListener("abort", giveUp);
    const timer = setTimeout(giveUp, timeoutMs);
    let res, text;
    try {
      res = await fetch(url, { ...options, signal: abort.signal, headers: this.headers(options.headers || {}) });
      text = res.status === 304 ? "" : await res.text();
    } catch (e) {
      this.signal?.throwIfAborted();
      throw new ZoteroApiError(
        abort.signal.aborted ? "O Zotero demorou demais para responder." : "Não foi possível falar com o Zotero.",
        0,
        e
      );
    } finally {
      clearTimeout(timer);
      this.signal?.removeEventListener("abort", giveUp);
    }

    const retryAfter = Number(res.headers.get("Retry-After") || 0);
    const pause = Math.max(retryAfter, Number(res.headers.get("Backoff") || 0));
    if (pause > 0) pausedUntil = Math.max(pausedUntil, Date.now() + Math.min(pause, LONGEST_WAIT_S) * 1000);

    if (res.status === 304) {
      return { status: 304, data: null, headers: res.headers };
    }

    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }

    if (!res.ok) {
      let msg = `Erro na API do Zotero (${res.status})`;
      if (res.status === 403) {
        msg = "API Key inválida ou sem permissão de acesso/escrita nesta biblioteca.";
      } else if (res.status === 404) {
        msg = "Recurso não encontrado no Zotero.";
      } else if (res.status === 412) {
        msg = "Conflito de versão: o item foi alterado em outro dispositivo.";
      } else if (res.status === 429) {
        msg = "O Zotero pediu para esperar um pouco antes de continuar.";
      } else if (text) {
        msg = `${msg}: ${text.slice(0, 160)}`;
      }
      const error = new ZoteroApiError(msg, res.status, json || text);
      error.retryAfter = retryAfter;
      throw error;
    }

    return { status: res.status, data: json, headers: res.headers };
  }

  // Lightweight check using If-Modified-Since-Version (returns false on 304 Not Modified)
  async hasLibraryChanged(libraryKey, sinceVersion) {
    if (!sinceVersion || sinceVersion <= 0) return true;
    const { status, headers } = await this.request(`/${libraryKey}/items?limit=1`, {
      headers: { "If-Modified-Since-Version": String(sinceVersion) }
    });
    if (status === 304) return false;
    const serverVer = Number(headers.get("Last-Modified-Version") || 0);
    return serverVer > sinceVersion;
  }

  async validateKey() {
    const { data } = await this.request("/keys/current");
    const userId = String(data.userID);
    const username = data.username || `Usuário ${userId}`;
    const access = data.access || {};
    const personalWrite = Boolean(access.user?.write);

    const libraries = [
      {
        key: `users/${userId}`,
        type: "user",
        id: userId,
        name: `Minha Biblioteca (${username})`,
        editable: personalWrite
      }
    ];

    try {
      const { data: groups } = await this.request(`/users/${userId}/groups?limit=100`);
      if (Array.isArray(groups)) {
        for (const g of groups) {
          const gid = String(g.id);
          const groupAccess = access.groups?.[gid] || access.groups?.all || {};
          libraries.push({
            key: `groups/${gid}`,
            type: "group",
            id: gid,
            name: g.data?.name || `Grupo ${gid}`,
            editable: Boolean(groupAccess.write)
          });
        }
      }
    } catch {
      // Groups might not be accessible with this key
    }

    return { userId, username, libraries, access };
  }

  // Runs `work` over the list, a few at a time; the first error stops what has not begun
  async inParallel(list, work) {
    const left = [...list];
    let failed = false;
    await Promise.all(
      Array.from({ length: MAX_CONCURRENT }, async () => {
        while (left.length && !failed) {
          try {
            await work(left.shift());
          } catch (e) {
            failed = true;
            throw e;
          }
        }
      })
    );
  }

  async fetchPage(pathWithQuery, start) {
    const sep = pathWithQuery.includes("?") ? "&" : "?";
    const { data, headers } = await this.request(`${pathWithQuery}${sep}limit=${PAGE}&start=${start}`);
    const total = headers.get("Total-Results");
    return {
      items: Array.isArray(data) ? data : [],
      total: total === null ? null : Number(total),
      version: Number(headers.get("Last-Modified-Version") || 0)
    };
  }

  async fetchAllPages(pathWithQuery) {
    const first = await this.fetchPage(pathWithQuery, 0);
    const pages = [first];
    if (first.total === null) {
      while (pages[pages.length - 1].items.length === PAGE) {
        pages.push(await this.fetchPage(pathWithQuery, pages.length * PAGE));
      }
    } else {
      const starts = [];
      for (let start = PAGE; start < first.total; start += PAGE) starts.push(start);
      await this.inParallel(starts, async (start) => {
        pages[start / PAGE] = await this.fetchPage(pathWithQuery, start);
      });
    }
    // The oldest version of all: what changed between two pages comes again next time, and is not missed
    return { items: pages.flatMap((p) => p.items), lastVersion: Math.min(...pages.map((p) => p.version)) };
  }

  // The first download of a library, which may be long. Each page is kept in `pages` as it arrives, so that one
  // interrupted goes on from there. The list of versions, asked at the end, tells what changed meanwhile.
  async downloadAnnotations(libraryKey, pages, onStatus) {
    const query = `/${libraryKey}/items?itemType=annotation`;
    const path = `${query}&sort=dateAdded&direction=asc`; // new ones go to the end, and the pages stay as they are
    const have = new Map();
    for (const [start, items] of (await pages?.load(libraryKey)) || []) {
      if (items.length === PAGE) have.set(start, items);
    }
    const count = () => [...have.values()].reduce((sum, items) => sum + items.length, 0);

    let total = null;
    const take = async (start) => {
      const page = await this.fetchPage(path, start);
      total = page.total ?? total;
      this.signal?.throwIfAborted();
      await pages?.save(libraryKey, start, page.items);
      have.set(start, page.items);
      if (total) onStatus?.("downloadingAnns", { done: Math.min(count(), total), total });
      return page;
    };

    let start = 0;
    while (have.has(start)) start += PAGE;
    if (start > 0) onStatus?.("resumingDownload", { done: start });
    const first = await take(start);
    if (total === null) {
      for (let page = first; page.items.length === PAGE; ) page = await take((start += PAGE));
    } else {
      const starts = [];
      for (let s = 0; s < total; s += PAGE) if (!have.has(s)) starts.push(s);
      await this.inParallel(starts, take);
    }

    onStatus?.("checkingDownload");
    const { data: versions, headers } = await this.request(`${query}&format=versions`);
    const arrived = new Map();
    for (const items of have.values()) for (const a of items) arrived.set(a.key, a);
    const keys = Object.keys(versions || {});
    const stale = keys.filter((k) => arrived.get(k)?.version !== versions[k]);
    for (const a of await this.fetchItemsByKeys(libraryKey, stale)) arrived.set(a.key, a);
    return {
      items: keys.map((k) => arrived.get(k)).filter(Boolean),
      lastVersion: Number(headers.get("Last-Modified-Version") || 0)
    };
  }

  async fetchLibraryTags(libraryKey, prefix = "cod:", fallbackTags = []) {
    const qParam = prefix ? `?q=${encodeURIComponent(prefix)}` : "";
    try {
      let { items: rawTags } = await this.fetchAllPages(`/${libraryKey}/tags${qParam}`);
      if (!rawTags.length && qParam) {
        const fallback = await this.fetchAllPages(`/${libraryKey}/items/tags${qParam}`);
        rawTags = fallback.items;
      }
      return rawTags
        .map((t) => (typeof t === "string" ? t : t?.tag))
        .filter(Boolean);
    } catch (e) {
      console.warn("Failed to fetch library /tags:", e);
      return fallbackTags;
    }
  }

  async fetchSyncNotes(libraryKey) {
    try {
      const { items } = await this.fetchAllPages(
        `/${libraryKey}/items?itemType=note&tag=${encodeURIComponent("_qda-codes-codebook")}`
      );
      return items
        .filter((n) => n && !n.data?.deleted)
        .sort((a, b) => (a.data?.dateAdded || "").localeCompare(b.data?.dateAdded || ""));
    } catch (e) {
      console.warn("Failed to fetch codebook sync note:", e);
      return null;
    }
  }

  // `onStatus` gets the name of a message and its values; `pages` keeps the first download as it arrives
  async syncLibrary(libraryKey, existingCache = null, onStatus = null, prefix = "cod:", pages = null) {
    const since = existingCache?.lastVersion || 0;
    const isIncremental = since > 0;

    // All the rest is asked after the annotations of a first download: what changed during it is already there
    const firstDownload = isIncremental ? null : await this.downloadAnnotations(libraryKey, pages, onStatus);

    const colQuery = isIncremental
      ? `/${libraryKey}/collections?since=${since}`
      : `/${libraryKey}/collections`;

    // Run independent API calls in parallel to cut round-trip latency
    const [colRes, annRes, deletedRes, parentsRes, libraryTags, syncNotes] = await Promise.all([
      this.fetchAllPages(colQuery),
      firstDownload || this.fetchAllPages(`/${libraryKey}/items?itemType=annotation&since=${since}`),
      isIncremental
        ? this.request(`/${libraryKey}/deleted?since=${since}`)
            .then((r) => r.data)
            .catch(() => null)
        : Promise.resolve(null),
      isIncremental
        ? this.fetchAllPages(`/${libraryKey}/items?itemType=-annotation&since=${since}`).catch(
            () => ({ items: [], lastVersion: 0 })
          )
        : Promise.resolve({ items: [], lastVersion: 0 }),
      this.fetchLibraryTags(libraryKey, prefix, existingCache?.libraryTags || []),
      this.fetchSyncNotes(libraryKey)
    ]);

    // 1. Collections
    const collectionsMap = new Map(
      (existingCache?.collections || []).map((c) => [c.key, c])
    );
    for (const c of colRes.items) collectionsMap.set(c.key, c);

    // 2. Annotations
    const annotationsMap = new Map(
      (existingCache?.annotations || []).map((a) => [a.key, a])
    );
    let changedAnnotationCount = 0;
    for (const a of annRes.items) {
      changedAnnotationCount++;
      if (a.data?.deleted) {
        annotationsMap.delete(a.key);
      } else {
        annotationsMap.set(a.key, a);
      }
    }

    // 3. Deleted items/collections when incremental
    if (deletedRes?.items) {
      for (const k of deletedRes.items) {
        if (annotationsMap.delete(k)) changedAnnotationCount++;
      }
    }
    if (deletedRes?.collections) {
      for (const k of deletedRes.collections) collectionsMap.delete(k);
    }

    // 4. Resolve parent attachments and parent bibliographic works
    const attachmentsMap = new Map(
      (existingCache?.attachments || []).map((a) => [a.key, a])
    );
    const worksMap = new Map((existingCache?.works || []).map((w) => [w.key, w]));

    if (isIncremental && parentsRes.items.length) {
      for (const item of parentsRes.items) {
        if (item.data?.itemType === "attachment") {
          if (attachmentsMap.has(item.key)) attachmentsMap.set(item.key, item);
        } else if (worksMap.has(item.key)) {
          worksMap.set(item.key, item);
        }
      }
    }

    const missingAttachmentKeys = new Set();
    for (const ann of annotationsMap.values()) {
      const parentKey = ann.data?.parentItem;
      if (parentKey && !attachmentsMap.has(parentKey)) {
        missingAttachmentKeys.add(parentKey);
      }
    }

    if (missingAttachmentKeys.size > 0) {
      onStatus?.("loadingAttachments", { n: missingAttachmentKeys.size });
      const fetchedAttachments = await this.fetchItemsByKeys(libraryKey, [...missingAttachmentKeys]);
      for (const att of fetchedAttachments) attachmentsMap.set(att.key, att);
    }

    const missingWorkKeys = new Set();
    for (const att of attachmentsMap.values()) {
      const workKey = att.data?.parentItem;
      if (workKey && !worksMap.has(workKey)) {
        missingWorkKeys.add(workKey);
      }
    }

    if (missingWorkKeys.size > 0) {
      onStatus?.("loadingWorks", { n: missingWorkKeys.size });
      const fetchedWorks = await this.fetchItemsByKeys(libraryKey, [...missingWorkKeys]);
      for (const w of fetchedWorks) worksMap.set(w.key, w);
    }

    // The oldest of the answers, as something may have changed between one and another
    const versions = [colRes.lastVersion, annRes.lastVersion, parentsRes.lastVersion].filter((v) => v > 0);
    const lastVersion = Math.max(since, versions.length ? Math.min(...versions) : 0);

    return {
      record: {
        libraryKey,
        lastVersion,
        lastSyncAt: new Date().toISOString(),
        collections: [...collectionsMap.values()],
        annotations: [...annotationsMap.values()],
        attachments: [...attachmentsMap.values()],
        works: [...worksMap.values()],
        libraryTags,
        syncNotes: syncNotes !== null ? syncNotes : existingCache?.syncNotes || []
      },
      changedAnnotationCount
    };
  }

  async fetchItemsByKeys(libraryKey, keys) {
    const batches = [];
    for (let i = 0; i < keys.length; i += 50) batches.push(keys.slice(i, i + 50));
    const out = [];
    await this.inParallel(batches, async (batch) => {
      const { data } = await this.request(
        `/${libraryKey}/items?itemKey=${encodeURIComponent(batch.join(","))}&limit=50`
      );
      if (Array.isArray(data)) out.push(...data);
    });
    return out;
  }

  // Batch update tags via POST (PATCH semantics, max 50 items per request)
  async updateAnnotationTags(libraryKey, updates) {
    const updatedItems = new Map();
    const failed = [];
    let lastVersion = 0;

    for (let i = 0; i < updates.length; i += 50) {
      const batch = updates.slice(i, i + 50);
      const payload = batch.map((u) => ({
        key: u.key,
        version: u.version,
        tags: u.tags
      }));

      const { data, headers } = await this.request(`/${libraryKey}/items`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      const ver = Number(headers.get("Last-Modified-Version") || 0);
      if (ver > lastVersion) lastVersion = ver;

      if (data?.successful) {
        for (const item of Object.values(data.successful)) {
          updatedItems.set(item.key, item);
        }
      }
      if (data?.unchanged) {
        for (const [idx, key] of Object.entries(data.unchanged)) {
          const orig = batch[Number(idx)];
          if (orig) updatedItems.set(key, null);
        }
      }
      if (data?.failed) {
        for (const [idx, err] of Object.entries(data.failed)) {
          failed.push({ item: batch[Number(idx)], error: err });
        }
      }
    }

    return { updatedItems, failed, lastVersion };
  }

  async createNote(libraryKey, noteHtml, collections = [], tags = []) {
    const payload = [
      {
        itemType: "note",
        note: noteHtml,
        collections: collections.filter(Boolean),
        tags: tags.map((t) => (typeof t === "string" ? { tag: t } : t))
      }
    ];

    const { data } = await this.request(`/${libraryKey}/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    const created = data?.successful ? Object.values(data.successful)[0] : null;
    if (!created) {
      const errMsg = data?.failed ? JSON.stringify(data.failed) : "Failed to create note.";
      throw new ZoteroApiError(errMsg, 400, data);
    }
    return created;
  }

  // Batch update annotationComment via POST (PATCH semantics, max 50 items per request)
  async updateAnnotationComments(libraryKey, updates) {
    const updatedItems = new Map();
    const failed = [];
    let lastVersion = 0;

    for (let i = 0; i < updates.length; i += 50) {
      const batch = updates.slice(i, i + 50);
      const payload = batch.map((u) => ({
        key: u.key,
        version: u.version,
        annotationComment: u.comment
      }));

      const { data, headers } = await this.request(`/${libraryKey}/items`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      const ver = Number(headers.get("Last-Modified-Version") || 0);
      if (ver > lastVersion) lastVersion = ver;

      if (data?.successful) {
        for (const item of Object.values(data.successful)) {
          updatedItems.set(item.key, item);
        }
      }
      if (data?.unchanged) {
        for (const [idx, key] of Object.entries(data.unchanged)) {
          const orig = batch[Number(idx)];
          if (orig) updatedItems.set(key, null);
        }
      }
      if (data?.failed) {
        for (const [idx, err] of Object.entries(data.failed)) {
          failed.push({ item: batch[Number(idx)], error: err });
        }
      }
    }

    return { updatedItems, failed, lastVersion };
  }

  // Save or create the _qda-codes-codebook sync note (compatible with desktop plugin v1.0.0)
  async saveSyncNote(libraryKey, existingNote, html) {
    if (existingNote?.key) {
      const payload = [
        {
          key: existingNote.key,
          version: existingNote.version,
          note: html
        }
      ];
      const { data } = await this.request(`/${libraryKey}/items`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const saved = data?.successful ? Object.values(data.successful)[0] : null;
      if (saved) return saved;
      if (data?.unchanged && Object.keys(data.unchanged).length) return existingNote;
      const err = data?.failed ? Object.values(data.failed)[0] : null;
      throw new ZoteroApiError(err?.message || "Failed to update codebook note.", err?.code || 400, data);
    }
    return this.createNote(libraryKey, html, [], ["_qda-codes-codebook"]);
  }
}
