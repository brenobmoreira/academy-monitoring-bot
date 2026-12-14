/* Student-controlled pilot. No local storage, links in URLs or background reads. */
(function () {
  'use strict';

  var scopes = { training: 'Treino', nutrition: 'Alimentação' };
  var barriers = { none: 'Nada atrapalhou', schedule: 'Faltou tempo', routine: 'Minha rotina mudou', question: 'Fiquei com uma dúvida' };
  var plans = { keep: 'Manter o combinado', discuss: 'Conversar sobre a semana', adjust_together: 'Ajustar em conjunto' };
  var results = { helped: 'Ajudou', unsure: 'Ainda não sei', difficult: 'Continuou difícil' };
  var answers = { consider: 'Consideraria assinar', unsure: 'Ainda não sei', free: 'Ficaria com a versão gratuita' };
  var channels = { skip: 'Prefiro não dizer', community: 'Comunidade', professional: 'Profissional', invitation: 'Convite de alguém', search: 'Busca', other: 'Outro' };
  var errors = {
    invalid_request: 'Confira os campos. Use um apelido com pelo menos uma letra e até 32 caracteres.',
    invite_not_found: 'Convite inválido, usado ou vencido. Confira o código com quem enviou.',
    link_not_found: 'Esse acesso terminou ou foi pausado.',
    checkin_not_found: 'Relato indisponível. Reabra o acompanhamento.',
    preview_changed: 'O convite mudou. Confira os dados de novo antes de autorizar.',
    consent_required: 'Leia e marque a autorização antes de continuar.',
    scope_in_use: 'Já existe um acesso para essa área. Encerre o anterior antes de autorizar outro.',
    checkin_conflict: 'Essa etapa já foi preenchida ou mudou. Reabra o acompanhamento.',
    unavailable: 'Esta opção do piloto está pausada.',
    invalid_interest: 'A pergunta mudou. Reabra a pesquisa para conferir o valor.',
  };

  function dateTime(epoch) {
    return new Date(epoch * 1000).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  }
  function shortDay(day) { return day.slice(8, 10) + '/' + day.slice(5, 7); }
  function monday(day) {
    var d = new Date(day + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  }
  function price(cents) { return 'R$ ' + (cents / 100).toFixed(2).replace('.', ','); }
  function countLabel(scope) {
    return scope === 'training' ? 'treinos concluídos no Shape' : 'dias com refeições registradas';
  }
  // Both parties can check this short part of their random link ID. It
  // identifies neither an account nor the original single-use invitation.
  function reference(link) { return '#' + link.id.slice(0, 8); }

  function open(ctx) {
    var h = ctx.h;
    var root = h('div', { class: 'pilot', tabindex: '-1' });
    var panel = h('div', { class: 'pilot-panel' });
    var status = h('p', { role: 'status', class: 'pilot-status' });
    var active = true;
    var busy = false;
    var screen = 0;

    function current() { return active && ctx.current(root); }
    function warn(message) {
      status.textContent = message;
      if (status.scrollIntoView) status.scrollIntoView({ block: 'nearest' });
    }
    function button(text, fn, kind) {
      var at = screen;
      return h('button', {
        type: 'button', class: kind || 'btn-soft', text: text,
        onclick: function () {
          if (!busy && at === screen && current()) fn();
        },
      });
    }
    function hint(text) { return h('p', { class: 'pilot-hint', text: text }); }
    function field(label, input) { return h('label', { class: 'pilot-field' }, label, input); }
    function tick(label, box) { return h('label', { class: 'pilot-tick' }, box, label); }
    function select(options, placeholder, selected) {
      var keys = Object.keys(options);
      var el = h('select', {}, placeholder ? h('option', { value: '', text: placeholder }) : null,
        keys.map(function (key) { return h('option', { value: key, text: options[key] }); }));
      el.value = selected || (placeholder ? '' : keys[0]);
      return el;
    }
    function show(title, build, first) {
      screen++;
      status.textContent = '';
      var heading = h('h3', { text: title, tabindex: '-1' });
      panel.replaceChildren(heading, h('div', { class: 'pilot-body' }, build()));
      root.replaceChildren(panel, status, h('div', { class: 'pilot-foot' },
        first ? null : button('Voltar', overview, 'btn-text'),
        h('button', { type: 'button', class: 'btn-text', text: 'Fechar', onclick: function () { if (current()) ctx.close(); } })));
      root.scrollTop = 0;
      heading.focus();
    }

    // Do not retry writes automatically. A timeout can happen after a successful commit.
    function request(path, method, data, done) {
      if (!current() || busy) return;
      busy = true;
      panel.setAttribute('aria-busy', 'true');
      status.textContent = 'Aguarde…';
      ctx.request(path, method, data).then(function (reply) {
        if (!current()) return;
        busy = false;
        panel.removeAttribute('aria-busy');
        status.textContent = '';
        done(reply);
      }).catch(function (err) {
        if (!current()) return;
        busy = false;
        panel.removeAttribute('aria-busy');
        if (ctx.authError(err)) return;
        if (err.code === 'link_not_found' || err.code === 'unavailable' || err.code === 'preview_changed') {
          return retry(errors[err.code]);
        }
        warn(errors[err.code] || 'Não foi possível confirmar. Confira a conexão e reabra o painel antes de repetir.');
      });
    }
    function coach(action, data, done) { request('coaching/' + action, 'POST', data, done); }
    function retry(reason) {
      show('Acesso indisponível', function () { return [hint(reason), button('Tentar novamente', overview)]; }, true);
    }
    function overview(message) {
      show('Meus acessos', function () { return button('Atualizar', overview); }, true);
      coach('overview', {}, function (data) {
        show('Meus acessos', function () {
          var rows = data.links.map(function (link) {
            return button(scopes[link.scope] + ' · ' + link.name + (link.side === 'professional' ? ' · aluno ' + reference(link) : ''),
              function () { detail(link.id); }, 'btn-soft pilot-link');
          });
          (data.paused || []).forEach(function (link) {
            rows.push(button(scopes[link.scope] + ' · acesso pausado', function () { revoke(link); }));
          });
          if (!rows.length) rows.push(hint('Você não compartilha dados de acompanhamento com ninguém.'));
          if (ctx.coaching) {
            rows.push(button('Tenho um convite', join));
            if (data.role) rows.push(button('Criar convite de ' + scopes[data.role].toLowerCase(), createInvite));
          }
          rows.push(button(ctx.offer ? 'Pesquisa de assinatura' : 'Consultar minha resposta à pesquisa', survey, 'btn-text'));
          return rows;
        }, true);
        if (message) warn(message);
      });
    }
    function createInvite() {
      show('Convidar uma pessoa', function () {
        return [hint('O código vale por 24 horas e só pode ser usado uma vez. Gerar outro invalida o anterior. A pessoa verá seu nome e a área do acompanhamento.'),
          button('Gerar código', function () {
            coach('invite', {}, function (invite) {
              show('Convite individual', function () {
                var token = h('input', { type: 'text', value: invite.code, readonly: true, autocomplete: 'off',
                  onfocus: function () { if (token.select) token.select(); } });
                return [field('Código para copiar', token),
                  hint('Válido até ' + dateTime(invite.expiresAt) + '. Envie em particular. Ao sair deste painel o código deixa de aparecer.')];
              });
            });
          }, 'btn-primary')];
      });
    }
    function join() {
      show('Conferir convite', function () {
        var input = h('input', { type: 'text', class: 'pilot-code', autocomplete: 'off', autocapitalize: 'none',
          spellcheck: 'false', maxlength: '32' });
        return [field('Código do profissional', input), hint('Conferir o código ainda não dá acesso a seus dados.'),
          button('Conferir código', function () {
            var code = input.value.trim();
            if (!/^[a-zA-Z0-9_-]{24}$/.test(code)) return warn('Confira os 24 caracteres do código.');
            coach('preview', { code: code }, function (preview) { consent(code, preview); });
          }, 'btn-primary')];
      });
    }
    function consent(code, preview) {
      show(scopes[preview.scope] + ' com ' + preview.name, function () {
        var alias = h('input', { type: 'text', class: 'pilot-alias', maxlength: '32', autocomplete: 'off' });
        var box = h('input', { type: 'checkbox', class: 'pilot-consent' });
        return [
          hint('Confirme a identidade. Você pode encerrar o acesso aqui quando quiser.'),
          h('p', { text: 'A pessoa verá apelido, relatos, respostas e totais semanais de ' +
            countLabel(preview.scope) + ' dos últimos 28 dias, inclusive antes de hoje.' }),
          hint('Só leitura. Sem fotos, peso, cargas, alimentos ou dados do celular.'),
          field('Apelido para esse acompanhamento', alias),
          tick('Autorizo esse acesso por 28 dias.', box),
          button('Autorizar acompanhamento', function () {
            if (!box.checked) return warn(errors.consent_required);
            if (!alias.value.trim()) return warn('Escolha um apelido.');
            coach('grant', { code: code, scope: preview.scope, name: preview.name, alias: alias.value.trim(), consent: true },
              function () { overview('Acompanhamento autorizado.'); });
          }, 'btn-primary'),
        ];
      });
    }
    function revoke(link) {
      show('Encerrar ' + scopes[link.scope].toLowerCase() + (link.name ? ' com ' + link.name : '') +
        ' ' + reference(link) + '?', function () {
        return [hint('O acesso termina agora. Os relatos e as respostas desse vínculo serão apagados. Seus registros pessoais ficam intactos.'),
          button('Confirmar encerramento', function () {
            coach('revoke', { id: link.id }, function () { overview('Acesso encerrado.'); });
          }, 'btn-soft pilot-danger')];
      });
    }

    function step(link, report, action, key, label, options, next) {
      var picker = select(options, 'Escolha uma opção');
      return h('div', { class: 'pilot-step' }, field(label, picker),
        button(next, function () {
          if (!picker.value) return warn('Escolha uma opção antes de enviar.');
          var data = { id: link.id };
          if (report) data.week = report.week;
          data[key] = picker.value;
          coach(action, data, function () { detail(link.id, 'Resposta registrada.'); });
        }));
    }
    function reportRow(link, report) {
      var student = link.side === 'student';
      var rows = [h('strong', { text: 'Semana de ' + shortDay(report.week) }),
        h('p', { text: barriers[report.obstacle] })];
      if (report.decision) {
        rows.push(hint('Combinado · ' + plans[report.decision]));
        if (report.outcome) rows.push(hint('Retorno · ' + results[report.outcome]));
        else if (student) rows.push(step(link, report, 'outcome', 'outcome', 'Como foi para você?', results, 'Enviar retorno'));
      } else if (student) rows.push(hint('Aguardando a leitura e a resposta do profissional.'));
      else rows.push(step(link, report, 'review', 'decision', 'Próximo passo', plans, 'Enviar orientação'));
      return h('div', { class: 'pilot-row' }, rows);
    }
    function detail(id, message) {
      coach('detail', { id: id }, function (data) {
        var link = data.link;
        var week = monday(data.weeks[data.weeks.length - 1].end);
        show(scopes[link.scope] + ' · ' + link.name + ' ' + reference(link), function () {
          var rows = [hint('Até ' + dateTime(link.expiresAt) + ' · ' + (link.lastViewedAt ?
            'Última consulta profissional em ' + dateTime(link.lastViewedAt) : 'Ainda sem consulta profissional.')),
            h('p', { text: 'Total de ' + countLabel(link.scope) + ' a cada 7 dias' }),
            h('ol', { class: 'pilot-weeks' }, data.weeks.map(function (w) {
              return h('li', {}, shortDay(w.start) + ' a ' + shortDay(w.end), h('strong', { text: String(w.count) }));
            }))];
          if (link.side === 'student' && !data.checkins.some(function (r) { return r.week === week; })) {
            rows.push(step(link, null, 'checkin', 'obstacle', 'O que mais pesou nesta semana?', barriers, 'Enviar relato semanal'));
            rows.push(hint('Um relato por semana, de segunda a domingo. O profissional poderá responder por aqui.'));
          }
          if (!data.checkins.length && link.side === 'professional') rows.push(hint('Nenhum relato semanal ainda.'));
          data.checkins.forEach(function (r) { rows.push(reportRow(link, r)); });
          rows.push(button('Encerrar acesso', function () { revoke(link); }, 'btn-text pilot-danger'));
          return rows;
        });
        if (message) warn(message);
      });
    }

    function survey() {
      request('pilot/interest', 'GET', undefined, function (data) {
        show('Pesquisa de assinatura', function () {
          var old = data.response;
          var rows = [];
          if (old) {
            rows.push(hint('Sua resposta para ' + price(old.priceCents) + '/mês · ' + answers[old.choice] +
              ' · ' + channels[old.channel] + '. Válida até ' + dateTime(old.expiresAt) + '.'));
            rows.push(button('Apagar minha resposta', function () {
              show('Apagar resposta?', function () {
                return button('Confirmar exclusão', function () {
                  request('pilot/interest', 'DELETE', undefined, function () { overview('Resposta apagada.'); });
                }, 'btn-soft pilot-danger');
              });
            }, 'btn-text pilot-danger'));
          }
          if (data.priceCents) {
            var answer = select(answers, 'Escolha uma opção');
            var source = select(channels, '', old && old.channel);
            var box = h('input', { type: 'checkbox', class: 'pilot-consent' });
            rows.push(h('p', { text: 'Se o Shape tivesse análises avançadas de evolução por ' +
              price(data.priceCents) + ' ao mês, o que você faria?' }),
              hint('É só uma pesquisa opcional. Não há assinatura, cobrança ou contratação de profissional.'),
              field('Minha intenção', answer), field('Como conheci o Shape (opcional)', source),
              hint('A equipe analisa respostas em grupo por preço e canal. Sua resposta vale por 28 dias, vinculada à conta. Você pode apagá-la aqui. Ao vencer, sai do relatório e é apagada no próximo acesso ao serviço. Profissionais não a recebem.'),
              tick('Autorizo o uso da resposta para essa pesquisa.', box),
              button(old ? 'Substituir resposta' : 'Enviar resposta', function () {
                if (!answer.value) return warn('Escolha sua intenção.');
                if (!box.checked) return warn(errors.consent_required);
                request('pilot/interest', 'PUT', {
                  priceCents: data.priceCents, choice: answer.value, channel: source.value, consent: true,
                }, function () { overview('Resposta registrada. Nenhuma cobrança foi feita.'); });
              }, 'btn-primary'));
          } else rows.push(hint(old ? 'A pesquisa está pausada.' : 'Não há pesquisa aberta nem resposta salva.'));
          return rows;
        });
      });
    }

    ctx.present(root);
    overview();
    return function () {
      active = false;
      if (root.parentNode) root.parentNode.removeChild(root);
      root.replaceChildren();
      panel.replaceChildren();
    };
  }

  window.ShapePilot = { open: open };
})();
