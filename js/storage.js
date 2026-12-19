// IndexedDB + localStorage persistence for QDA Codes Android

const DB_NAME = "qda_codes_zotero_android";
const DB_VERSION = 1;
const STORE_LIBRARIES = "libraries";
const SETTINGS_KEY = "qda_codes_settings_v1";
const CODEBOOK_KEY = "qda_codes_codebook_v1";
const RECENT_KEY = "qda_codes_recent_v1";

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_LIBRARIES)) {
        db.createObjectStore(STORE_LIBRARIES, { keyPath: "libraryKey" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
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
        activeLibraryKey: "", // e.g. "user/12345" or "group/67890"
        libraries: [], // [{ key, name, type, id, editable }]
        prefix: "cod:",
        theme: "auto", // "auto" | "light" | "dark"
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

  // Codebook & recent codes stored per libraryKey, preserving entries for other prefixes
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
      const tx = db.transaction(STORE_LIBRARIES, "readwrite");
      tx.objectStore(STORE_LIBRARIES).delete(libraryKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
};
