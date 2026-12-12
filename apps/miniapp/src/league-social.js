/**
 * Shape league social layer: "Placar | Marcos" tabs, the opt-in milestones feed with a fire
 * reaction and the owner's "remove member" action. PWA only, hosted by phase6-ui.js.
 * Strict DOM safety: API data only ever reaches the page through textContent (h()).
 */
(function (root) {
  'use strict';
  // Shared slide-to-confirm (src/slide-confirm.js, loaded first by index.html).
  var SlideConfirm = root.ShapeSlideConfirm || (typeof require === 'function' ? require('./slide-confirm.js') : null);

  var EMPTY_FEED = 'Os marcos aparecem aqui quando alguém compartilhar.';

  /** Removal ends on the shared slide-to-confirm. */
  function slideConfirm(h, opts) {
    return SlideConfirm.render(h, opts);
  }

  /**
   * deps: h, request(path, method, body) -> Promise<{ok, stale, handledAuth, data, err}>,
   * hasFeature, todayIso, isViewing(leagueId), render(), focus(id), reloadDetail(),
   * askRotateCode().
   */
  function create(deps) {
    var h = deps.h;

    /**
     * A visible message without a live role: the view is redrawn on every change, so the text is
     * spoken once through the app's fixed live region (announce, one slot per key, src/app.js).
     */
    function announce(key, text) {
      if (typeof deps.announce === 'function') deps.announce(text, 'lsoc:' + key);
    }
    /** Forgets a slot right before its message is set, so the same text twice is read twice. */
    function forget(key) {
      if (typeof deps.forgetAnnouncement === 'function') deps.forgetAnnouncement('lsoc:' + key);
    }

    function messageEl(key, className, text) {
      announce(key, text);
      return text ? h('p', { class: className, text: text }) : null;
    }
    var seq = 0;
    var state = makeState('');

    function makeState(leagueId) {
      return {
        leagueId: leagueId,
        tab: 'board', // 'board' | 'feed'
        status: 'idle', // 'idle' | 'loading' | 'ready' | 'error'
        error: '',
        sharing: false,
        events: [],
        shareBusy: false,
        notice: '',
        busyFires: {},
        confirmSlug: '',
        removeBusy: false,
        removeError: '',
        removedName: '',
      };
    }

    function reset(leagueId) {
      seq += 1;
      state = makeState(leagueId ? String(leagueId) : '');
    }

    function online() {
      return !(root.navigator && root.navigator.onLine === false);
    }

    function enabled() {
      return !!state.leagueId && deps.hasFeature('leagueFeed') && online();
    }

    function isFeedActive() {
      return enabled() && state.tab === 'feed';
    }

    function isBusy() {
      return state.shareBusy || state.removeBusy;
    }

    function path(suffix) {
      return 'leagues/' + encodeURIComponent(state.leagueId) + suffix;
    }

    /** Runs a request for the current league; a reply for another league or session is dropped. */
    function call(suffix, method, body, done) {
      var mine = state;
      deps.request(path(suffix), method, body === undefined ? undefined : JSON.stringify(body))
        .then(function (res) {
          if (res.stale || res.handledAuth || mine !== state) return;
          done(res);
        });
    }

    function redraw(focusId) {
      if (!deps.isViewing(state.leagueId)) return;
      deps.render();
      if (focusId) deps.focus(focusId);
    }

    function errorText(err, fallback) {
      if (err && err.status === 429) return 'Muitos toques seguidos. Aguarde um minuto.';
      return fallback;
    }

    // ---- feed ----------------------------------------------------------------------------------

    function loadFeed(focusId) {
      var reqId = ++seq;
      if (state.status !== 'ready') state.status = 'loading';
      state.error = '';
      redraw(focusId);
      call('/feed', 'GET', undefined, function (res) {
        if (reqId !== seq) return;
        if (!res.ok) {
          state.status = 'error';
          forget('feed-error');
          state.error = res.err && res.err.status === 404
            ? 'Liga não encontrada ou você não faz mais parte dela.'
            : 'Não foi possível carregar os marcos.';
          redraw(focusId);
          return;
        }
        var data = res.data || {};
        state.status = 'ready';
        state.sharing = !!data.sharing;
        state.events = Array.isArray(data.events) ? data.events : [];
        redraw(focusId);
      });
    }

    function selectTab(tab) {
      var id = 'lsoc-tab-' + tab;
      if (state.tab === tab) return;
      state.tab = tab;
      state.notice = '';
      state.confirmSlug = '';
      if (tab === 'feed') loadFeed(id);
      else redraw(id);
    }

    function setSharing(on) {
      if (state.shareBusy) return;
      state.shareBusy = true;
      state.notice = '';
      redraw();
      call('/feed/sharing', 'PUT', { enabled: on }, function (res) {
        state.shareBusy = false;
        if (!res.ok) {
          forget('feed-notice');
          state.notice = errorText(res.err, 'Não foi possível mudar o compartilhamento. Tente de novo.');
          redraw('lsoc-share');
          return;
        }
        state.sharing = on;
        loadFeed('lsoc-share');
      });
    }

    function toggleFire(ev, focusId) {
      var busyKey = ev.slug + '|' + ev.key;
      if (state.busyFires[busyKey]) return;
      var on = !ev.mine;
      var before = { mine: !!ev.mine, fires: Number(ev.fires) || 0 };
      state.busyFires[busyKey] = true;
      state.notice = '';
      ev.mine = on;
      ev.fires = Math.max(0, before.fires + (on ? 1 : -1));
      redraw(focusId);
      call('/feed/reactions', on ? 'PUT' : 'DELETE', { slug: ev.slug, key: ev.key }, function (res) {
        delete state.busyFires[busyKey];
        if (!res.ok) {
          ev.mine = before.mine;
          ev.fires = before.fires;
          if (res.err && res.err.status === 404) {
            forget('feed-notice');
            state.notice = 'Esse marco não está mais visível.';
            loadFeed();
            return;
          }
          forget('feed-notice');
          state.notice = errorText(res.err, 'Não foi possível reagir. Tente de novo.');
        }
        redraw(focusId);
      });
    }

    function dayLabel(iso) {
      var today = deps.todayIso();
      if (iso === today) return 'Hoje';
      var yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
      if (iso === yesterday) return 'Ontem';
      return String(iso).slice(8, 10) + '/' + String(iso).slice(5, 7);
    }

    function fireNode(ev, index, mySlug) {
      var count = Number(ev.fires) || 0;
      var icon = h('span', { class: 'lsoc-fire-icon', 'aria-hidden': 'true', text: '🔥' });
      var countId = 'lsoc-count-' + index;
      var countEl = count > 0 ? h('span', { class: 'lsoc-fire-count', id: countId, text: String(count) }) : null;
      if (ev.slug === mySlug) {
        // Nobody reacts to their own milestone: only the count shows.
        return count > 0
          ? h('span', { class: 'lsoc-fire is-own', role: 'img', 'aria-label': count + ' com fogo' }, icon, countEl)
          : null;
      }
      var id = 'lsoc-fire-' + index;
      var attrs = {
        type: 'button',
        id: id,
        class: 'lsoc-fire',
        'aria-pressed': String(!!ev.mine),
        'aria-label': 'Reagir com fogo',
        onclick: function () { toggleFire(ev, id); },
      };
      if (countEl) attrs['aria-describedby'] = countId;
      return h('button', attrs, icon, countEl);
    }

    function inviteNode() {
      return h('section', { class: 'lsoc-invite' },
        h('p', { class: 'lsoc-invite-title', text: 'Seus marcos não aparecem para a liga.' }),
        h('p', {
          class: 'p6-muted',
          text: 'Ao compartilhar, os membros veem os dias em que você treinou, recordes (sem carga) e '
            + 'sequências, a partir de hoje. Peso, calorias, cargas e notas ficam privados.',
        }),
        h('button', {
          type: 'button',
          id: 'lsoc-share',
          class: 'btn-primary p6-btn-compact mt-8',
          disabled: state.shareBusy,
          text: state.shareBusy ? 'Ativando…' : 'Compartilhar meus marcos',
          onclick: function () { setSharing(true); },
        }));
    }

    /** Nodes of the "Marcos" tab. `mySlug` is the viewer's own slug in this league. */
    function renderFeed(mySlug) {
      var panel = { class: 'lsoc-panel', id: 'lsoc-panel', role: 'tabpanel', 'aria-labelledby': 'lsoc-tab-feed' };
      var notice = messageEl('feed-notice', 'p6-error', state.notice);

      if (state.status === 'error') {
        return h('div', panel,
          h('div', { class: 'p6-state is-error' },
            messageEl('feed-error', 'p6-error', state.error),
            h('button', {
              type: 'button', class: 'btn-soft mt-8', text: 'Tentar novamente',
              onclick: function () { loadFeed(); },
            })));
      }
      if (state.status !== 'ready') {
        return h('div', panel,
          h('div', { class: 'p6-state', role: 'status', 'aria-busy': 'true' },
            h('p', { class: 'p6-muted', text: 'Carregando marcos…' })));
      }

      var list = state.events.length
        ? h('ul', { class: 'p6-flat-list lsoc-feed' }, state.events.map(function (ev, index) {
          return h('li', { class: 'p6-flat-row lsoc-item' },
            h('div', { class: 'lsoc-main' },
              h('p', { class: 'lsoc-text' },
                h('strong', { text: String(ev.displayName || 'Membro') }),
                ' ' + String(ev.label || '')),
              h('span', { class: 'lsoc-date', text: dayLabel(ev.date) })),
            fireNode(ev, index, mySlug));
        }))
        : h('p', { class: 'p6-muted lsoc-empty', text: EMPTY_FEED });

      var stop = state.sharing
        ? h('button', {
          type: 'button',
          id: 'lsoc-share',
          class: 'btn-text lsoc-stop',
          disabled: state.shareBusy,
          text: state.shareBusy ? 'Desativando…' : 'Parar de compartilhar meus marcos',
          onclick: function () { setSharing(false); },
        })
        : null;

      return h('div', panel, state.sharing ? null : inviteNode(), notice, list, stop);
    }

    function renderTabs() {
      if (!enabled()) return null;
      var tab = function (key, label) {
        var selected = state.tab === key;
        return h('button', {
          type: 'button',
          id: 'lsoc-tab-' + key,
          class: 'lsoc-tab',
          role: 'tab',
          'aria-controls': key === 'feed' ? 'lsoc-panel' : 'lsoc-board-panel',
          'aria-selected': String(selected),
          tabindex: selected ? '0' : '-1',
          text: label,
          onclick: function () { selectTab(key); },
          onkeydown: function (e) {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            selectTab(key === 'board' ? 'feed' : 'board');
          },
        });
      };
      var list = h('div', { class: 'lsoc-tabs seg-line', role: 'tablist', 'aria-label': 'Conteúdo da liga' },
        tab('board', 'Placar'), tab('feed', 'Marcos'));
      // The underline travels between Placar and Marcos (src/seg-pill.js).
      if (root.ShapeSegPill) root.ShapeSegPill.attach(list, 'lsoc-tabs');
      return list;
    }

    // ---- removing a member (owner only) --------------------------------------------------------

    /** Returns false when nothing was sent (the slider then comes back). */
    function removeMember(member) {
      if (state.removeBusy || !online()) return false;
      var slug = String(member.slug || '');
      var name = String(member.displayName || slug);
      state.removeBusy = true;
      state.removeError = '';
      redraw();
      call('/members/' + encodeURIComponent(slug), 'DELETE', undefined, function (res) {
        state.removeBusy = false;
        var gone = !res.ok && res.err && res.err.status === 404;
        if (!res.ok && !gone) {
          forget('removeError');
          state.removeError = res.err && res.err.status === 403
            ? 'Só quem é dono da liga pode remover alguém.'
            : errorText(res.err, 'Não foi possível remover. Tente de novo.');
          redraw('lsoc-confirm-remove');
          return;
        }
        state.confirmSlug = '';
        state.removedName = name;
        state.status = 'idle';
        state.events = [];
        if (deps.isViewing(state.leagueId)) deps.reloadDetail();
      });
      return true;
    }

    /** The owner's control inside an open scoreboard row; null for anyone else. */
    function renderMemberAction(member, isOwner) {
      if (!enabled() || !isOwner || !member || member.isMe) return null;
      var slug = String(member.slug || '');
      if (state.confirmSlug !== slug) {
        return h('div', { class: 'lsoc-member-actions' },
          h('button', {
            type: 'button',
            class: 'btn-text p6-danger-btn lsoc-remove',
            text: 'Remover da liga',
            onclick: function () {
              state.confirmSlug = slug;
              state.removeError = '';
              redraw('lsoc-confirm-remove');
            },
          }));
      }
      var question = 'Remover ' + String(member.displayName || slug) + ' da liga?';
      // A group, not an alert: redraws (a fire tap elsewhere) must not announce it again.
      return h('div', { class: 'p6-inline-confirm lsoc-member-actions', role: 'group', 'aria-label': question },
        h('span', { class: 'p6-confirm-label', text: question }),
        messageEl('removeError', 'p6-error', state.removeError),
        h('div', { class: 'p6-confirm-btns' },
          slideConfirm(h, {
            id: 'lsoc-confirm-remove',
            label: 'Deslize para remover',
            ariaLabel: 'Remover ' + String(member.displayName || slug) + ' da liga',
            busyLabel: 'Removendo…',
            doneLabel: 'Removendo…',
            busy: state.removeBusy,
            offline: !online(),
            onConfirm: function () { return removeMember(member); },
          }),
          h('button', {
            type: 'button',
            class: 'btn-text',
            disabled: state.removeBusy,
            text: 'Cancelar',
            onclick: function () {
              state.confirmSlug = '';
              state.removeError = '';
              redraw();
            },
          })));
    }

    /** After a removal: the old code would let the person back in, so offer a new one. */
    function renderRemovedNotice() {
      var text = state.removedName ? state.removedName + ' não faz mais parte da liga. Troque o código do convite para que '
        + 'o antigo não permita voltar.' : '';
      announce('removed', text);
      if (!text) return null;
      return h('div', { class: 'p6-notice lsoc-removed' },
        h('span', { text: text }),
        h('button', {
          type: 'button',
          id: 'lsoc-rotate',
          class: 'btn-text',
          text: 'Trocar código',
          onclick: function () {
            state.removedName = '';
            deps.askRotateCode();
          },
        }));
    }

    return {
      reset: reset,
      isFeedActive: isFeedActive,
      isBusy: isBusy,
      renderTabs: renderTabs,
      renderFeed: renderFeed,
      renderMemberAction: renderMemberAction,
      renderRemovedNotice: renderRemovedNotice,
    };
  }

  var api = { create: create };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ShapeLeagueSocial = api;
})(typeof window !== 'undefined' ? window : globalThis);
