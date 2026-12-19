// Realistic demo library so the user can test every QDA feature immediately

export function createDemoLibrary() {
  const now = new Date().toISOString();
  return {
    libraryKey: "demo/local",
    lastVersion: 1,
    lastSyncAt: now,
    collections: [
      { key: "COL_LIT", data: { key: "COL_LIT", name: "Revisão de Literatura", parentCollection: false } },
      { key: "COL_MET", data: { key: "COL_MET", name: "Metodologia Qualitativa", parentCollection: "COL_LIT" } },
      { key: "COL_EMP", data: { key: "COL_EMP", name: "Estudos Empíricos", parentCollection: false } }
    ],
    works: [
      {
        key: "WORK_1",
        meta: { creatorSummary: "Bardin", parsedDate: "2016" },
        data: {
          key: "WORK_1",
          itemType: "book",
          title: "Análise de Conteúdo",
          date: "2016",
          collections: ["COL_MET"]
        }
      },
      {
        key: "WORK_2",
        meta: { creatorSummary: "Saldaña", parsedDate: "2021" },
        data: {
          key: "WORK_2",
          itemType: "book",
          title: "The Coding Manual for Qualitative Researchers",
          date: "2021",
          collections: ["COL_MET"]
        }
      },
      {
        key: "WORK_3",
        meta: { creatorSummary: "Silva & Oliveira", parsedDate: "2024" },
        data: {
          key: "WORK_3",
          itemType: "journalArticle",
          title: "Fluxos móveis de leitura acadêmica e anotação digital",
          date: "2024",
          collections: ["COL_EMP"]
        }
      }
    ],
    attachments: [
      { key: "ATT_1", data: { key: "ATT_1", itemType: "attachment", parentItem: "WORK_1", title: "Bardin_2016.pdf" } },
      { key: "ATT_2", data: { key: "ATT_2", itemType: "attachment", parentItem: "WORK_2", title: "Saldana_2021.pdf" } },
      { key: "ATT_3", data: { key: "ATT_3", itemType: "attachment", parentItem: "WORK_3", title: "Silva_Oliveira_2024.pdf" } }
    ],
    annotations: [
      {
        key: "ANN_1",
        version: 1,
        data: {
          key: "ANN_1",
          itemType: "annotation",
          parentItem: "ATT_3",
          annotationType: "highlight",
          annotationColor: "#ffd400",
          annotationPageLabel: "14",
          annotationText: "Pesquisadores que leem em tablets relatam maior frequência de destaques, mas adiam a categorização para o desktop por falta de ferramentas móveis de codificação.",
          annotationComment: "Ponto central sobre leitura em tablet vs. codificação posterior.",
          dateAdded: "2026-12-19T14:20:00Z",
          dateModified: "2026-12-19T14:20:00Z",
          tags: []
        }
      },
      {
        key: "ANN_2",
        version: 1,
        data: {
          key: "ANN_2",
          itemType: "annotation",
          parentItem: "ATT_3",
          annotationType: "highlight",
          annotationColor: "#5fb236",
          annotationPageLabel: "19",
          annotationText: "A separação temporal entre leitura exploratória e codificação axial pode até melhorar a consistência do livro de códigos.",
          annotationComment: "",
          dateAdded: "2026-12-19T14:10:00Z",
          dateModified: "2026-12-19T14:10:00Z",
          tags: []
        }
      },
      {
        key: "ANN_3",
        version: 1,
        data: {
          key: "ANN_3",
          itemType: "annotation",
          parentItem: "ATT_1",
          annotationType: "highlight",
          annotationColor: "#2ea8e5",
          annotationPageLabel: "103",
          annotationText: "A codificação corresponde a uma transformação — efetuada segundo regras precisas — dos dados brutos do texto, permitindo atingir uma representação do conteúdo.",
          annotationComment: "Definição clássica de codificação para o capítulo metodológico.",
          dateAdded: "2026-12-18T18:00:00Z",
          dateModified: "2026-12-18T18:00:00Z",
          tags: [{ tag: "cod:metodologia/codificacao" }, { tag: "cod:conceitos/definicao" }]
        }
      },
      {
        key: "ANN_4",
        version: 1,
        data: {
          key: "ANN_4",
          itemType: "annotation",
          parentItem: "ATT_2",
          annotationType: "highlight",
          annotationColor: "#ffd400",
          annotationPageLabel: "4",
          annotationText: "A code in qualitative inquiry is most often a word or short phrase that symbolically assigns a summative, salient, essence-capturing attribute.",
          annotationComment: "Comparar com Bardin.",
          dateAdded: "2026-12-18T16:30:00Z",
          dateModified: "2026-12-18T16:30:00Z",
          tags: [{ tag: "cod:metodologia/codificacao" }, { tag: "cod:metodologia/primeiro-ciclo" }]
        }
      },
      {
        key: "ANN_5",
        version: 1,
        data: {
          key: "ANN_5",
          itemType: "annotation",
          parentItem: "ATT_2",
          annotationType: "highlight",
          annotationColor: "#ff6666",
          annotationPageLabel: "212",
          annotationText: "Maintaining a codebook with operational definitions prevents code drift during multi-month qualitative projects.",
          annotationComment: "Justificativa para manter códigos mesmo quando temporariamente sem uso.",
          dateAdded: "2026-12-17T11:00:00Z",
          dateModified: "2026-12-17T11:00:00Z",
          tags: [{ tag: "cod:metodologia/codebook" }]
        }
      }
    ]
  };
}
