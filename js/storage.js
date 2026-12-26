// IndexedDB + localStorage persistence for QDA Codes Android
// Includes offline Outbox queue (tag deltas + pending notes) and JSON backup helpers

const DB_NAME = "qda_codes_zotero_android";
const DB_VERSION = 3;
const STORE_LIBRARIES = "libraries";
const STORE_OUTBOX = "outbox";
const STORE_PAGES = "pages"; // a first download that has not ended
const SETTINGS_KEY = "qda_codes_settings_v1";
const CODEBOOK_KEY = "qda_codes_codebook_v1";
const RECENT_KEY = "qda_codes_recent_v1";
const PINNED_KEY = "qda_codes_pinned_v1";
const CODE_META_KEY = "qda_codes_meta_v1";

let dbPromise = null;

function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_LIBRARIES)) {
          db.createObjectStore(STORE_LIBRARIES, { keyPath: "libraryKey" });
        }
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          db.createObjectStore(STORE_OUTBOX, { keyPath: "libraryKey" });
        }
        if (!db.objectStoreNames.contains(STORE_PAGES)) {
          db.createObjectStore(STORE_PAGES, { keyPath: ["libraryKey", "start"] });
        }
      };
      req.onsuccess = () => {
        // Another window with a newer version of the app must not wait for this one
        req.result.onversionchange = () => {
          req.result.close();
          dbPromise = null;
        };
        resolve(req.result);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(req.error);
      };
    });
  }
  return dbPromise;
}

const pagesOf = (libraryKey) => IDBKeyRange.bound([libraryKey, 0], [libraryKey, Infinity]);

export function emptyOutbox(libraryKey) {
  return {
    libraryKey,
    // { [annKey]: { add: string[], remove: string[] } }
    tagOps: {},
    // { [annKey]: string }
    commentOps: {},
    // [{ id, title, html, collections, tags, createdAt }]
    notes: [],
    // true when codebook/colors/memos need to be written to _qda-codes-codebook note
    syncCodebookDirty: false
  };
}

export function countOutboxItems(outbox) {
  if (!outbox) return 0;
  const tagCount = Object.keys(outbox.tagOps || {}).length;
  const commentCount = Object.keys(outbox.commentOps || {}).length;
  const noteCount = (outbox.notes || []).length;
  const cbDirty = outbox.syncCodebookDirty ? 1 : 0;
  return tagCount + commentCount + noteCount + cbDirty;
}

