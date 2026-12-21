// Core QDA domain logic — compatible with the desktop QDA Codes Zotero plugin
// Codes are standard Zotero tags starting with `prefix` (default "cod:")
// with "/" as the hierarchy separator (e.g. "cod:theme/subtheme").

export const HIERARCHY_SEPARATOR = "/";
export const MAX_RECENT = 8;
export const MAX_PINNED = 9;
export const IN_VIVO_MAX = 60;
export const SYNC_NOTE_TAG = "_qda-codes-codebook";
export const MEMO_SEPARATOR = "\n\n---\n\n";

// Code colors: exact mid-tone palette from the desktop QDA Codes plugin
export const CODE_COLORS = [
  { value: "#e5484d", name: "Red" },
  { value: "#f76b15", name: "Orange" },
  { value: "#e8a317", name: "Amber" },
  { value: "#30a46c", name: "Green" },
  { value: "#12a594", name: "Teal" },
  { value: "#3b82f6", name: "Blue" },
  { value: "#6366f1", name: "Indigo" },
  { value: "#a855f7", name: "Purple" },
  { value: "#ec4899", name: "Pink" },
  { value: "#64748b", name: "Slate" },
  { value: "#9a6b4b", name: "Brown" }
];

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export function normalizeText(str) {
  return (str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

export function isCode(tagName, prefix = "cod:") {
  return (
    typeof tagName === "string" &&
    tagName.length > prefix.length &&
    tagName.toLowerCase().startsWith(prefix.toLowerCase())
  );
}

// "cod: us/sources" -> "us/sources"
export function codeLabel(tagName, prefix = "cod:") {
  return tagName.slice(prefix.length).trim();
}

export function codeParts(tagName, prefix = "cod:") {
  const label = codeLabel(tagName, prefix);
  const parts = label.split(HIERARCHY_SEPARATOR).map((p) => p.trim());
  return parts.some((p) => !p) ? [label] : parts;
}

// "cod: us/sources" -> "us › sources"
export function codePathLabel(tagName, prefix = "cod:") {
  return codeParts(tagName, prefix).join(" › ");
}

export function codeKey(tagName, prefix = "cod:") {
  return codeParts(tagName, prefix).join("/").toLowerCase();
}

// Keeps the library's spacing convention after prefix ("cod: a/b" -> "cod: c/d")
export function codeWithPath(code, path, prefix = "cod:") {
  let head = code.slice(0, prefix.length);
  if (code.charAt(prefix.length) === " ") head += " ";
  return head + path;
}

// What new tag names start with: the prefix, plus a space when most of
// `codes` have one ("cod: theme" or "cod:theme")
export function newCodeHead(codes, prefix = "cod:") {
  const withSpace = codes.filter((c) => c.charAt(prefix.length) === " ").length;
  return prefix + (codes.length && withSpace > codes.length / 2 ? " " : "");
}

// `codes` followed by every ancestor parent missing from it
// ("cod:theme" when only "cod:theme/sub" is stored). Parents already present
// with different case or spacing are not duplicated.
export function withParentCodes(codes, prefix = "cod:") {
  const result = [...codes];
  const keys = new Set(result.map((c) => codeKey(c, prefix)));
  const head = newCodeHead(result, prefix);
  for (const code of codes) {
    const parts = codeParts(code, prefix);
    for (let i = 1; i < parts.length; i++) {
      const path = parts.slice(0, i).join(HIERARCHY_SEPARATOR);
      const key = path.toLowerCase();
      if (keys.has(key)) continue;
      keys.add(key);
      result.push(head + path);
    }
  }
  return result;
}

// Builds full tag name for a new code, following library's spacing convention
export function makeCode(rawName, allExistingCodes, prefix = "cod:") {
  let name = (rawName || "").trim();
  if (name.toLowerCase().startsWith(prefix.toLowerCase())) {
    name = name.slice(prefix.length);
  }
  name = name
    .split(HIERARCHY_SEPARATOR)
    .map((p) => p.trim())
    .filter(Boolean)
    .join(HIERARCHY_SEPARATOR);
  if (!name) return null;

  const key = name.toLowerCase();
  const existing = withParentCodes(allExistingCodes, prefix).find((c) => codeKey(c, prefix) === key);
  if (existing) return existing;

  return newCodeHead(allExistingCodes, prefix) + name;
}

export function getAnnotationCodes(annotation, prefix = "cod:") {
  const tags = annotation?.data?.tags || [];
  return tags.map((t) => (typeof t === "string" ? t : t.tag)).filter((t) => isCode(t, prefix));
}

export function hasTag(annotation, tagName) {
  const tags = annotation?.data?.tags || [];
  return tags.some((t) => (typeof t === "string" ? t : t.tag) === tagName);
}

// Build hierarchical code tree from a list of full code tag names
export function buildCodeTree(codes, prefix = "cod:") {
  const root = { name: "", path: "", code: null, children: new Map() };
  for (const code of codes) {
    const parts = codeParts(code, prefix);
    let node = root;
    const acc = [];
    for (const part of parts) {
      acc.push(part);
      let child = node.children.get(part.toLowerCase());
      if (!child) {
        child = { name: part, path: acc.join("/"), code: null, children: new Map() };
        node.children.set(part.toLowerCase(), child);
      }
      node = child;
    }
    node.code = code;
  }
  sortTree(root);
  return root;
}

function sortTree(node) {
  const sorted = [...node.children.entries()].sort((a, b) =>
    collator.compare(a[1].name, b[1].name)
  );
  node.children = new Map(sorted);
  for (const child of node.children.values()) {
    sortTree(child);
  }
}

// Compute unique annotation keys for every node in the tree (branch includes subcodes)
export function computeTreeCounts(root, annotations, prefix = "cod:") {
  const byCode = new Map();
  for (const ann of annotations) {
    for (const c of getAnnotationCodes(ann, prefix)) {
      let set = byCode.get(c);
      if (!set) {
        set = new Set();
        byCode.set(c, set);
      }
      set.add(ann.key);
    }
  }

  function walk(node) {
    const totalSet = new Set();
    const ownSet = node.code ? byCode.get(node.code) || new Set() : new Set();
    for (const k of ownSet) totalSet.add(k);
    for (const child of node.children.values()) {
      const childSet = walk(child);
      for (const k of childSet) totalSet.add(k);
    }
    node.ownCount = ownSet.size;
    node.totalCount = totalSet.size;
    return totalSet;
  }

  walk(root);
  return byCode;
}

// Collect all full codes at and below a tree node
export function collectDescendantCodes(node, out = []) {
  if (node.code) out.push(node.code);
  for (const child of node.children.values()) {
    collectDescendantCodes(child, out);
  }
  return out;
}

// Plan renames for a code (and its subcodes) when renamed/moved to newPath
export function planRename(oldPath, newRawPath, allCodes, prefix = "cod:") {
  let cleanNew = (newRawPath || "").trim();
  if (cleanNew.toLowerCase().startsWith(prefix.toLowerCase())) {
    cleanNew = cleanNew.slice(prefix.length).trim();
  }
  cleanNew = cleanNew
    .split(HIERARCHY_SEPARATOR)
    .map((p) => p.trim())
    .filter(Boolean)
    .join(HIERARCHY_SEPARATOR);
  if (!cleanNew) return null;

  const oldLower = oldPath.toLowerCase();
  const renames = [];
  const existingKeys = new Set(allCodes.map((c) => codeKey(c, prefix)));
  const movingKeys = new Set();

  for (const code of allCodes) {
    const label = codeParts(code, prefix).join("/");
    const lower = label.toLowerCase();
    if (lower === oldLower) {
      const newCode = codeWithPath(code, cleanNew, prefix);
      if (newCode !== code) {
        renames.push([code, newCode]);
        movingKeys.add(codeKey(code, prefix));
      }
    } else if (lower.startsWith(oldLower + "/")) {
      const suffix = label.slice(oldPath.length + 1);
      const newCode = codeWithPath(code, `${cleanNew}/${suffix}`, prefix);
      if (newCode !== code) {
        renames.push([code, newCode]);
        movingKeys.add(codeKey(code, prefix));
      }
    }
  }

  if (!renames.length) return null;

  const merges = renames.filter(([, newCode]) => {
    const nk = codeKey(newCode, prefix);
    return existingKeys.has(nk) && !movingKeys.has(nk);
  });

  return { renames, merges, targetPath: cleanNew };
}

// ---------- Search parser (compatible with desktop panel.js) ----------
// Supports: multiple words (AND), "exact phrase", -exclude, a OR b

export function parseSearchQuery(raw) {
  const input = (raw || "").trim();
  if (!input) return null;

  // Tokenize preserving quoted phrases and leading -
  const tokens = [];
  const re = /(-?)"([^"]+)"|(\S+)/g;
  let m;
  while ((m = re.exec(input)) !== null) {
    if (m[2] !== undefined) {
      tokens.push({ text: m[2], neg: m[1] === "-", quoted: true });
    } else {
      const word = m[3];
      if (word === "OR") {
        tokens.push({ or: true });
      } else if (word.startsWith("-") && word.length > 1) {
        tokens.push({ text: word.slice(1), neg: true, quoted: false });
      } else {
        tokens.push({ text: word, neg: false, quoted: false });
      }
    }
  }

  // Split into OR groups of AND terms
  const groups = [[]];
  for (const tok of tokens) {
    if (tok.or) {
      if (groups[groups.length - 1].length > 0) groups.push([]);
    } else {
      groups[groups.length - 1].push({
        norm: normalizeText(tok.text),
        raw: tok.text,
        neg: tok.neg
      });
    }
  }

  const validGroups = groups.filter((g) => g.length > 0);
  if (!validGroups.length) return null;

  const positiveTerms = [];
  for (const g of validGroups) {
    for (const t of g) {
      if (!t.neg && t.norm) positiveTerms.push(t.norm);
    }
  }

  return { groups: validGroups, positiveTerms };
}

