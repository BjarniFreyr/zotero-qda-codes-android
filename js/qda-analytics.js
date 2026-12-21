// QDA Codes Android — Analytical Matrices & Export/Import (Desktop v1.0.0 compatible)
// Supports Code x Document, Code x Collection, Code Co-occurrence, CSV, Markdown, JSON, and REFI-QDA (.qdc)

import {
  codeLabel,
  codeParts,
  codePathLabel,
  codeKey,
  getAnnotationCodes,
  collectDescendantCodes,
  groupSegmentsByWork,
  formatWorkHeader,
  colorName,
  normalizeColor,
  serializeMeta
} from "./qda-core.js";

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

// ---------- Helpers ----------

export function isoDate() {
  return new Date().toISOString().slice(0, 10);
}

export function csvCell(val) {
  const s = String(val ?? "");
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildCSV(headers, rows) {
  const lines = [headers.map(csvCell).join(",")];
  for (const row of rows) {
    lines.push(row.map(csvCell).join(","));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

export function buildTSV(headers, rows) {
  const clean = (v) => String(v ?? "").replace(/[\t\r\n]+/g, " ");
  const lines = [headers.map(clean).join("\t")];
  for (const row of rows) {
    lines.push(row.map(clean).join("\t"));
  }
  return lines.join("\n");
}

function escapeXML(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function newGUID() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function zoteroLinkForAnnotation(ann, libraryKey) {
  const parentKey = ann?.data?.parentItem || "";
  if (!parentKey) return "";
  const isGroup = String(libraryKey || "").startsWith("groups/");
  const scopePart = isGroup ? `${libraryKey}/items/${parentKey}` : `library/items/${parentKey}`;
  const type = (ann?.data?.annotationType || "highlight").toLowerCase();
  if (type === "highlight" || type === "underline" || type === "note" || type === "image") {
    const params = [];
    if (ann?.data?.annotationPageLabel) {
      params.push(`page=${encodeURIComponent(ann.data.annotationPageLabel)}`);
    }
    if (ann?.key) {
      params.push(`annotation=${encodeURIComponent(ann.key)}`);
    }
    return `zotero://open-pdf/${scopePart}${params.length ? "?" + params.join("&") : ""}`;
  }
  return `zotero://select/${scopePart}`;
}

function codesForNode(node, includeSubcodes) {
  if (includeSubcodes) return new Set(collectDescendantCodes(node));
  return node.code ? new Set([node.code]) : new Set();
}

// Flatten visible tree nodes (respecting hideEmpty & expandedPaths)
function flattenTreeNodes(root, { hideEmpty = false, expandedPaths = null, includeAll = false } = {}) {
  const out = [];
  function walk(node, depth) {
    if (hideEmpty && node.totalCount === 0) return;
    const pathKey = node.path.toLowerCase();
    const hasChildren = node.children.size > 0;
    const isExpanded = includeAll || !expandedPaths || expandedPaths.has(pathKey);
    out.push({ node, depth, pathKey, hasChildren, isExpanded });
    if (hasChildren && isExpanded) {
      for (const ch of node.children.values()) walk(ch, depth + 1);
    }
  }
  for (const ch of root.children.values()) walk(ch, 0);
  return out;
}

// ---------- Analytical Matrices ----------

export function buildCodeDocMatrix({
  root,
  annotations,
  docsList,
  collections,
  collectionDescendants,
  scopeCollectionKey,
  activeDocKeys,
  workByAnnKey,
  prefix,
  includeSubcodes,
  byCollection,
  hideEmpty,
  expandedPaths,
  getCodeColor,
  unfiledLabel = "Unfiled"
}) {
  // Pre-index annotation -> codes Set
  const annCodes = new Map();
  const codedAnns = [];
  for (const ann of annotations) {
    const codes = getAnnotationCodes(ann, prefix);
    if (codes.length > 0) {
      annCodes.set(ann.key, codes);
      codedAnns.push(ann);
    }
  }

  // Build columns (Documents or Collections)
  let columns = [];
  if (!byCollection) {
    const docAnns = new Map();
    for (const ann of codedAnns) {
      const w = workByAnnKey.get(ann.key);
      if (!w) continue;
      if (!docAnns.has(w.key)) docAnns.set(w.key, []);
      docAnns.get(w.key).push(ann);
    }
    const visibleDocs = docsList
      .filter((d) => docAnns.has(d.key) && (activeDocKeys.size === 0 || activeDocKeys.has(d.key)))
      .sort((a, b) => collator.compare(formatWorkHeader(a), formatWorkHeader(b)));

    columns = visibleDocs.map((d) => {
      const full = formatWorkHeader(d);
      const short = full.length > 26 ? full.slice(0, 24) + "…" : full;
      return {
        key: d.key,
        type: "doc",
        label: short,
        fullTitle: full,
        annotations: docAnns.get(d.key) || []
      };
    });
  } else {
    // Collections at current scope level (top-level if library scope, else direct children of scopeCollectionKey)
    const targetParent = scopeCollectionKey || "";
    const levelCols = (collections || [])
      .filter((c) => (c.data?.parentCollection || "") === targetParent)
      .sort((a, b) => collator.compare(a.data?.name || "", b.data?.name || ""));

    const coveredAnnKeys = new Set();
    for (const col of levelCols) {
      const desc = collectionDescendants.get(col.key) || new Set([col.key]);
      const colAnns = codedAnns.filter((ann) => {
        const w = workByAnnKey.get(ann.key);
        if (!w) return false;
        for (const ck of w.collections) {
          if (desc.has(ck)) return true;
        }
        return false;
      });
      if (colAnns.length > 0) {
        for (const a of colAnns) coveredAnnKeys.add(a.key);
        const name = col.data?.name || col.key;
        columns.push({
          key: col.key,
          type: "collection",
          label: name.length > 24 ? name.slice(0, 22) + "…" : name,
          fullTitle: name,
          annotations: colAnns
        });
      }
    }

    const unfiledAnns = codedAnns.filter((a) => !coveredAnnKeys.has(a.key));
    if (unfiledAnns.length > 0) {
      const unfiledDocKeys = [...new Set(unfiledAnns.map((a) => workByAnnKey.get(a.key)?.key).filter(Boolean))];
      columns.push({
        key: "__unfiled__",
        type: "unfiled",
        label: unfiledLabel,
        fullTitle: unfiledLabel,
        docKeys: unfiledDocKeys,
        annotations: unfiledAnns
      });
    }
  }

  const flatNodes = flattenTreeNodes(root, { hideEmpty, expandedPaths });
  let maxCount = 0;

  const rows = flatNodes.map(({ node, depth, pathKey, hasChildren, isExpanded }) => {
    const matchCodes = codesForNode(node, includeSubcodes);
    const cells = columns.map((col) => {
      let count = 0;
      for (const ann of col.annotations) {
        const codes = annCodes.get(ann.key);
        if (codes && codes.some((c) => matchCodes.has(c))) count++;
      }
      if (count > maxCount) maxCount = count;
      return count;
    });
    // Row total = unique coded annotations across current scope (matches tree count)
    let total = 0;
    for (const ann of codedAnns) {
      const codes = annCodes.get(ann.key);
      if (codes && codes.some((c) => matchCodes.has(c))) total++;
    }
    return {
      node,
      depth,
      pathKey,
      hasChildren,
      isExpanded,
      name: node.name,
      fullPath: node.path.replace(/\//g, " › "),
      rawPath: node.path,
      color: getCodeColor(node.code || node.path),
      total,
      cells
    };
  });

  return { rows, columns, maxCount };
}

export function buildCooccurrenceMatrix({
  root,
  annotations,
  prefix,
  includeSubcodes,
  selectedCodePaths,
  selectedOnly,
  getCodeColor
}) {
  const flat = flattenTreeNodes(root, { hideEmpty: true, includeAll: true }).filter(
    ({ node }) => node.totalCount > 0 && (node.code || includeSubcodes)
  );

  let items = flat;
  if (selectedOnly && selectedCodePaths.size >= 2) {
    items = flat.filter(({ pathKey }) => selectedCodePaths.has(pathKey));
  }

  const annSets = items.map(({ node, pathKey }) => {
    const matchCodes = codesForNode(node, includeSubcodes);
    const set = new Set();
    for (const ann of annotations) {
      const codes = getAnnotationCodes(ann, prefix);
      if (codes.some((c) => matchCodes.has(c))) set.add(ann.key);
    }
    const fullPath = node.path.replace(/\//g, " › ");
    return {
      node,
      pathKey,
      name: node.name,
      fullPath,
      rawPath: node.path,
      shortLabel: fullPath.length > 22 ? "…" + fullPath.slice(-20) : fullPath,
      color: getCodeColor(node.code || node.path),
      ownCount: set.size,
      annSet: set
    };
  }).filter((item) => item.ownCount > 0);

  let maxOffDiag = 0;
  const matrix = annSets.map((rowItem, i) =>
    annSets.map((colItem, j) => {
      if (i === j) return rowItem.ownCount;
      let count = 0;
      const small = rowItem.annSet.size <= colItem.annSet.size ? rowItem.annSet : colItem.annSet;
      const big = small === rowItem.annSet ? colItem.annSet : rowItem.annSet;
      for (const k of small) {
        if (big.has(k)) count++;
      }
      if (count > maxOffDiag) maxOffDiag = count;
      return count;
    })
  );

  return { codes: annSets, matrix, maxOffDiag };
}

// ---------- Exports ----------

export function exportSegmentsCSV(segments, workByAnnKey, collectionsByKey, libraryKey, prefix) {
  const headers = [
    "Document",
    "Author",
    "Year",
    "Collection",
    "Page",
    "Type",
    "Color",
    "DateAdded",
    "Text",
    "Comment",
    "Codes",
    "ZoteroLink"
  ];
  const rows = segments.map((ann) => {
    const w = workByAnnKey.get(ann.key) || { title: "", author: "", year: "", collections: new Set() };
    const colNames = [...(w.collections || [])]
      .map((ck) => collectionsByKey.get(ck)?.data?.name)
      .filter(Boolean)
      .join("; ");
    const codes = getAnnotationCodes(ann, prefix)
      .map((c) => codeParts(c, prefix).join("/"))
      .join("; ");
    return [
      w.title || "",
      w.author || "",
      w.year || "",
      colNames,
      ann.data?.annotationPageLabel || "",
      ann.data?.annotationType || "highlight",
      ann.data?.annotationColor || "",
      ann.data?.dateAdded || "",
      (ann.data?.annotationText || "").trim(),
      (ann.data?.annotationComment || "").trim(),
      codes,
      zoteroLinkForAnnotation(ann, libraryKey)
    ];
  });
  return buildCSV(headers, rows);
}

export function exportSegmentsMarkdown(segments, workByAnnKey, { queryTitle, scopeLabel, sortMode, libraryKey, prefix }) {
  const lines = [
    `# ${queryTitle || "QDA Segments"}`,
    "",
    `- **Date:** ${isoDate()}`,
    `- **Scope:** ${scopeLabel}`,
    `- **Segments:** ${segments.length}`,
    ""
  ];

  const renderAnn = (ann, includeWork) => {
    const w = workByAnnKey.get(ann.key);
    const page = ann.data?.annotationPageLabel ? `p. ${ann.data.annotationPageLabel}` : "";
    const link = zoteroLinkForAnnotation(ann, libraryKey);
    const metaParts = [];
    if (includeWork && w) metaParts.push(`**${formatWorkHeader(w)}**`);
    if (page) metaParts.push(page);
    if (link) metaParts.push(`[Open in Zotero](${link})`);
    if (metaParts.length) lines.push(`### ${metaParts.join(" · ")}`);

    const text = (ann.data?.annotationText || "").trim();
    if (text) {
      lines.push(
        text
          .split("\n")
          .map((l) => `> ${l}`)
          .join("\n")
      );
    } else {
      lines.push(`> *(${ann.data?.annotationType || "annotation"} without text)*`);
    }

    const comment = (ann.data?.annotationComment || "").trim();
    if (comment) {
      lines.push("", `**Comment:** ${comment}`);
    }

    const codes = getAnnotationCodes(ann, prefix).map((c) => `\`${codePathLabel(c, prefix)}\``);
    if (codes.length) {
      lines.push("", `**Codes:** ${codes.join(" · ")}`);
    }
    lines.push("");
  };

  if (sortMode === "newest" || sortMode === "oldest") {
    for (const ann of segments) renderAnn(ann, true);
  } else {
    const grouped = groupSegmentsByWork(segments, workByAnnKey);
    for (const { work, items } of grouped) {
      lines.push(`## ${formatWorkHeader(work)}`, "");
      for (const ann of items) renderAnn(ann, false);
    }
  }

  return lines.join("\n").trim() + "\n";
}

export function exportCodeDocMatrixCSV(matrixData) {
  const headers = ["Code", "Total", ...matrixData.columns.map((c) => c.fullTitle)];
  const rows = matrixData.rows.map((r) => [r.rawPath, r.total, ...r.cells]);
  return buildCSV(headers, rows);
}

export function exportCodeDocMatrixTSV(matrixData) {
  const headers = ["Code", "Total", ...matrixData.columns.map((c) => c.fullTitle)];
  const rows = matrixData.rows.map((r) => [r.rawPath, r.total, ...r.cells]);
  return buildTSV(headers, rows);
}

export function exportCooccurrenceCSV(coData) {
  const headers = ["Code", ...coData.codes.map((c) => c.rawPath)];
  const rows = coData.codes.map((c, i) => [c.rawPath, ...coData.matrix[i]]);
  return buildCSV(headers, rows);
}

export function exportCooccurrenceTSV(coData) {
  const headers = ["Code", ...coData.codes.map((c) => c.rawPath)];
  const rows = coData.codes.map((c, i) => [c.rawPath, ...coData.matrix[i]]);
  return buildTSV(headers, rows);
}

export function exportCodebookMarkdown({ libraryName, prefix, scopeLabel, root, allCodes, getCodeMeta }) {
  const sorted = [...allCodes].sort((a, b) => collator.compare(codeLabel(a, prefix), codeLabel(b, prefix)));

  // Map pathKey -> tree node for direct & total counts
  const nodeByKey = new Map();
  function walk(n) {
    if (n.path) nodeByKey.set(n.path.toLowerCase(), n);
    for (const ch of n.children.values()) walk(ch);
  }
  walk(root);

  const lines = [
    `# Codebook — ${libraryName}`,
    "",
    `- **Prefix:** \`${prefix}\``,
    `- **Scope:** ${scopeLabel}`,
    `- **Date:** ${isoDate()}`,
    `- **Codes:** ${sorted.length}`,
    "",
    "## Overview",
    "",
    "| Code | Direct | With subcodes | Color | Memo |",
    "| --- | ---: | ---: | --- | --- |"
  ];

  for (const code of sorted) {
    const path = codeParts(code, prefix).join("/");
    const node = nodeByKey.get(codeKey(code, prefix));
    const meta = getCodeMeta(code);
    const colLabel = meta.color ? colorName(meta.color) : "";
    lines.push(
      `| ${path.replace(/\|/g, "\\|")} | ${node?.ownCount ?? 0} | ${node?.totalCount ?? 0} | ${colLabel} | ${meta.memo ? "Yes" : ""} |`
    );
  }

  lines.push("", "## Code definitions and memos", "");
  for (const code of sorted) {
    const meta = getCodeMeta(code);
    const colLabel = meta.color ? ` (${colorName(meta.color)})` : "";
    lines.push(`### ${codePathLabel(code, prefix)}${colLabel}`, "");
    lines.push(meta.memo ? meta.memo : "*No memo.*", "");
  }

  return lines.join("\n").trim() + "\n";
}

export function exportCodebookJSON({ libraryName, prefix, allCodes, codeMetaMap, pinned }) {
  const codes = [...allCodes].sort((a, b) => collator.compare(codeLabel(a, prefix), codeLabel(b, prefix)));
  const meta = {};
  for (const [k, rec] of [...codeMetaMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (rec && !rec.removed && (rec.color || rec.memo)) {
      meta[k] = serializeMeta(rec);
    }
  }
  const data = {
    qdaCodesExport: 1,
    prefix,
    exportedAt: new Date().toISOString(),
    library: libraryName,
    codes,
    meta,
    pinned: [...pinned]
  };
  return JSON.stringify(data, null, "\t") + "\n";
}

export function exportCodebookQDC({ root, getCodeMeta }) {
  const lines = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<CodeBook xmlns="urn:QDA-XML:codebook:1.0" origin="QDA Codes for Zotero">',
    "\t<Codes>"
  ];
  let count = 0;

  function emit(node, depth) {
    const indent = "\t".repeat(depth);
    const meta = getCodeMeta(node.code || node.path);
    let attrs = `guid="${newGUID()}" name="${escapeXML(node.name)}" isCodable="true"`;
    if (meta.color) attrs += ` color="${escapeXML(meta.color.toUpperCase())}"`;
    count++;
    const children = [...node.children.values()];
    if (!meta.memo && !children.length) {
      lines.push(`${indent}<Code ${attrs}/>`);
      return;
    }
    lines.push(`${indent}<Code ${attrs}>`);
    if (meta.memo) {
      lines.push(`${indent}\t<Description>${escapeXML(meta.memo)}</Description>`);
    }
    for (const ch of children) emit(ch, depth + 1);
    lines.push(`${indent}</Code>`);
  }

  for (const child of root.children.values()) emit(child, 2);
  lines.push("\t</Codes>", "</CodeBook>");
  return { xml: lines.join("\r\n") + "\r\n", count };
}

// ---------- Imports ----------

export function parseCodebookJSON(text) {
  const data = JSON.parse(text);
  if (!data || typeof data !== "object" || data.qdaCodesExport !== 1 || !Array.isArray(data.codes)) {
    throw new Error("NOT_QDA_CODEBOOK");
  }
  const filePrefix = typeof data.prefix === "string" ? data.prefix : "";
  const pathOf = (code) => {
    let p = String(code || "").trim();
    if (filePrefix && p.toLowerCase().startsWith(filePrefix.toLowerCase())) {
      p = p.slice(filePrefix.length);
    }
    return p
      .split("/")
      .map((s) => s.trim())
      .filter(Boolean)
      .join("/");
  };

  const meta = data.meta && typeof data.meta === "object" ? data.meta : {};
  const paths = data.codes.filter((c) => typeof c === "string").map(pathOf).filter(Boolean);
  // A file may leave out parent codes and still have their color or memo in meta
  const listed = new Set(paths.map((p) => p.toLowerCase()));
  for (const path of [...paths]) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const parent = parts.slice(0, i).join("/");
      const key = parent.toLowerCase();
      const record = meta[key];
      if (listed.has(key) || !record || record.removed || (!record.color && !record.memo)) continue;
      listed.add(key);
      paths.push(parent);
    }
  }

  const entries = [];
  for (const path of paths) {
    const record = meta[path.toLowerCase()];
    const live = record && typeof record === "object" && !record.removed;
    entries.push({
      path,
      color: live ? normalizeColor(record.color) : null,
      memo: live && typeof record.memo === "string" ? record.memo : ""
    });
  }
  const pinned = Array.isArray(data.pinned)
    ? data.pinned.filter((c) => typeof c === "string").map(pathOf).filter(Boolean)
    : [];
  return { entries, pinned };
}

export function parseCodebookQDC(xmlText) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, "application/xml");
  if (doc.querySelector("parsererror")) {
    throw new Error("INVALID_XML");
  }
  const codesRoot =
    doc.getElementsByTagNameNS("*", "Codes")[0] || doc.getElementsByTagName("Codes")[0];
  if (!codesRoot) {
    throw new Error("MISSING_CODES_ROOT");
  }

  const entries = [];
  function walk(parentEl, prefixParts) {
    for (const el of parentEl.children) {
      if ((el.localName || el.tagName).toLowerCase() !== "code") continue;
      const rawName = (el.getAttribute("name") || "").trim().replace(/\s*\/\s*/g, "-");
      if (!rawName) continue;
      const parts = [...prefixParts, rawName];
      const color = normalizeColor(el.getAttribute("color") || "");
      let memo = "";
      for (const ch of el.children) {
        if ((ch.localName || ch.tagName).toLowerCase() === "description") {
          memo = (ch.textContent || "").trim();
          break;
        }
      }
      entries.push({ path: parts.join("/"), color, memo });
      walk(el, parts);
    }
  }
  walk(codesRoot, []);
  return { entries, pinned: [] };
}

export function downloadTextFile(filename, content, mimeType = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