export const Storage = {
  getSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return {
        apiKey: "",
        userId: "",
        username: "",
        activeLibraryKey: "",
        libraries: [],
        prefix: "cod:",
        theme: "auto",
        language: "en",
        autoSyncSeconds: 20, // 0 = off, else interval in seconds
        syncCodebookNote: true,
        demoMode: false,
        ...parsed
      };
    } catch {
      return {
        apiKey: "",
        userId: "",
        username: "",
        activeLibraryKey: "",
        libraries: [],
        prefix: "cod:",
        theme: "auto",
        language: "en",
        autoSyncSeconds: 20,
        syncCodebookNote: true,
        demoMode: false
      };
    }
  },

  saveSettings(patch) {
    const next = { ...this.getSettings(), ...patch };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    return next;
  },

  clearCredentials() {
    const s = this.getSettings();
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        ...s,
        apiKey: "",
        userId: "",
        username: "",
        activeLibraryKey: "",
        libraries: [],
        demoMode: false
      })
    );
  },

  _readMap(storageKey) {
    try {
      const raw = localStorage.getItem(storageKey);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  },

  _writeMap(storageKey, data) {
    localStorage.setItem(storageKey, JSON.stringify(data));
  },

  getCodebook(libraryKey, isCodeFn) {
    const data = this._readMap(CODEBOOK_KEY);
    return new Set((data[libraryKey] || []).filter(isCodeFn));
  },

  saveCodebook(libraryKey, codeSet, isCodeFn) {
    const data = this._readMap(CODEBOOK_KEY);
    const others = (data[libraryKey] || []).filter((c) => !isCodeFn(c));
    data[libraryKey] = [...others, ...codeSet];
    this._writeMap(CODEBOOK_KEY, data);
  },

  getRecent(libraryKey, isCodeFn) {
    const data = this._readMap(RECENT_KEY);
    return (data[libraryKey] || []).filter(isCodeFn);
  },

  saveRecent(libraryKey, recentList, isCodeFn) {
    const data = this._readMap(RECENT_KEY);
    const others = (data[libraryKey] || []).filter((c) => !isCodeFn(c));
    data[libraryKey] = [...recentList, ...others];
    this._writeMap(RECENT_KEY, data);
  },

  getPinned(libraryKey, isCodeFn) {
    const data = this._readMap(PINNED_KEY);
    return (data[libraryKey] || []).filter(isCodeFn);
  },

  savePinned(libraryKey, pinnedList, isCodeFn) {
    const data = this._readMap(PINNED_KEY);
    const others = (data[libraryKey] || []).filter((c) => !isCodeFn(c));
    data[libraryKey] = [...pinnedList, ...others];
    this._writeMap(PINNED_KEY, data);
  },

  getCodeMeta(libraryKey, prefix = "cod:") {
    const data = this._readMap(CODE_META_KEY);
    const pKey = String(prefix || "cod:").toLowerCase();
    const raw = data[pKey]?.[libraryKey] || {};
    const map = new Map();
    for (const [k, v] of Object.entries(raw)) {
      if (v && typeof v === "object") map.set(k, v);
    }
    return map;
  },

  saveCodeMeta(libraryKey, prefix, metaMap) {
    const data = this._readMap(CODE_META_KEY);
    const pKey = String(prefix || "cod:").toLowerCase();
    if (!data[pKey] || typeof data[pKey] !== "object") data[pKey] = {};
    const obj = {};
    for (const [k, v] of metaMap.entries()) {
      obj[k] = v;
    }
    data[pKey][libraryKey] = obj;
    this._writeMap(CODE_META_KEY, data);
  },

  async loadLibraryCache(libraryKey) {
    if (!libraryKey) return null;
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_LIBRARIES, "readonly");
      const req = tx.objectStore(STORE_LIBRARIES).get(libraryKey);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  },

  async saveLibraryCache(record) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_LIBRARIES, "readwrite");
      tx.objectStore(STORE_LIBRARIES).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async deleteLibraryCache(libraryKey) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_LIBRARIES, STORE_OUTBOX], "readwrite");
      tx.objectStore(STORE_LIBRARIES).delete(libraryKey);
      tx.objectStore(STORE_OUTBOX).delete(libraryKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  // The pages of a first download, each with where it begins
  pages: {
    async load(libraryKey) {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const req = db.transaction(STORE_PAGES, "readonly").objectStore(STORE_PAGES).getAll(pagesOf(libraryKey));
        req.onsuccess = () => resolve(req.result.map((p) => [p.start, p.items]));
        req.onerror = () => reject(req.error);
      });
    },

    async save(libraryKey, start, items) {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_PAGES, "readwrite");
        tx.objectStore(STORE_PAGES).put({ libraryKey, start, items });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    },

    async clear(libraryKey) {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_PAGES, "readwrite");
        tx.objectStore(STORE_PAGES).delete(pagesOf(libraryKey));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
  },

  async loadOutbox(libraryKey) {
    if (!libraryKey) return emptyOutbox("");
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, "readonly");
      const req = tx.objectStore(STORE_OUTBOX).get(libraryKey);
      req.onsuccess = () => resolve(req.result || emptyOutbox(libraryKey));
      req.onerror = () => reject(req.error);
    });
  },

  async saveOutbox(outbox) {
    if (!outbox?.libraryKey) return;
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, "readwrite");
      tx.objectStore(STORE_OUTBOX).put(outbox);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
};