export function matchesSearch(parsedQuery, searchableText) {
  if (!parsedQuery) return true;
  const hay = normalizeText(searchableText);
  return parsedQuery.groups.some((group) =>
    group.every((term) => (term.neg ? !hay.includes(term.norm) : hay.includes(term.norm)))
  );
}

// Highlight matching substrings in plain text, returning safe HTML
export function highlightMatches(text, parsedQuery) {
  const safe = escapeHtml(text || "");
  if (!parsedQuery || !parsedQuery.positiveTerms.length || !text) return safe;

  const normText = normalizeText(text);
  const ranges = [];
  for (const term of parsedQuery.positiveTerms) {
    if (!term) continue;
    let idx = 0;
    while ((idx = normText.indexOf(term, idx)) !== -1) {
      ranges.push([idx, idx + term.length]);
      idx += term.length;
    }
  }
  if (!ranges.length) return safe;

  // Merge overlapping ranges
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const prev = merged[merged.length - 1];
    if (ranges[i][0] <= prev[1]) {
      prev[1] = Math.max(prev[1], ranges[i][1]);
    } else {
      merged.push(ranges[i]);
    }
  }

  // Map normalized indices back to original string (safe for NFD length differences via char walk)
  const charMap = [];
  for (let i = 0; i < text.length; i++) {
    const n = normalizeText(text[i]);
    for (let j = 0; j < n.length; j++) charMap.push(i);
  }

  let out = "";
  let cursor = 0;
  for (const [s, e] of merged) {
    const origStart = charMap[s] ?? text.length;
    const origEnd = (charMap[e - 1] ?? text.length - 1) + 1;
    if (origStart > cursor) out += escapeHtml(text.slice(cursor, origStart));
    out += `<mark>${escapeHtml(text.slice(origStart, origEnd))}</mark>`;
    cursor = origEnd;
  }
  if (cursor < text.length) out += escapeHtml(text.slice(cursor));
  return out;
}

