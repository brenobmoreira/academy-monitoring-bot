/**
 * Shape quick guides: eight short just-in-time explanations, opened from a "?" next to the thing
 * they explain or from the account menu. Classic browser script exposing global ShapeGuides.
 * Static text only (works offline), built with the app's safe DOM helper, shown in the app sheet
 * (which owns role="dialog", Escape, backdrop and returning focus to the opener).
 */
(function (root) {
  'use strict';

  // `rows` is an optional [term, explanation] scale; `text` is the paragraphs around it.
  var TOPICS = [
    {
      id: 'rir',
      title: 'RIR (proximidade da falha)',
      summary: 'Quantas repetições ainda sobravam na série.',
      text: ['RIR é o número de repetições que você ainda faria com boa técnica quando parou a série.'],
      rows: [
        ['RIR 0', 'Falha: não sairia mais nenhuma. Use pouco, de preferência em máquinas e isoladores.'],
        ['RIR 1–2', 'Zona ideal de hipertrofia: perto da falha, com a técnica inteira.'],
        ['RIR 3+', 'Reserva: aprender o movimento, aquecer ou aliviar uma semana pesada.'],
      ],
      tip: 'Não precisa acertar na mosca. A estimativa melhora com a prática.',
    },
    {
      id: 'progression',
      title: 'Dupla progressão (sugestão de carga)',
      summary: 'Primeiro as repetições, depois o peso.',
      text: [
        'O Shape compara a primeira série de trabalho com a faixa de repetições e o RIR da ficha. Em treinos importados, usa a série de trabalho mais pesada. Aquecimentos e drop sets ficam fora.',
        'Se a faixa é de 8 a 12, uma série de 40 kg × 10 pode render uma sugestão de 40 kg × 11. Ao chegar a 12 em duas sessões com o esforço previsto, a sugestão com barra pode passar para 42,5 kg × 8.',
      ],
      rows: [
        ['Barra', '+2,5 kg'],
        ['Halter', '+2 kg (+1 kg abaixo de 10 kg)'],
        ['Máquina e polia', '+5 kg'],
        ['Peso corporal e elástico', 'Só repetições'],
      ],
      tip: 'A sugestão é um convite. Se o dia não estiver bom ou houver dor, não suba.',
    },
    {
      id: 'volume',
      title: 'Volume semanal e mapa muscular',
      summary: 'Quantas séries cada músculo recebeu em 7 dias.',
      text: [
        'Volume é a soma das séries de trabalho por músculo na semana. Uma faixa prática é de 10 a 20 séries. Quem está começando evolui com menos.',
        'O músculo principal do exercício conta 1 série.',
      ],
      // Shown only where the backend really counts it (see ctx.countsSecondary).
      secondaryText: 'Os músculos secundários contam 0,5, porque trabalham, mas recebem menos estímulo. No supino: peito 1, tríceps 0,5.',
      tip: 'Use o mapa para achar o músculo esquecido, não para pintar tudo no máximo.',
    },
    {
      id: 'warmup_feeder',
      title: 'Aquecimento, feeder e série de trabalho',
      summary: 'Três tipos de série, só uma conta no volume.',
      rows: [
        ['Aquecimento', 'Leve e folgado. Prepara as articulações e o movimento.'],
        ['Feeder', 'Perto da carga de trabalho, com poucas reps. Um ensaio que não cansa.'],
        ['Trabalho', 'A série que vale: esforço alto, em geral de RIR 0 a 3.'],
      ],
      text: ['Só as séries de trabalho entram no volume, porque são elas que dão estímulo suficiente. Aquecimento e feeder ficam registrados à parte.'],
    },
    {
      id: 'rest',
      title: 'Descanso entre séries',
      summary: 'Descansar bem mantém carga e repetições.',
      rows: [
        ['2–3 min', 'Compostos pesados: agachamento, supino, terra, remada.'],
        ['60–90 s', 'Isoladores: rosca, tríceps na polia, elevação lateral.'],
      ],
      text: ['Ao confirmar uma série, o cronômetro começa sozinho. Você não precisa contar e a performance das próximas séries se mantém.'],
      tip: 'Se ainda estiver ofegante, esperar mais um pouco vale a pena.',
    },
    {
      id: 'nutrition',
      title: 'Proteína, calorias e fibras',
      summary: 'A semana importa mais que um dia perfeito.',
      rows: [
        ['Proteína', 'Para ganhar ou manter músculo, cerca de 1,6 g por kg ao dia, dividida em 3 a 5 refeições.'],
        ['Calorias', 'Definem se o peso sobe, desce ou se mantém. Olhe a média da semana.'],
        ['Fibras', 'Cerca de 25 g ao dia (frutas, legumes, feijão, integrais). Ajudam na saciedade e no intestino.'],
      ],
      text: ['Um dia fora do plano não apaga a semana. Volte na próxima refeição.'],
      tip: 'Orientação geral. Em caso de condição de saúde, siga seu nutricionista ou médico.',
    },
    {
      id: 'e1rm',
      title: 'O que é e1RM (1RM estimado)',
      summary: 'Um número para comparar séries diferentes.',
      text: [
        'O e1RM estima a carga para uma repetição. Para séries com mais de uma repetição, o Shape usa a fórmula de Epley, carga × (1 + reps ÷ 30).',
        'A série com a maior estimativa pode ser diferente daquela em que você levantou mais peso ou fez mais repetições.',
      ],
      rows: [
        ['80 kg × 10', 'e1RM de 106,7 kg'],
        ['85 kg × 8', 'e1RM de 107,7 kg, um pouco melhor'],
      ],
      tip: 'É uma estimativa e perde precisão acima de 12 reps. Não precisa testar o máximo.',
    },
    {
      id: 'leagues',
      title: 'Como funcionam as Ligas privadas',
      summary: 'Disputa por constância, sem expor seus números.',
      text: [
        'A liga é só para quem você convidar. Os pontos vêm da disciplina (dias com treino, refeições e água, metas e sequências) e dos seus próprios recordes.',
        'Ninguém ganha por levantar mais que o outro: o recorde é sempre contra o seu histórico.',
        'Peso corporal, calorias e cargas ficam 100% privados. O placar recomeça todo dia 1º.',
      ],
    },
  ];

  function find(id) {
    return TOPICS.filter(function (t) { return t.id === id; })[0] || null;
  }

  function create(ctx) {
    var h = ctx.h;

    function closeButton() {
      return h('button', { type: 'button', class: 'btn-text guide-close', text: 'Fechar', onclick: ctx.closeSheet });
    }

    function open(id, fromIndex) {
      var topic = find(id);
      if (!topic) return openIndex();
      var close = closeButton();
      var rows = topic.rows
        ? h('dl', { class: 'guide-rows' }, topic.rows.map(function (row) {
          return h('div', { class: 'guide-row' }, h('dt', { text: row[0] }), h('dd', { text: row[1] }));
        }))
        : null;
      var secondary = topic.secondaryText && ctx.countsSecondary() ? [topic.secondaryText] : [];
      var paragraphs = (topic.text || []).concat(secondary).map(function (line) { return h('p', { class: 'guide-text', text: line }); });
      var lead = paragraphs.length ? paragraphs[0] : null;
      var body = h('div', { class: 'guide-body' },
        lead,
        // The Epley comparison reads best after its lead-in sentence; elsewhere the scale comes first.
        topic.id === 'e1rm' ? paragraphs.slice(1) : null,
        rows,
        topic.id === 'e1rm' ? null : paragraphs.slice(1),
        topic.tip ? h('p', { class: 'guide-tip', text: topic.tip }) : null,
        h('button', {
          type: 'button', class: 'btn-soft guide-all',
          text: fromIndex ? 'Voltar aos guias' : 'Ver todos os guias',
          onclick: function () { openIndex(fromIndex ? topic.id : ''); },
        }));
      ctx.openSheet(topic.title, h('div', { class: 'sheet-col guide-sheet', 'data-guide-topic': topic.id },
        h('div', { class: 'guide-toolbar' }, close), body), close);
    }

    function openIndex(returnTo) {
      var close = closeButton();
      var focusItem = null;
      var list = h('ul', { class: 'guide-list' }, TOPICS.map(function (topic) {
        var item = h('button', {
          type: 'button', class: 'guide-item', 'data-guide': topic.id,
          onclick: function () { open(topic.id, true); },
        },
        h('span', { class: 'guide-item-main' },
          h('span', { class: 'guide-item-title', text: topic.title }),
          h('span', { class: 'guide-item-summary', text: topic.summary })),
        h('span', { class: 'guide-item-chevron', 'aria-hidden': 'true', text: '›' }));
        if (topic.id === returnTo) focusItem = item;
        return h('li', {}, item);
      }));
      ctx.openSheet('Guias rápidos', h('div', { class: 'sheet-col guide-sheet' },
        h('div', { class: 'guide-toolbar' }, close),
        h('div', { class: 'guide-body' }, list)), focusItem || close);
    }

    /** The quiet "?" placed next to what a guide explains. Never triggers the element around it. */
    function helpButton(id) {
      var topic = find(id);
      if (!topic) return null;
      var btn = h('button', {
        type: 'button', class: 'guide-help-btn', 'data-guide': id,
        'aria-label': 'Guia: ' + topic.title,
        onclick: function (ev) {
          if (ev && ev.preventDefault) ev.preventDefault();
          if (ev && ev.stopPropagation) ev.stopPropagation();
          // iOS does not focus a tapped button; the sheet returns focus to whatever has it now.
          if (btn.focus) btn.focus();
          open(id);
        },
      }, h('span', { 'aria-hidden': 'true', text: '?' }));
      return btn;
    }

    return { open: function (id) { open(id); }, openIndex: function () { openIndex(); }, helpButton: helpButton };
  }

  var api = { TOPICS: TOPICS, create: create };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.ShapeGuides = api;
})(typeof window !== 'undefined' ? window : globalThis);
