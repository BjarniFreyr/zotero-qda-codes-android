# QDA Codes — Android Companion App (PWA)

A mobile-first companion app for **Android** (phones, tablets, and browsers) built to pair with the official **Zotero for Android** app and stay 100% compatible with the desktop **QDA Codes** Zotero plugin (`zotero-qda-codes`).

Because Zotero for Android does not support plugins, this app connects directly to your library through the **Zotero Web API v3** and reads/writes standard Zotero tags starting with `cod:` (e.g. `cod:theme/subtheme`) on native Zotero annotations. Everything you code on Android syncs automatically to Zotero desktop — and vice versa.

> **How it was made:** the author decided what the app should do and tested it on their own devices. The code was written by AI: almost all of it by [Gemini](https://gemini.google.com/), from Google, and a smaller part with [Claude Code](https://claude.com/claude-code), from Anthropic.

## Features

- **Code tab (fast post-reading workflow):** lists your newest annotations with filters for **Uncoded**, **All recent**, **Coded**, and by document. Includes a 1-tap **↻** button on each card to reapply the last code used (mobile equivalent of `Ctrl+Shift+D`) and multi-select batch coding.
- **Hierarchical Code Picker (bottom sheet):** drill-down navigation across `/` levels, accent-insensitive search across all levels, on-the-fly code/subcode creation matching your library's spacing convention (`cod: theme` or `cod:tema`), recent code chips, and tri-state checkboxes (`✓` all, `–` some, empty) with instant UI response and debounced background saving.
- **Codes tab (QDA code tree):** hierarchical tree with unique segment counts (including subcodes), filter box, expand/collapse all, hide empty codes, rename/move/merge codes across your entire library, and forget unused codes from the local codebook. Also pulls all `cod:` tags from your library (`/tags?q=cod:`), so codes stored on a dedicated codebook item/note appear automatically even before they are applied to an annotation.
- **Docs tab (MAXQDA-style activation):** scope by entire library or any collection (with subcollections) and activate individual documents to filter code counts and retrieved segments.
- **Segments tab:** retrieved segments grouped by work (Author, Year, Title), boolean/phrase search (`"exact phrase"`, `-exclude`, `a OR b`) with match highlighting, formatted plain-text copy, and **Create Zotero Note** directly in your library.
- **Full offline mode & JSON backup:** caches your library in IndexedDB, queues offline tag edits and notes in a local outbox, automatically merges version conflicts (`412`) when reconnecting, and supports exporting/importing a JSON backup.
- **Silent auto-sync:** automatically checks for new highlights when you return to the app (ideal in split-screen with Zotero on a tablet) and on a configurable background interval using lightweight `If-Modified-Since-Version` (`304 Not Modified`) checks.
- **Bilingual UI:** English by default, with Portuguese (`Português`) available in **Settings → Language**.
- **Demo mode:** test the full interface immediately without an API key.

## Setting up your Zotero API key

1. Open your Zotero API keys page (`zotero.org/settings/keys/new`).
2. Give the key a name (e.g. `QDA Codes Android`).
3. Under **Personal Library**, enable **Allow library access** and **Allow write access** (and group permissions if you use group libraries).
4. Save and copy the generated key.
5. Paste it on the app's welcome screen. Your key is stored only locally on your device — the app talks directly to `api.zotero.org` with no intermediate server.

## Installing on Android (recommended)

To install as a standalone full-screen app on Android (with home-screen icon and offline Service Worker), host the files over **HTTPS** — for example with free **GitHub Pages**:

1. Push this folder to a GitHub repository.
2. In **Settings → Pages**, enable GitHub Pages from the `main` branch (root folder).
3. Open the published GitHub Pages URL in Chrome on your Android phone or tablet.
4. Tap **⋮ → Install app** (or **Add to Home screen**).

**Tablet tip:** open **Zotero for Android** and **QDA Codes** side-by-side in **split-screen**. Highlight passages in Zotero, tap back into QDA Codes (auto-sync pulls new highlights automatically), and apply codes with one tap.

## Running locally on a PC

With Node.js installed, run inside this folder:

```powershell
node server.js
```

It prints both the local PC address (`http://localhost:8080`) and your local Wi-Fi IP so you can test directly from an Android device on the same network.

## License

[MIT](LICENSE)