export function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Format segments as plain text (for Copy Segments)
export function formatSegmentsAsText(segments, workMap, prefix = "cod:") {
  const grouped = groupSegmentsByWork(segments, workMap);
  const blocks = [];
  for (const { work, items } of grouped) {
    blocks.push(formatWorkHeader(work));
    for (const ann of items) {
      const parts = [];
      const page = ann.data.annotationPageLabel;
      if (page) parts.push(`p. ${page}`);
      const codes = getAnnotationCodes(ann, prefix).map((c) => codePathLabel(c, prefix));
      if (codes.length) parts.push(`[${codes.join("; ")}]`);
      const meta = parts.length ? `(${parts.join(" | ")}) ` : "";
      const text = (ann.data.annotationText || "").trim();
      const comment = (ann.data.annotationComment || "").trim();
      let line = `- ${meta}${text ? `"${text}"` : "(anotação sem texto)"}`;
      if (comment) line += `\n  Comentário: ${comment}`;
      blocks.push(line);
    }
    blocks.push("");
  }
  return blocks.join("\n").trim();
}

// Build HTML for a Zotero Note created from segments
export function buildNoteHtml(title, segments, workMap, prefix = "cod:") {
  const grouped = groupSegmentsByWork(segments, workMap);
  const parts = [`<h1>${escapeHtml(title)}</h1>`];
  for (const { work, items } of grouped) {
    parts.push(`<h2>${escapeHtml(formatWorkHeader(work))}</h2>`);
    for (const ann of items) {
      const page = ann.data.annotationPageLabel ? ` (p. ${escapeHtml(ann.data.annotationPageLabel)})` : "";
      const text = (ann.data.annotationText || "").trim();
      const comment = (ann.data.annotationComment || "").trim();
      const codes = getAnnotationCodes(ann, prefix)
        .map((c) => escapeHtml(codePathLabel(c, prefix)))
        .join(", ");

      if (text) {
        parts.push(`<blockquote><p>“${escapeHtml(text)}”${page}</p></blockquote>`);
      } else {
        parts.push(`<p><em>(anotação sem texto)</em>${page}</p>`);
      }
      if (comment) {
        parts.push(`<p>${escapeHtml(comment)}</p>`);
      }
      if (codes) {
        parts.push(`<p><small><strong>Códigos:</strong> ${codes}</small></p>`);
      }
    }
  }
  return parts.join("\n");
}

