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

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export class ZoteroApiClient {
  constructor(apiKey) {
    this.apiKey = (apiKey || "").trim();
  }

  headers(extra = {}) {
    return {
      "Zotero-API-Version": "3",
      "Zotero-API-Key": this.apiKey,
      ...extra
    };
  }

  async request(path, options = {}) {
    const url = path.startsWith("http") ? path : `${API_BASE}${path}`;
    const res = await fetch(url, {
      ...options,
      headers: this.headers(options.headers || {})
    });

    const backoff = Number(res.headers.get("Backoff") || res.headers.get("Retry-After") || 0);
    if (backoff > 0 && backoff <= 30) {
      await sleep(backoff * 1000);
    }

    if (res.status === 304) {
      return { status: 304, data: null, headers: res.headers };
    }

    const text = await res.text();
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
      } else if (text) {
        msg = `${msg}: ${text.slice(0, 160)}`;
      }
      throw new ZoteroApiError(msg, res.status, json || text);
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

  async fetchAllPages(pathWithQuery, onProgress = null) {
    const items = [];
    let start = 0;
    const limit = 100;
    let lastVersion = 0;
    let total = null;

    while (true) {
      const sep = pathWithQuery.includes("?") ? "&" : "?";
      const { data, headers } = await this.request(
        `${pathWithQuery}${sep}limit=${limit}&start=${start}`
      );
      const ver = Number(headers.get("Last-Modified-Version") || 0);
      if (ver > lastVersion) lastVersion = ver;
      const totHeader = headers.get("Total-Results");
      if (totHeader !== null) total = Number(totHeader);

      if (!Array.isArray(data) || data.length === 0) break;
      items.push(...data);
      start += data.length;
      if (onProgress) onProgress(items.length, total);
      if (data.length < limit || (total !== null && items.length >= total)) break;
    }

    return { items, lastVersion };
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

  async syncLibrary(libraryKey, existingCache = null, onStatus = null, prefix = "cod:") {
    const since = existingCache?.lastVersion || 0;
    const isIncremental = since > 0;

    if (onStatus) {
      onStatus(isIncremental ? "Checking for updates..." : "Syncing library...");
    }

    const colQuery = isIncremental
      ? `/${libraryKey}/collections?since=${since}`
      : `/${libraryKey}/collections`;
    const annQuery = isIncremental
      ? `/${libraryKey}/items?itemType=annotation&since=${since}`
      : `/${libraryKey}/items?itemType=annotation`;

    // Run independent API calls in parallel to cut round-trip latency
    const [colRes, annRes, deletedRes, parentsRes, libraryTags, syncNotes] = await Promise.all([
      this.fetchAllPages(colQuery),
      this.fetchAllPages(annQuery, (loaded, total) => {
        if (onStatus && total) onStatus(`Downloading annotations (${loaded}/${total})...`);
      }),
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
      if (onStatus) onStatus(`Loading attachment metadata (${missingAttachmentKeys.size})...`);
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
      if (onStatus) onStatus(`Loading references (${missingWorkKeys.size})...`);
      const fetchedWorks = await this.fetchItemsByKeys(libraryKey, [...missingWorkKeys]);
      for (const w of fetchedWorks) worksMap.set(w.key, w);
    }

    const lastVersion = Math.max(since, colRes.lastVersion, annRes.lastVersion, parentsRes.lastVersion || 0);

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
    const out = [];
    for (let i = 0; i < keys.length; i += 50) {
      const batch = keys.slice(i, i + 50);
      const { data } = await this.request(
        `/${libraryKey}/items?itemKey=${encodeURIComponent(batch.join(","))}&limit=50`
      );
      if (Array.isArray(data)) out.push(...data);
    }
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
