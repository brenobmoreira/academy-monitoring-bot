/* The week is calculated on demand. Only a chosen focus can be kept on this device. */
(function (root) {
  'use strict';
  var labels = { rhythm: 'Rotina', training: 'Treino', food: 'Refeições' };
  var topics = Object.keys(labels);

  function summary(data) {
    if (!data || !root.ShapeCore.isDateKey(data.today) || !Array.isArray(data.days) ||
        data.days.length !== 14 || !data.days.every(function (n) { return Number.isInteger(n) && n >= 0 && n <= 7; }) ||
        !Number.isSafeInteger(data.weekWorkouts) || data.weekWorkouts < 0) return null;
    function period(days) {
      return {
        rhythm: days.filter(Boolean).length,
        training: days.filter(function (n) { return n & 1; }).length,
        food: days.filter(function (n) { return n & 2; }).length,
        both: days.filter(function (n) { return (n & 3) === 3; }).length,
        partial: days.filter(function (n) { return n & 4; }).length,
      };
    }
    return {
      end: data.today, days: data.days.slice(), recent: period(data.days.slice(7)), before: period(data.days.slice(0, 7)),
      sessions: data.weekWorkouts,
      target: Number.isInteger(data.strengthTarget) && data.strengthTarget > 0 && data.strengthTarget <= 7
        ? data.strengthTarget : null,
    };
  }

  function days(n) { return n + (n === 1 ? ' dia' : ' dias'); }

  function advice(stats, focus, draft) {
    var recent = stats.recent, prior = stats.before;
    var info, action, text;
    if (focus === 'training') {
      info = stats.target
        ? 'Desde segunda, você concluiu ' + stats.sessions + (stats.sessions === 1 ? ' treino' : ' treinos') +
          '. Sua meta semanal é ' + stats.target + '.'
        : 'Treinos concluídos em ' + days(recent.training) + ' dos últimos 7.';
      if (recent.partial) info += ' Há registros parciais em ' + days(recent.partial) + '.';
      action = draft.training || !recent.training ? 'training' : 'progress';
      text = draft.training ? 'Sua ficha ficou aberta. Confira as séries antes de continuar.' :
        recent.training ? 'Consulte o histórico de um exercício para comparar carga e repetições.' :
          'Abra a ficha quando for treinar. O primeiro treino concluído dá uma referência para o próximo.';
    } else if (focus === 'food') {
      info = recent.food ? 'Você registrou refeições em ' + days(recent.food) + ' dos últimos 7.' :
        'Nenhuma refeição salva nos últimos 7 dias.';
      action = 'food';
      text = draft.food ? 'Há itens no prato. Revise as porções antes de salvar.' :
        recent.food ? 'Para repetir um prato, confira as quantidades na aba Refeição.' :
          'Comece com uma refeição. Também dá para registrar uma descrição sem calcular os nutrientes.';
    } else {
      if (recent.both) {
        info = 'Você registrou treino e refeição no mesmo dia ' +
          (recent.both === 1 ? 'uma vez' : recent.both + ' vezes') + ' nos últimos 7 dias.';
      } else if (recent.rhythm) {
        info = 'Nos últimos 7 dias, houve registros em ' + days(recent.rhythm) + '.';
        if (recent.partial) info += ' Há treino parcial em ' + days(recent.partial) + '.';
      } else {
        info = 'Ainda não há treinos ou refeições salvos nos últimos 7 dias.';
      }
      action = draft.training ? 'training' : draft.food ? 'food' :
        (recent.training && !recent.food ? 'food' : recent.food && !recent.training ? 'training' :
          recent.rhythm ? 'progress' : 'training');
      text = draft.training || draft.food ? 'Há um rascunho neste aparelho. Retome de onde parou.' :
        action === 'food' ? 'Se quiser acompanhar a alimentação também, experimente registrar uma refeição.' :
        action === 'training' ? 'Abra sua ficha para conferir o próximo exercício.' :
        'Veja como seus registros se distribuem ao longo do mês em Progresso.';
    }
    var delta = recent[focus] - prior[focus];
    var comparison = !prior[focus] ? 'Sem registros desse tipo nos 7 dias anteriores.' :
      delta ? days(Math.abs(delta)) + (delta > 0 ? ' a mais' : ' a menos') + ' que nos 7 anteriores.' :
        'Mesma quantidade de dias que nos 7 anteriores.';
    return { info: info, action: action, text: text, comparison: comparison };
  }

  function open(ctx) {
    var h = ctx.h, C = root.ShapeCore, holder = h('div', { class: 'shaping-week' });
    var saved = ctx.read(), focus = topics.indexOf(saved) !== -1 ? saved : 'rhythm', seq = 0;
    var exit = h('button', { type: 'button', class: 'btn-text', text: 'Fechar', onclick: ctx.close });
    function live() { return ctx.current(holder); }
    function link(where) {
      var copy = where === 'training' ? (ctx.draft.training ? 'Retomar treino' : 'Ver ficha') :
        where === 'food' ? (ctx.draft.food ? 'Revisar meu prato' : 'Abrir Refeição') : 'Ver Progresso';
      return h('button', { class: 'btn-primary', type: 'button', text: copy,
        onclick: function () { if (live()) ctx.go(where); } });
    }
    function unavailable() {
      if (!live()) return;
      holder.replaceChildren(h('p', { role: 'status', text: 'Resumo indisponível. Seus rascunhos continuam neste aparelho.' }),
        h('button', { type: 'button', class: 'btn-soft', text: 'Tentar de novo', onclick: load }),
        link(ctx.draft.food && !ctx.draft.training ? 'food' : 'training'), exit);
    }
    function row(stats, key, label) {
      var count = stats.recent[key];
      return h('div', { class: 'week-row' + (key === focus ? ' is-current' : '') },
        h('span', { text: label }), h('span', { class: 'week-track', 'aria-hidden': 'true' },
          stats.days.slice(7).map(function (n) {
            var yes = key === 'training' ? n & 1 : key === 'food' ? n & 2 : n;
            return h('i', { class: yes ? 'is-on' : '' });
          })), h('strong', { text: count + '/7', 'aria-label': days(count) + ' de 7' }));
    }
    function draw(stats, restore) {
      if (!live()) return;
      var choice, analysis = advice(stats, focus, ctx.draft);
      var controls = h('div', { class: 'week-focus', role: 'group', 'aria-label': 'Foco do resumo' },
        topics.map(function (topic) {
          var btn = h('button', { class: 'chip', type: 'button', text: labels[topic],
            'aria-pressed': String(topic === focus), onclick: function () {
              if (!live()) return;
              focus = topic;
              draw(stats, true);
            } });
          if (topic === focus) choice = btn;
          return btn;
        }));
      var message = h('p', { class: 'hint', role: 'status' });
      var remember = h('button', { class: 'btn-text', type: 'button', id: 'week-remember', onclick: function () {
        if (!live()) return;
        var forget = focus === saved;
        saved = ctx.write(forget ? '' : focus);
        message.textContent = saved === (forget ? '' : focus) ? (forget ? 'Preferência apagada.' : 'Foco salvo neste aparelho.') :
          'Não consegui atualizar a preferência neste aparelho.';
        sync();
      } });
      function sync() { remember.textContent = focus === saved ? 'Esquecer meu foco' : 'Lembrar este foco'; }
      sync();
      holder.replaceChildren(controls,
        h('div', { class: 'week-lines' },
          h('p', { class: 'hint', text: 'Dias com registro · ' + C.shortDate(C.addDays(stats.end, -6)) + ' a ' + C.shortDate(stats.end) }),
          row(stats, 'rhythm', 'Rotina'), row(stats, 'training', 'Treino'), row(stats, 'food', 'Refeições')),
        h('div', { class: 'week-observation', 'aria-live': 'polite' },
          h('strong', { text: labels[focus] + ' · ' + analysis.comparison }),
          h('p', { text: analysis.info }), h('p', { text: analysis.text })),
        link(analysis.action),
        h('details', { class: 'week-why' }, h('summary', { text: 'Como o Shaping chegou a isso?' }),
          h('p', { text: 'Comparo dois períodos de 7 dias, incluindo hoje. Cada dia conta uma vez por linha. Rotina inclui qualquer treino salvo ou refeição. Treino inclui apenas sessões concluídas.' }),
          h('p', { text: 'A meta usa a semana de segunda a domingo. Entram registros sincronizados no Shape. Importações, treinos desfeitos e rascunhos ficam fora da conta. Um dia vazio indica falta de registro.' }),
          h('p', { text: 'As sugestões seguem regras do app. Se você escolher lembrar o foco, só essa preferência fica salva nesta conta e neste aparelho.' })),
        h('div', { class: 'week-actions' }, remember, exit), message);
      if (restore && choice) choice.focus();
    }
    async function load() {
      if (!live()) return;
      var id = ++seq;
      holder.replaceChildren(h('p', { role: 'status', text: 'Consultando seus últimos 14 dias…' }), exit);
      try {
        var data = await ctx.fetch();
        if (!live() || id !== seq) return;
        var stats = summary(data);
        if (stats) draw(stats);
        else unavailable();
      } catch (error) {
        if (live() && id === seq && !ctx.auth(error)) unavailable();
      }
    }
    ctx.open('Minha semana', holder);
    load();
  }

  root.ShapeWeek = { open: open, summary: summary, advice: advice };
})(window);