export function groupSegmentsByWork(segments, workMap) {
  const map = new Map();
  for (const ann of segments) {
    const work = workMap.get(ann.key) || {
      key: ann.data.parentItem || "unknown",
      title: "Documento sem título",
      author: "",
      year: ""
    };
    let entry = map.get(work.key);
    if (!entry) {
      entry = { work, items: [] };
      map.set(work.key, entry);
    }
    entry.items.push(ann);
  }
  return [...map.values()].sort((a, b) =>
    collator.compare(formatWorkHeader(a.work), formatWorkHeader(b.work))
  );
}

export function formatWorkHeader(work) {
  const pieces = [];
  if (work.author) pieces.push(work.author);
  if (work.year) pieces.push(`(${work.year})`);
  const lead = pieces.join(" ");
  return lead ? `${lead} — ${work.title}` : work.title;
}

// ---------- Code colors, memos & syncable codebook note (v1.0.0 desktop compatible) ----------

export function normalizeColor(color) {
  return typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : null;
}

export function colorName(color) {
  const entry = CODE_COLORS.find((c) => c.value === color);
  return entry ? entry.name : color || "";
}

export function normalizeMeta(record) {
  if (!record || typeof record !== "object") return null;
  const result = {
    color: normalizeColor(record.color),
    memo: typeof record.memo === "string" ? record.memo : "",
    updatedAt: Number(record.updatedAt) || 0
  };
  if (record.removed) {
    result.color = null;
    result.memo = "";
    result.removed = true;
  }
  return result;
}

export function serializeMeta(record) {
  const data = {};
  if (record.color) data.color = record.color;
  if (record.memo) data.memo = record.memo;
  data.updatedAt = record.updatedAt || 0;
  if (record.removed) data.removed = true;
  return data;
}

export function metaTime(record) {
  return Math.max(Date.now(), ((record && record.updatedAt) || 0) + 1);
}

export function unescapeHtml(str) {
  const named = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: "\u00a0" };
  return String(str || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, entity) => {
      if (entity[0] === "#") {
        const code =
          entity[1] === "x" || entity[1] === "X"
            ? parseInt(entity.slice(2), 16)
            : parseInt(entity.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      return named[entity.toLowerCase()] ?? match;
    });
}

