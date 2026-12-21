// Lightweight i18n module — English (default) and Portuguese

export const STRINGS = {
  en: {
    // Header & status
    notConnected: "Not connected",
    syncTitle: "Sync with Zotero",
    settingsTitle: "Settings",
    syncing: "Syncing...",
    offline: "Offline",
    offlinePending: "Offline · {n} pending",
    saving: "Saving…",
    pendingCount: "{n} pending",
    annotationsCount: "{n} annotations",

    // Setup
    setupTitle: "Connect to Zotero",
    setupDesc:
      'This companion app reads and applies code tags (<code>cod:</code>) to your Zotero annotations via the official Web API, staying fully compatible with the desktop <strong>QDA Codes</strong> plugin.',
    apiKeyLabel: "Zotero API Key",
    apiKeyPlaceholder: "Paste your Zotero API key",
    apiKeyHint:
      'Create a key at <a href="https://www.zotero.org/settings/keys/new" target="_blank" rel="noopener">zotero.org/settings/keys/new</a> with <strong>Allow library access</strong> and <strong>Allow write access</strong> enabled. The key is stored only on this device.',
    connectAndSync: "Connect and sync",
    verifyingKey: "Verifying key...",
    tryDemo: "Try demo mode",
    enterApiKey: "Please enter your Zotero API key.",
    invalidKey: "Could not validate the API key.",
    demoActivated: "Demo mode enabled",
    demoName: "Demo",
    demoLibraryName: "Demo Library",

    // Selection bar
    clearSelection: "Clear selection",
    oneSelected: "1 selected",
    manySelected: "{n} selected",
    repeatLastTitle: "Apply last code",
    codeBtn: "Code…",
    copyBtn: "Copy",
    noteBtn: "Note",

    // Tabs
    tabInbox: "Code",
    tabCodes: "Codes",
    tabDocs: "Docs",
    tabSegments: "Segments",

    // Inbox
    filterUncoded: "Uncoded",
    filterRecent: "All recent",
    filterCoded: "Coded",
    allDocs: "All documents ({n})",
    allDocsSimple: "All documents",
    docUncodedSuffix: "{n} uncoded",
    selectBtn: "Select",
    lastCodeLabel: "Last code:",
    repeatHint: "Tap ↻ on any card",
    emptyUncoded: "No uncoded annotations in this filter. All coded!",
    emptyAnnotations: "No annotations found.",
    loadMore: "Load more ({n} remaining)",
    annotationNoText: "({type} without text)",
    codesBtn: "Codes…",
    addCodeBtn: "+ Code",
    appliedToast: "Applied: {code}",
    applyCodeTitle: "Apply {code}",

    // Code tree
    filterCodeTree: "Filter code tree…",
    newBtn: "+ New",
    expandBtn: "Expand",
    collapseBtn: "Collapse",
    hideEmpty: "Hide empty",
    forgetUnused: "Forget {n} unused",
    oneCodeSelected: "1 code selected",
    manyCodesSelected: "{n} codes selected",
    viewSegments: "View segments",
    clearBtn: "Clear",
    emptyCodes:
      'No codes with prefix <code>{prefix}</code> yet. Tap <strong>+ New</strong> or code an annotation.',
    emptyCodesFilter: "No codes match the current filter.",
    renameMoveTitle: "Rename or move code",
    renameMoveDesc:
      'Current: {path}. Use "/" to move to another level (e.g. theme/subtheme). Subcodes move along with it.',
    newCodeTitle: "New code in codebook",
    newCodeDesc: 'Use / to create subcodes (e.g. methodology/interviews).',
    codeCreated: "Code created: {code}",
    forgetConfirm: "Remove {n} unused code(s) from the local codebook?",
    unusedRemoved: "Unused codes removed from codebook.",

    // Docs
    scopeEntireLibrary: "Scope: Entire library",
    filterDocs: "Filter documents…",
    allBtn: "All",
    noneBtn: "None",
    docsActiveHint: "{n} active document(s) filtering codes and segments.",
    docsDefaultHint:
      "Tap documents to activate them (MAXQDA style). With none active, all documents are included.",
    emptyDocs: "No documents with annotations in this scope.",
    noAuthorYear: "No author/year",
    codedShort: "coded",
    totalShort: "total",

    // Segments
    searchSegmentsPlaceholder: 'Search text, "exact phrase", -exclude, a OR b…',
    includeSubcodes: "Include subcodes",
    oneSegment: "1 segment",
    manySegments: "{n} segments",
    createNoteBtn: "Create note",
    activeDocsChip: "{n} active doc(s) ✕",
    emptySegments: "No segments match the current filters.",
    noSegmentsListed: "No segments listed.",
    copiedSegments: "Copied {n} segment(s)!",

    // Code picker
    pickerTitleOne: "Code annotation",
    pickerTitleMany: "Code {n} annotations",
    pickerSubtitle: "Tap to apply/remove — instant response",
    doneBtn: "Done",
    pickerSearchPlaceholder: "Search or create code (use / for subcodes)…",
    pickerRoot: "Root",
    pickerItself: "{name} (itself)",
    pickerSubcodes: "Subcodes ›",
    pickerCreate: '+ Create code "{code}" and apply',
    pickerEmpty: 'Type above to create your first code (e.g. <code>theme/subtheme</code>).',
    toggleCodeTitle: "Apply / remove this code",

    // Settings
    languageLabel: "Language",
    activeLibraryLabel: "Active library",
    readOnlySuffix: " (read-only)",
    autoSyncLabel: "Auto-sync",
    autoSync5: "Every 5 seconds + on return to app",
    autoSync15: "Every 15 seconds + on return to app",
    autoSync20: "Every 20 seconds + on return to app",
    autoSync30: "Every 30 seconds + on return to app",
    autoSync60: "Every 1 minute + on return to app",
    autoSync0: "Off (manual only)",
    autoSyncHint:
      'Uses lightweight checks (<code>304 Not Modified</code>) with minimal data usage when nothing changed.',
    prefixLabel: "Code prefix",
    prefixHint:
      'Default <code>cod:</code> — same as the desktop plugin. Changing the prefix does not rename existing tags.',
    themeLabel: "Theme",
    themeAuto: "Auto (system)",
    themeLight: "Light",
    themeDark: "Dark",
    offlineBackupLabel: "Offline mode & backup",
    exportBackup: "Export JSON backup",
    importBackup: "Import backup",
    accountCacheLabel: "Account & cache",
    fullResync: "Resync everything",
    disconnectAccount: "Disconnect account",
    syncInfoLine: 'App v7 · "{prefix}" tags in library: {tags} · Last sync: {last} · Pending: {pending}',
    syncCodebookNoteLabel: "Sync codebook note (unused codes, colors & memos)",
    syncCodebookNoteHint: "Keeps the same “QDA Codes — Codebook” note synced with the desktop plugin.",
    never: "never",

    // Block 1 (v7): Sorting, filters, boolean, comments, memos, pinned, in-vivo, CRUD
    sortDocPage: "Sort: Document & page",
    sortNewest: "Sort: Newest first",
    sortOldest: "Sort: Oldest first",
    sortColor: "Sort: Highlight color",
    typeAll: "All types",
    typeHighlight: "Highlight",
    typeUnderline: "Underline",
    typeNote: "Note",
    typeImage: "Image",
    boolOr: "Any (OR)",
    boolAnd: "All (AND)",
    saveBtn: "Save",
    editBtn: "Edit",
    addMemoBtn: "+ Add memo",
    noMemoYet: "No memo for this code yet.",
    editCommentBtn: "✎ Comment",
    addCommentBtn: "+ Comment",
    commentPlaceholder: "Analytical note or comment on this passage…",
    commentSaved: "Comment saved",
    commentSavedOffline: "Comment saved offline (will sync when online)",
    inVivoBtn: "In-vivo",
    inVivoApplied: 'In-vivo code applied: "{name}"',
    codeColorLabel: "Color",
    applyColorSubcodes: "Apply color to subcodes",
    codeMemoLabel: "Memo / definition",
    codeMemoPlaceholder: "Definition, inclusion/exclusion criteria, analytical notes…",
    codeMetaTitle: "Memo & color: {path}",
    codeMetaSaved: "Code memo & color saved",
    actionPin: "★ Pin for quick coding",
    actionUnpin: "☆ Unpin",
    actionMemoColor: "🎨 Memo & color…",
    actionNewSubcode: "+ New subcode…",
    actionRenameMove: "✎ Rename / move…",
    actionMergeInto: "⇄ Merge into…",
    actionExclude: "− Exclude from query (NOT)",
    actionStopExclude: "+ Stop excluding",
    actionDeleteCode: "🗑 Delete code…",
    pinnedToast: "Pinned {path} (slot {slot})",
    unpinnedToast: "Unpinned {path}",
    maxPinnedToast: "You can pin up to 9 codes per library.",
    newSubcodeTitle: "New subcode under {path}",
    mergeTitle: "Merge code",
    mergeDesc: 'Type the full path of an existing code to merge "{path}" (and its subcodes) into:',
    mergeTargetNotFound: 'Target code "{path}" does not exist.',
    mergeSameCode: "Cannot merge a code into itself or its own subcode.",
    mergeConfirmCount: 'Merge "{src}" into "{dst}"? This will update {n} annotation(s).',
    mergedToast: 'Merged "{src}" into "{dst}" ({n} annotations)',
    deleteCodeConfirm: 'Delete "{path}"{sub}? This removes it from {n} annotation(s) and the codebook. Cannot be undone.',
    deleteSubcodesPart: " and {m} subcode(s)",
    deletedCodeToast: 'Deleted "{path}" ({n} annotations updated)',
    excludedSummary: "NOT {list}",

    // Modals & toasts
    cancelBtn: "Cancel",
    confirmBtn: "Confirm",
    demoNoSync: "Demo mode: changes are saved locally.",
    offlineUsingCache: "You are offline. Using local cache.",
    offlineQueueMsg: "Offline: {n} change(s) queued locally.",
    offlineModeActive: "Offline mode active — changes will be saved locally.",
    backOnline: "Connection restored — syncing…",
    offlineStatusTap: "No internet. Pending changes will sync once back online.",
    resyncing: "Resyncing library...",
    syncingZotero: "Syncing with Zotero...",
    syncedToast: "Synced ({anns} annotations · {codes} codes)",
    oneAnnUpdated: "1 annotation updated from Zotero",
    manyAnnsUpdated: "{n} annotations updated from Zotero",
    syncFailed: "Failed to sync with Zotero.",
    flushedToast: "Sent {n} change(s) to Zotero!",
    flushDeferred: "No connection right now — changes saved to offline queue.",
    readOnlyLibrary: "This library is read-only with the current API key.",
    noChangesNeeded: "No changes needed.",
    mergeConfirm: "Target code already exists ({list}). Merge the codes?",
    renamedOnline: "Renamed to {path} ({n} annotations)",
    renamedOffline: "Renamed offline ({n} annotations queued)",
    noSegmentsNote: "No segments to create a note.",
    demoNoteCreated: 'Demo mode: note "{title}" prepared (text copied).',
    offlineNoteQueued: 'Offline: note "{title}" queued to send when reconnected.',
    creatingNote: "Creating note in Zotero...",
    noteCreated: 'Note "{title}" created in Zotero!',
    noteQueuedError: "No connection — note saved to offline queue.",
    backupExported: "JSON backup exported!",
    invalidBackup: "File is not a valid QDA Codes backup.",
    backupImported: "Backup imported successfully!",
    backupImportFailed: "Failed to import backup.",
    autoSyncSet: "Auto-sync: every {n}s",
    autoSyncOff: "Auto-sync turned off",
    prefixChanged: 'Prefix changed to "{prefix}"',
    disconnectConfirm: "Disconnect this Zotero account from this device?"
  },

  pt: {
    // Header & status
    notConnected: "Não conectado",
    syncTitle: "Sincronizar com Zotero",
    settingsTitle: "Configurações",
    syncing: "Sincronizando...",
    offline: "Offline",
    offlinePending: "Offline · {n} pend.",
    saving: "Salvando…",
    pendingCount: "{n} pend.",
    annotationsCount: "{n} anotações",

    // Setup
    setupTitle: "Conectar ao Zotero",
    setupDesc:
      'Este app companheiro lê e aplica tags de código (<code>cod:</code>) nas suas anotações do Zotero pela API oficial, mantendo compatibilidade total com o plugin <strong>QDA Codes</strong> de desktop.',
    apiKeyLabel: "Zotero API Key",
    apiKeyPlaceholder: "Cole sua chave da API do Zotero",
    apiKeyHint:
      'Gere uma chave em <a href="https://www.zotero.org/settings/keys/new" target="_blank" rel="noopener">zotero.org/settings/keys/new</a> marcando <strong>Allow library access</strong> e <strong>Allow write access</strong>. A chave fica salva apenas neste aparelho.',
    connectAndSync: "Conectar e sincronizar",
    verifyingKey: "Verificando chave...",
    tryDemo: "Testar no modo demonstração",
    enterApiKey: "Informe sua Zotero API Key.",
    invalidKey: "Não foi possível validar a API Key.",
    demoActivated: "Modo demonstração ativado",
    demoName: "Demonstração",
    demoLibraryName: "Biblioteca de Demonstração",

    // Selection bar
    clearSelection: "Limpar seleção",
    oneSelected: "1 selecionada",
    manySelected: "{n} selecionadas",
    repeatLastTitle: "Aplicar último código",
    codeBtn: "Codificar…",
    copyBtn: "Copiar",
    noteBtn: "Nota",

    // Tabs
    tabInbox: "Codificar",
    tabCodes: "Códigos",
    tabDocs: "Docs",
    tabSegments: "Segmentos",

    // Inbox
    filterUncoded: "Sem código",
    filterRecent: "Todas recentes",
    filterCoded: "Já codificadas",
    allDocs: "Todos os documentos ({n})",
    allDocsSimple: "Todos os documentos",
    docUncodedSuffix: "{n} sem cód.",
    selectBtn: "Selecionar",
    lastCodeLabel: "Último código:",
    repeatHint: "Toque em ↻ em qualquer cartão",
    emptyUncoded: "Nenhuma anotação sem código neste filtro. Tudo codificado!",
    emptyAnnotations: "Nenhuma anotação encontrada.",
    loadMore: "Carregar mais ({n} restantes)",
    annotationNoText: "({type} sem texto)",
    codesBtn: "Códigos…",
    addCodeBtn: "+ Codificar",
    appliedToast: "Aplicado: {code}",
    applyCodeTitle: "Aplicar {code}",

    // Code tree
    filterCodeTree: "Filtrar árvore de códigos…",
    newBtn: "+ Novo",
    expandBtn: "Expandir",
    collapseBtn: "Recolher",
    hideEmpty: "Ocultar vazios",
    forgetUnused: "Esquecer {n} sem uso",
    oneCodeSelected: "1 código selecionado",
    manyCodesSelected: "{n} códigos selecionados",
    viewSegments: "Ver segmentos",
    clearBtn: "Limpar",
    emptyCodes:
      'Nenhum código com prefixo <code>{prefix}</code> ainda. Toque em <strong>+ Novo</strong> ou codifique uma anotação.',
    emptyCodesFilter: "Nenhum código corresponde ao filtro atual.",
    renameMoveTitle: "Renomear ou mover código",
    renameMoveDesc:
      'Atual: {path}. Use "/" para mover de nível (ex.: tema/subtema). Subcódigos acompanham a mudança.',
    newCodeTitle: "Novo código no codebook",
    newCodeDesc: 'Use / para criar subcódigos (ex.: metodologia/entrevistas).',
    codeCreated: "Código criado: {code}",
    forgetConfirm: "Remover {n} código(s) sem segmentos do codebook local?",
    unusedRemoved: "Códigos sem uso removidos do codebook.",

    // Docs
    scopeEntireLibrary: "Escopo: Toda a biblioteca",
    filterDocs: "Filtrar documentos…",
    allBtn: "Todos",
    noneBtn: "Nenhum",
    docsActiveHint: "{n} documento(s) ativo(s) filtrando códigos e segmentos.",
    docsDefaultHint:
      "Toque em documentos para ativá-los (estilo MAXQDA). Sem nenhum ativo, todos entram na contagem.",
    emptyDocs: "Nenhum documento com anotações neste escopo.",
    noAuthorYear: "Sem autor/ano",
    codedShort: "cod.",
    totalShort: "total",

    // Segments
    searchSegmentsPlaceholder: 'Buscar texto, "frase exata", -excluir, a OR b…',
    includeSubcodes: "Incluir subcódigos",
    oneSegment: "1 segmento",
    manySegments: "{n} segmentos",
    createNoteBtn: "Criar nota",
    activeDocsChip: "{n} doc(s) ativo(s) ✕",
    emptySegments: "Nenhum segmento encontrado com os filtros atuais.",
    noSegmentsListed: "Nenhum segmento listado.",
    copiedSegments: "{n} segmento(s) copiado(s)!",

    // Code picker
    pickerTitleOne: "Codificar anotação",
    pickerTitleMany: "Codificar {n} anotações",
    pickerSubtitle: "Toque para aplicar/remover — resposta imediata",
    doneBtn: "Concluir",
    pickerSearchPlaceholder: "Buscar ou criar código (use / para subcódigos)…",
    pickerRoot: "Raiz",
    pickerItself: "{name} (o próprio)",
    pickerSubcodes: "Subcódigos ›",
    pickerCreate: '+ Criar código "{code}" e aplicar',
    pickerEmpty: 'Digite acima para criar seu primeiro código (ex.: <code>tema/subtema</code>).',
    toggleCodeTitle: "Aplicar / remover este código",

    // Settings
    languageLabel: "Idioma",
    activeLibraryLabel: "Biblioteca ativa",
    readOnlySuffix: " (somente leitura)",
    autoSyncLabel: "Sincronização automática",
    autoSync5: "A cada 5 segundos + ao voltar para o app",
    autoSync15: "A cada 15 segundos + ao voltar para o app",
    autoSync20: "A cada 20 segundos + ao voltar para o app",
    autoSync30: "A cada 30 segundos + ao voltar para o app",
    autoSync60: "A cada 1 minuto + ao voltar para o app",
    autoSync0: "Desligada (apenas manual)",
    autoSyncHint:
      'Usa checagem leve (<code>304 Not Modified</code>) — quase sem gasto de dados quando nada mudou.',
    prefixLabel: "Prefixo dos códigos",
    prefixHint:
      'Padrão <code>cod:</code> — igual ao plugin de desktop. Alterar o prefixo não renomeia tags existentes.',
    themeLabel: "Tema",
    themeAuto: "Automático (sistema)",
    themeLight: "Claro",
    themeDark: "Escuro",
    offlineBackupLabel: "Modo offline e backup",
    exportBackup: "Exportar backup JSON",
    importBackup: "Importar backup",
    accountCacheLabel: "Conta e cache",
    fullResync: "Ressincronizar tudo",
    disconnectAccount: "Desconectar conta",
    syncInfoLine: 'App v7 · Tags "{prefix}" na biblioteca: {tags} · Último sync: {last} · Pendências: {pending}',
    syncCodebookNoteLabel: "Sincronizar nota de codebook (códigos sem uso, cores e memos)",
    syncCodebookNoteHint: "Mantém a mesma nota “QDA Codes — Codebook” sincronizada com o plugin de desktop.",
    never: "nunca",

    // Block 1 (v7): Ordenação, filtros, booleanos, comentários, memos, fixados, in-vivo, CRUD
    sortDocPage: "Ordenar: Documento e página",
    sortNewest: "Ordenar: Mais recentes",
    sortOldest: "Ordenar: Mais antigas",
    sortColor: "Ordenar: Cor do destaque",
    typeAll: "Todos os tipos",
    typeHighlight: "Destaque",
    typeUnderline: "Sublinhado",
    typeNote: "Nota",
    typeImage: "Imagem",
    boolOr: "Qualquer (OR)",
    boolAnd: "Todos (AND)",
    saveBtn: "Salvar",
    editBtn: "Editar",
    addMemoBtn: "+ Adicionar memo",
    noMemoYet: "Nenhum memo para este código ainda.",
    editCommentBtn: "✎ Comentário",
    addCommentBtn: "+ Comentário",
    commentPlaceholder: "Nota analítica ou comentário sobre este trecho…",
    commentSaved: "Comentário salvo",
    commentSavedOffline: "Comentário salvo offline (será sincronizado ao reconectar)",
    inVivoBtn: "In-vivo",
    inVivoApplied: 'Código in-vivo aplicado: "{name}"',
    codeColorLabel: "Cor",
    applyColorSubcodes: "Aplicar cor aos subcódigos",
    codeMemoLabel: "Memo / definição",
    codeMemoPlaceholder: "Definição, critérios de inclusão/exclusão, notas analíticas…",
    codeMetaTitle: "Memo e cor: {path}",
    codeMetaSaved: "Memo e cor do código salvos",
    actionPin: "★ Fixar para codificação rápida",
    actionUnpin: "☆ Desafixar",
    actionMemoColor: "🎨 Memo e cor…",
    actionNewSubcode: "+ Novo subcódigo…",
    actionRenameMove: "✎ Renomear / mover…",
    actionMergeInto: "⇄ Mesclar em…",
    actionExclude: "− Excluir da consulta (NOT)",
    actionStopExclude: "+ Parar de excluir",
    actionDeleteCode: "🗑 Excluir código…",
    pinnedToast: "Fixado {path} (posição {slot})",
    unpinnedToast: "Desafixado {path}",
    maxPinnedToast: "Você pode fixar até 9 códigos por biblioteca.",
    newSubcodeTitle: "Novo subcódigo em {path}",
    mergeTitle: "Mesclar código",
    mergeDesc: 'Digite o caminho completo de um código existente para mesclar "{path}" (e seus subcódigos):',
    mergeTargetNotFound: 'O código de destino "{path}" não existe.',
    mergeSameCode: "Não é possível mesclar um código nele mesmo ou em seu subcódigo.",
    mergeConfirmCount: 'Mesclar "{src}" em "{dst}"? Isso atualizará {n} anotação(ões).',
    mergedToast: 'Mesclado "{src}" em "{dst}" ({n} anotações)',
    deleteCodeConfirm: 'Excluir "{path}"{sub}? Remove de {n} anotação(ões) e do codebook. Não pode ser desfeito.',
    deleteSubcodesPart: " e {m} subcódigo(s)",
    deletedCodeToast: 'Excluído "{path}" ({n} anotações atualizadas)',
    excludedSummary: "NOT {list}",

    // Modals & toasts
    cancelBtn: "Cancelar",
    confirmBtn: "Confirmar",
    demoNoSync: "Modo demonstração: alterações ficam salvas localmente.",
    offlineUsingCache: "Você está offline. Usando cache local.",
    offlineQueueMsg: "Sem internet: {n} alteração(ões) salva(s) na fila offline.",
    offlineModeActive: "Modo offline ativo — suas alterações serão salvas localmente.",
    backOnline: "Conexão restabelecida — sincronizando…",
    offlineStatusTap: "Sem internet. As alterações pendentes serão enviadas assim que reconectar.",
    resyncing: "Ressincronizando biblioteca...",
    syncingZotero: "Sincronizando com Zotero...",
    syncedToast: "Sincronizado ({anns} anotações · {codes} códigos)",
    oneAnnUpdated: "1 anotação atualizada do Zotero",
    manyAnnsUpdated: "{n} anotações atualizadas do Zotero",
    syncFailed: "Falha ao sincronizar com o Zotero.",
    flushedToast: "{n} alteração(ões) enviada(s) ao Zotero!",
    flushDeferred: "Sem conexão no momento — alterações salvas na fila offline.",
    readOnlyLibrary: "Esta biblioteca é somente leitura com a API Key atual.",
    noChangesNeeded: "Nenhuma alteração necessária.",
    mergeConfirm: "O código de destino já existe ({list}). Deseja fundir os códigos?",
    renamedOnline: "Renomeado para {path} ({n} anotações)",
    renamedOffline: "Renomeado offline ({n} anotações na fila)",
    noSegmentsNote: "Nenhum segmento para criar nota.",
    demoNoteCreated: 'Modo demo: nota "{title}" preparada (texto copiado).',
    offlineNoteQueued: 'Offline: nota "{title}" salva na fila para enviar ao reconectar.',
    creatingNote: "Criando nota no Zotero...",
    noteCreated: 'Nota "{title}" criada no Zotero!',
    noteQueuedError: "Sem conexão — nota salva na fila offline para enviar depois.",
    backupExported: "Backup JSON exportado!",
    invalidBackup: "Arquivo não é um backup válido do QDA Codes.",
    backupImported: "Backup importado com sucesso!",
    backupImportFailed: "Falha ao importar backup.",
    autoSyncSet: "Sincronização automática: a cada {n}s",
    autoSyncOff: "Sincronização automática desligada",
    prefixChanged: 'Prefixo alterado para "{prefix}"',
    disconnectConfirm: "Desconectar esta conta Zotero deste aparelho?"
  }
};

let currentLang = "en";

export function setLanguage(lang) {
  currentLang = lang === "pt" ? "pt" : "en";
  document.documentElement.lang = currentLang === "pt" ? "pt-BR" : "en";
}

export function getLanguage() {
  return currentLang;
}

export function t(key, vars = null) {
  const dict = STRINGS[currentLang] || STRINGS.en;
  let str = dict[key] ?? STRINGS.en[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      str = str.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
    }
  }
  return str;
}

export function applyDomTranslations() {
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-html]").forEach((el) => {
    el.innerHTML = t(el.dataset.i18nHtml);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
  document.querySelectorAll("[data-i18n-title]").forEach((el) => {
    el.title = t(el.dataset.i18nTitle);
  });
}
