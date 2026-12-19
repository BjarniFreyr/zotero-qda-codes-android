# QDA Codes — Companion App para Android (PWA)

Aplicativo companheiro para **Android** (e navegador) inspirado no plugin **QDA Codes** de desktop (`plugin_zotero`), projetado para trabalhar junto com o app oficial do **Zotero para Android**.

Como o Zotero para Android não aceita plugins, este app interage diretamente com a sua biblioteca pela **Zotero Web API v3**, lendo e aplicando exatamente as mesmas tags de código (`cod:tema/subtema`) nas anotações nativas do Zotero. Tudo o que você codificar aqui aparece automaticamente no Zotero do PC (e vice-versa).

## Recursos implementados

- **Aba Codificar (fluxo rápido pós-leitura):** lista as anotações mais recentes e filtra por **Sem código**, **Todas recentes** ou **Já codificadas**, além de filtrar por documento. Inclui botão **↻** em cada cartão para reaplicar o último código com um toque (equivalente móvel ao `Ctrl+Shift+D`) e seleção múltipla para codificação em lote.
- **Seletor Hierárquico de Códigos (Bottom Sheet):** navegação por níveis (`/`), busca sem acentos em todos os níveis, criação imediata de novos códigos/subcódigos respeitando a convenção de espaço da sua biblioteca (`cod: tema` ou `cod:tema`), chips de códigos recentes e marcação tri-estado (`✓` todos, `–` alguns, vazio).
- **Aba Códigos (Árvore QDA):** árvore hierárquica com contagem única de segmentos (incluindo subcódigos), filtro, expandir/recolher, ocultar vazios, renomear/mover/fundir códigos em toda a biblioteca e esquecer códigos sem uso do codebook.
- **Aba Docs (Ativação estilo MAXQDA):** escopo por biblioteca inteira ou coleção (com subcoleções) e ativação individual de documentos filtrando a árvore de códigos e os segmentos.
- **Aba Segmentos:** recuperação de segmentos agrupados por obra (Autor, Ano, Título), busca booleana compatível com o plugin de desktop (`"frase exata"`, `-excluir`, `a OR b`) com destaque dos termos, cópia formatada em texto e criação de **Nota no Zotero**.
- **Cache local e sync incremental:** armazena a biblioteca no IndexedDB do aparelho e sincroniza apenas o que mudou (`since=<versão>`).
- **Modo Demonstração:** permite testar toda a interface antes mesmo de gerar uma API Key.

## Como configurar sua API Key do Zotero

1. Acesse a página de criação de chaves na sua conta Zotero (`zotero.org/settings/keys/new`).
2. Dê um nome (ex.: `QDA Codes Android`).
3. Em **Personal Library**, marque **Allow library access** e **Allow write access** (se usar grupos, marque também em *Default Group Permissions*).
4. Salve e copie a chave gerada.
5. Cole a chave na tela inicial do app. Ela fica salva apenas localmente no seu aparelho (o app conversa direto com `api.zotero.org`, sem servidor intermediário).

## Como testar agora (PC e Android na mesma rede Wi-Fi)

No PowerShell, dentro desta pasta:

```powershell
.\serve.ps1
```

O script exibirá o endereço local na porta `8080` para abrir diretamente no Chrome do seu celular ou tablet Android.

## Como instalar como aplicativo na tela inicial do Android (recomendado)

Para o Chrome no Android liberar a opção **Instalar aplicativo** (tela cheia, ícone próprio e cache offline completo via Service Worker), o app precisa ser servido em **HTTPS**. O jeito mais simples e gratuito:

1. Crie um repositório no GitHub e envie os arquivos desta pasta.
2. Em **Settings → Pages**, ative o GitHub Pages na branch `main` (pasta raiz).
3. Abra o endereço publicado do GitHub Pages no Chrome do Android.
4. Toque no menu `⋮` → **Adicionar à tela inicial** / **Instalar aplicativo**.

Dica de uso em tablet Android: abra o **Zotero para Android** e o **QDA Codes** em **tela dividida**. Destaque no Zotero, toque no botão de sincronizar (↻) no QDA Codes e aplique os códigos na aba **Codificar**.