// Parse JSON payload from the desktop/Android codebook sync note
export function parseSyncNote(html) {
  const blocks = [];
  const marked = /<pre\b[^>]*data-qdacodes-store[^>]*>([\s\S]*?)<\/pre>/i.exec(html || "");
  if (marked) blocks.push(marked[1]);
  const re = /<pre\b[^>]*>([\s\S]*?)<\/pre>/gi;
  let match;
  while ((match = re.exec(html || ""))) {
    blocks.push(match[1]);
  }
  for (const block of blocks) {
    try {
      const data = JSON.parse(unescapeHtml(block).trim());
      if (data && typeof data === "object" && data.qdaCodesCodebook) {
        if (!data.prefixes || typeof data.prefixes !== "object") data.prefixes = {};
        return data;
      }
    } catch {
      // Try next block
    }
  }
  return null;
}

export function buildSyncNoteHtml(prefix, allCodesList, codeMetaMap, payload) {
  const byKey = new Map();
  for (const code of allCodesList) {
    const key = codeKey(code, prefix);
    if (!byKey.has(key)) byKey.set(key, code);
  }
  const codes = [...byKey.values()].sort((a, b) =>
    collator.compare(codePathLabel(a, prefix), codePathLabel(b, prefix))
  );
  const rows = codes.map((code) => {
    const meta = codeMetaMap.get(codeKey(code, prefix)) || {};
    const color = meta.color ? ` <em>(${escapeHtml(colorName(meta.color))})</em>` : "";
    const memo = meta.memo ? "<br/>" + escapeHtml(meta.memo).replace(/\n/g, "<br/>") : "";
    return `<li><strong>${escapeHtml(codePathLabel(code, prefix))}</strong>${color}${memo}</li>`;
  });
  return (
    "<h1>QDA Codes — Codebook (do not delete)</h1>\n" +
    "<p>This note is kept up to date by the QDA Codes plugin. It stores the codebook (including codes " +
    "no annotation uses yet), code colors and code memos, so they sync to your other computers and " +
    "group members. Edit codes in the Codes panel: changes made here are overwritten.</p>\n" +
    `<h2>Codes with the prefix “${escapeHtml(prefix)}” (${codes.length})</h2>\n` +
    (rows.length ? `<ul>\n${rows.join("\n")}\n</ul>\n` : "<p><em>No codes yet.</em></p>\n") +
    "<p>Data used by the plugin:</p>\n" +
    `<pre data-qdacodes-store="1">${escapeHtml(JSON.stringify(payload))}</pre>`
  );
}

// ---------- In-vivo coding ----------

export function inVivoCandidate(annotationText) {
  const cleaned = String(annotationText || "").replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length > IN_VIVO_MAX) return null;
  return cleaned.replace(/\//g, "-");
}

// ---------- Segment sorting ----------

export function sortSegments(segments, mode, workMap) {
  const list = [...segments];
  if (mode === "newest") {
    return list.sort((a, b) =>
      (b.data.dateAdded || "").localeCompare(a.data.dateAdded || "")
    );
  }
  if (mode === "oldest") {
    return list.sort((a, b) =>
      (a.data.dateAdded || "").localeCompare(b.data.dateAdded || "")
    );
  }
  if (mode === "color") {
    return list.sort((a, b) => {
      const ca = (a.data.annotationColor || "").toLowerCase();
      const cb = (b.data.annotationColor || "").toLowerCase();
      if (ca !== cb) return ca.localeCompare(cb);
      const wa = formatWorkHeader(workMap.get(a.key) || { title: "" });
      const wb = formatWorkHeader(workMap.get(b.key) || { title: "" });
      const wcmp = collator.compare(wa, wb);
      if (wcmp !== 0) return wcmp;
      return (a.data.annotationSortIndex || "").localeCompare(b.data.annotationSortIndex || "");
    });
  }
  return list.sort((a, b) => {
    const wa = formatWorkHeader(workMap.get(a.key) || { title: "" });
    const wb = formatWorkHeader(workMap.get(b.key) || { title: "" });
    const wcmp = collator.compare(wa, wb);
    if (wcmp !== 0) return wcmp;
    return (a.data.annotationSortIndex || "").localeCompare(b.data.annotationSortIndex || "");
  });
}
