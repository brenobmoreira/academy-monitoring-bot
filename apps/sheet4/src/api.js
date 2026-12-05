/**
 * JSON API over the spreadsheet for the Telegram bot (spec §12). The agent calls it over HTTP
 * (doPost, the Web App); tests and other scripts call SheetApi.run in-process.
 *
 * Request:  {"key": "<SHEET_API_KEY>", "op": "<operation>", "args": {...}}
 * Response: {"ok": true, "result": {...}} | {"ok": false, "writeState": "none"|"unknown", "errors": [{path, code, message, suggestions?}]}
 *
 * Apps Script cannot set HTTP status codes, so the outcome is always in the body. The key is
 * checked against the Script Property SHEET_API_KEY (Config.sheetApiKey()). Arguments are
 * validated strictly (api_validator.js) and every error is reported at once; nothing is written
 * unless the whole request is valid.
 *
 * Writes never touch a tab directly: they call the domain modules (Diary.save, FoodLog.add /
 * addFavorite / addNoCalc, Sessions.savePartial / complete) inside the script lock and one
 * ChangeLog action, so the write is undoable as a whole (its action id is the `writeId`) and the
 * action's commit refreshes the running week (Weeks). A domain refusal rolls the action back.
 *
 * Reads resolve everything by date: phase.get / day.get / week.get return the objective, goal and
 * plan in force on the date asked, never the current ones.
 *
 * Error codes: unauthorized, invalid_json, wrong_type, unknown_field, unknown_op, required, empty,
 * too_long, out_of_range, invalid_date, date_in_future, invalid_range, not_in_catalog, duplicate,
 * conflict, incomplete_food, invalid_unit, rejected (the domain refused a valid-looking request;
 * the message says why), rollback_failed (a partial write or undo could not be proven restored),
 * nothing_to_undo, not_found, already_undone, not_latest, unavailable (lock busy), internal
 * (unexpected exception).
 */
function doPost(e) {
  const text = e && e.postData ? e.postData.contents : '';
  return ContentService.createTextOutput(JSON.stringify(SheetApi.handle(text)))
    .setMimeType(ContentService.MimeType.JSON);
}

const SheetApi = {
  ENVELOPE: ['key', 'op', 'args', 'requestId'],
  MAX_REQUEST_ID: 120,
  /** Rows a request-id lookup always reads; the lookup widens to cover REQUEST_ID_WINDOW_HOURS. */
  REQUEST_ID_SCAN_ROWS: 200,
  /** A request id is recognised at least this long (the bot keeps a retry for 24 h; margin for clocks). */
  REQUEST_ID_WINDOW_HOURS: 48,
  /** How far back catalog.recent looks. */
  RECENT_MINUTES: 30,
  LABEL_PREFIX: 'Bot:',

  /**
   * op → {write, validate(args) -> {value, errors}, run(value), meta?(value) (writes: what the
   * ChangeLog label records, read back by catalog.recent and write.undo), logged? (default true
   * for writes)}
   */
  OPS: {
    catalog: {
      write: false,
      validate: (a) => ApiValidator.empty(a),
      run: () => Tabs.reading(() => SheetApi.catalog_()),
    },
    'diary.upsert': {
      write: true,
      validate: (a) => ApiValidator.diaryUpsert(a),
      meta: (v) => {
        const fields = Object.keys(v.fields).map((k) => (k === 'waterDeltaL' ? 'waterL' : k));
        const out = { op: 'diary.upsert', date: v.date, fields };
        if (v.fields.waterDeltaL !== undefined) out.waterDeltaL = Math.round(v.fields.waterDeltaL * 1000) / 1000;
        return out;
      },
      run: (v) => SheetApi.diaryUpsert_(v),
    },
    'workout.upsert': {
      write: true,
      validate: (a) => ApiValidator.workoutUpsert(a),
      meta: (v) => ({ op: 'workout.upsert', date: v.date, session: v.session, exercises: v.exercises.map((e) => e.name), complete: v.complete }),
      run: (v) => SheetApi.workoutUpsert_(v),
    },
    'food.add': {
      write: true,
      validate: (a) => ApiValidator.foodAdd(a),
      meta: (v) => ({ op: 'food.add', date: v.date, meal: v.meal, items: v.items.map((i) => i.food || i.favorite || i.description) }),
      run: (v) => SheetApi.foodAdd_(v),
    },
    'write.undo': {
      write: true,
      logged: false, // undo writes are never an action of their own
      validate: (a) => ApiValidator.writeUndo(a),
      run: (v) => SheetApi.undo_(v),
    },
    'day.get': {
      write: false,
      validate: (a) => ApiValidator.date(a, false),
      run: (v) => SheetApi.day_(v.date),
    },
    'diary.range': {
      write: false,
      validate: (a) => ApiValidator.dateRange(a),
      run: (v) => ({ from: v.from, to: v.to, days: SheetApi.diaryRange_(v.from, v.to) }),
    },
    'workout.range': {
      write: false,
      validate: (a) => ApiValidator.dateRange(a),
      run: (v) => ({ from: v.from, to: v.to, rows: SheetApi.workoutRange_(v.from, v.to) }),
    },
    'exercise.history': {
      write: false,
      validate: (a) => ApiValidator.exerciseHistory(a),
      run: (v) => SheetApi.exerciseHistory_(v.name, v.limit),
    },
    'phase.get': {
      write: false,
      validate: (a) => ApiValidator.date(a, true),
      run: (v) => SheetApi.phase_(Dates.fromKey(v.date)),
    },
    'week.get': {
      write: false,
      validate: (a) => ApiValidator.date(a, false),
      run: (v) => SheetApi.week_(Dates.fromKey(v.date)),
    },
    'food.copy': {
      write: true,
      validate: (a) => ApiValidator.foodCopy(a),
      meta: (v) => ({ op: 'food.copy', from: v.from, to: v.to, meal: v.meal }),
      run: (v) => SheetApi.foodCopy_(v),
    },
    'measures.upsert': {
      write: true,
      validate: (a) => ApiValidator.measuresUpsert(a),
      meta: (v) => ({ op: 'measures.upsert', date: v.date, fields: Object.keys(v.fields) }),
      run: (v) => SheetApi.measuresUpsert_(v),
    },
    'foods.seed': {
      write: true,
      logged: false,
      validate: (a) => ApiValidator.foodsSeed(a),
      run: (v) => SheetApi.foodsSeed_(v),
    },
    'profile.get': {
      write: false,
      validate: (a) => ApiValidator.empty(a),
      run: () => Tabs.reading(() => SheetApi.profileGet_()),
    },
    'profile.upsert': {
      write: true,
      validate: (a) => ApiValidator.profileUpsert(a),
      meta: (v) => {
        const sections = ['profile', 'objective', 'routine', 'goals'].filter((k) => v[k] !== null);
        return { op: 'profile.upsert', date: v.date, sections };
      },
      run: (v) => SheetApi.profileUpsert_(v),
    },
  },

  /* Entry points ------------------------------------------------------------------------------ */

  /** HTTP entry: parse, authenticate, check the envelope, then run. */
  handle(text) {
    let request;
    try {
      request = JSON.parse(text);
    } catch (err) {
      return SheetApi.fail_('body', 'invalid_json', 'corpo não é JSON válido', 'none');
    }
    if (request === null || typeof request !== 'object' || Array.isArray(request)) {
      return SheetApi.fail_('body', 'wrong_type', 'esperado objeto JSON {key, op, args}', 'none');
    }
    let expected;
    try {
      expected = Config.sheetApiKey();
    } catch (err) {
      return SheetApi.fail_('key', 'internal', err.message, 'unknown');
    }
    if (typeof request.key !== 'string' || request.key !== expected) return SheetApi.fail_('key', 'unauthorized', 'chave inválida', 'none');
    const unknown = Object.keys(request).filter((k) => !SheetApi.ENVELOPE.includes(k));
    if (unknown.length) {
      return { ok: false, writeState: 'none', errors: unknown.map((k) => ({ path: k, code: 'unknown_field', message: `campo desconhecido; aceitos: ${SheetApi.ENVELOPE.join(', ')}` })) };
    }
    return SheetApi.run(request.op, request.args === undefined ? {} : request.args, request.requestId);
  },

  /**
   * In-process entry: validate, then run; writes hold the script lock and run as one ChangeLog
   * action (writeId = its id, added only when something was written). When `requestId` is given,
   * an already-committed non-undone write with the same `requestId` is returned idempotently.
   */
  run(op, args, requestId) {
    const spec = typeof op === 'string' && Object.prototype.hasOwnProperty.call(SheetApi.OPS, op) ? SheetApi.OPS[op] : null;
    if (!spec) return SheetApi.fail_('op', 'unknown_op', `operação desconhecida ${JSON.stringify(op)}; aceitas: ${Object.keys(SheetApi.OPS).join(', ')}`, 'none');
    let phase = 'pre_write';
    const exec = () => {
      const reqCheck = SheetApi.validateRequestId_(requestId);
      const checked = spec.validate(args);
      const errors = reqCheck.errors.concat(checked.errors);
      if (errors.length) return { ok: false, writeState: 'none', errors };
      const value = checked.value;
      const reqId = reqCheck.value;
      if (!spec.write) return { ok: true, result: spec.run(value) };
      if (spec.logged === false) {
        if (op === 'write.undo') {
          Undo.lastApplyState_ = 'not_started';
          phase = 'undo';
        } else {
          phase = 'writing';
        }
        const unlogged = spec.run(value);
        phase = 'committed';
        return { ok: true, result: unlogged };
      }
      const sig = reqId ? SheetApi.signature_(op, value) : null;
      if (reqId) {
        const existing = SheetApi.findByRequestId_(reqId);
        if (existing) {
          if (existing.meta.op !== op || (existing.meta.sig && existing.meta.sig !== sig)) {
            return SheetApi.fail_('requestId', 'conflict', `requestId "${reqId}" já utilizado em outra gravação (${existing.id})`, 'none');
          }
          phase = 'committed';
          return { ok: true, result: SheetApi.deduplicatedResult_(op, value, existing) };
        }
      }
      const meta = spec.meta(value);
      if (reqId) {
        meta.requestId = reqId;
        meta.sig = sig;
      }
      let writeId = null;
      ChangeLog.lastRunState_ = 'not_started';
      phase = 'action';
      const result = ChangeLog.run(SheetApi.label_(meta), () => {
        const r = spec.run(value);
        if (ChangeLog.changeCount() > 0) {
          writeId = ChangeLog.active().id;
          if (reqId && op === 'diary.upsert') {
            meta.snapshot = {
              row: r.row,
              fields: r.fields,
              changed: r.changed,
              dayState: r.dayState,
              ids: r.ids,
            };
            if (r.waterDeltaL !== undefined) meta.snapshot.waterDeltaL = r.waterDeltaL;
            ChangeLog.setLabel(SheetApi.label_(meta));
          } else if (reqId && op === 'profile.upsert') {
            meta.snapshot = {
              today: r.today,
              profile: r.profile,
              objective: r.objective,
              routine: r.routine,
              goals: r.goals,
              changed: r.changed,
            };
            ChangeLog.setLabel(SheetApi.label_(meta));
          }
        }
        return r;
      });
      phase = 'committed';
      if (writeId) result.writeId = writeId;
      return { ok: true, result };
    };
    try {
      return spec.write ? Core.withLock(exec) : exec();
    } catch (err) {
      return SheetApi.error_(err, args, SheetApi.writeStateFor_(err, phase));
    } finally {
      Tabs.invalidate();
      Config.invalidate();
    }
  },

  validateRequestId_(requestId) {
    if (requestId === undefined) return { value: null, errors: [] };
    if (typeof requestId !== 'string') {
      return { value: null, errors: [{ path: 'requestId', code: 'wrong_type', message: 'esperado texto' }] };
    }
    const trimmed = requestId.trim();
    if (!trimmed) {
      return { value: null, errors: [{ path: 'requestId', code: 'empty', message: 'requestId vazio' }] };
    }
    if (trimmed.length > SheetApi.MAX_REQUEST_ID) {
      return { value: null, errors: [{ path: 'requestId', code: 'too_long', message: `máximo ${SheetApi.MAX_REQUEST_ID} caracteres` }] };
    }
    return { value: trimmed, errors: [] };
  },

  canonical_(x) {
    if (x === null || typeof x !== 'object') return JSON.stringify(x);
    if (Array.isArray(x)) return '[' + x.map((v) => SheetApi.canonical_(v)).join(',') + ']';
    const keys = Object.keys(x).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + SheetApi.canonical_(x[k])).join(',') + '}';
  },

  signature_(op, value) {
    const str = SheetApi.canonical_([op, value]);
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  },

  /**
   * First Log row a request-id lookup reads: the last REQUEST_ID_SCAN_ROWS rows, widened by
   * doubling (one cell read per step) until the row probed is older than REQUEST_ID_WINDOW_HOURS.
   * The Log is appended in time order, so every action of the window starts at or after that row,
   * however many rows other writes logged since. The cost follows the rows logged inside the
   * window, not the size of the Log. A row without a date keeps widening (never stops early).
   */
  requestScanStart_(sheet, atCol, first, last) {
    const cutoff = Date.now() - SheetApi.REQUEST_ID_WINDOW_HOURS * 3600 * 1000;
    let span = SheetApi.REQUEST_ID_SCAN_ROWS;
    let start = Math.max(first, last - span + 1);
    while (atCol && start > first) {
      const at = sheet.getRange(start, atCol).getValue();
      if (at && typeof at.getTime === 'function' && at.getTime() < cutoff) break;
      span *= 2;
      start = Math.max(first, last - span + 1);
    }
    return start;
  },

  findByRequestId_(reqId) {
    if (!reqId || !SheetApi.has_('log')) return null;
    const spec = Tabs.get('log');
    const { sheet, map, lastCol } = Tabs.layout('log');
    const first = spec.firstDataRow;
    const last = sheet.getLastRow();
    if (last < first || !lastCol || !map.action || !map.actionId) return null;
    const start = SheetApi.requestScanStart_(sheet, map.at, first, last);
    const values = sheet.getRange(start, 1, last - start + 1, lastCol).getValues();
    const needle = `"requestId":${JSON.stringify(reqId)}`;
    let targetId = null;
    let targetParsed = null;
    let targetRawLabel = null;
    for (let i = values.length - 1; i >= 0; i--) {
      const actionText = String(values[i][map.action - 1] || '');
      if (actionText.indexOf(needle) < 0) continue;
      const p = SheetApi.parseLabel_(actionText);
      if (p.meta && p.meta.requestId === reqId) {
        targetId = String(values[i][map.actionId - 1] || '');
        targetParsed = p;
        targetRawLabel = actionText;
        break;
      }
    }
    if (!targetId || !targetParsed) return null;
    const kinds = {};
    Object.keys(ChangeLog.KIND_LABELS).forEach((k) => { kinds[ChangeLog.KIND_LABELS[k]] = k; });
    const changes = [];
    let undone = true;
    let at = null;
    for (let i = 0; i < values.length; i++) {
      if (String(values[i][map.actionId - 1] || '') !== targetId) continue;
      const r = Tabs.toObject_('log', values[i], start + i);
      if (!at) at = r.at;
      if (!r.undone) undone = false;
      changes.push({
        logRow: r._row,
        at: r.at,
        actionId: r.actionId,
        action: r.action,
        kind: kinds[r.kind],
        tab: r.tab,
        row: r.row,
        after: ChangeLog.decode(r.after),
        undone: r.undone,
      });
    }
    return { id: targetId, at, label: targetRawLabel, meta: targetParsed.meta, undone, changes };
  },

  rowFromAfter_(tabId, after) {
    const obj = {};
    if (!after) return obj;
    Tabs.columns(tabId).forEach((col) => {
      obj[col.key] = Object.prototype.hasOwnProperty.call(after, col.header)
        ? Tabs.fromCell(col, Tabs.isSnapFormula(after[col.header]) ? after[col.header].$f : after[col.header])
        : null;
    });
    return obj;
  },

  publicMeta_(meta) {
    if (!meta) return {};
    const out = Object.assign({}, meta);
    delete out.requestId;
    delete out.sig;
    delete out.snapshot;
    return out;
  },

  deduplicatedResult_(op, value, existing) {
    if (op === 'diary.upsert') {
      const snap = existing.meta && existing.meta.snapshot;
      if (snap && typeof snap === 'object') {
        const out = {
          date: value.date,
          row: snap.row !== undefined ? snap.row : null,
          fields: Object.assign({}, snap.fields || {}),
          changed: Array.isArray(snap.changed) ? snap.changed.slice() : [],
          dayState: snap.dayState !== undefined ? snap.dayState : null,
          ids: snap.ids ? Object.assign({}, snap.ids) : null,
          writeId: existing.id,
          deduplicated: true,
        };
        if (snap.waterDeltaL !== undefined) out.waterDeltaL = snap.waterDeltaL;
        else if (value.fields.waterDeltaL !== undefined) out.waterDeltaL = Math.round(value.fields.waterDeltaL * 1000) / 1000;
        if (existing.undone) out.undone = true;
        return out;
      }
      // Legacy Log entry without persisted snapshot: reconstruct strictly from Log history (never live Diário)
      const diaryName = Tabs.get('diary').name;
      const headers = {};
      const mergedAfter = {};
      let logRow = null;
      existing.changes.filter((c) => c.tab === diaryName && c.after).forEach((c) => {
        if (logRow === null && c.row !== null && c.row !== undefined) logRow = c.row;
        Object.keys(c.after).forEach((h) => {
          headers[h] = true;
          mergedAfter[h] = c.after[h];
        });
      });
      const fromLog = SheetApi.rowFromAfter_('diary', mergedAfter);
      const colByKey = {};
      Tabs.columns('diary').forEach((c) => { colByKey[c.key] = c.header; });
      const fieldKeys = Object.keys(value.fields).map((k) => (k === 'waterDeltaL' ? 'waterL' : k));
      const fields = {};
      fieldKeys.forEach((k) => {
        if (headers[colByKey[k]]) fields[k] = fromLog[k];
        else if (k !== 'waterL' && value.fields[k] !== undefined) fields[k] = value.fields[k];
        else if (k === 'waterL' && value.fields.waterL !== undefined) fields[k] = value.fields.waterL;
        else fields[k] = null;
      });
      const ids = {};
      ['objective', 'goal', 'plan'].forEach((k) => {
        ids[k] = headers[colByKey[k]] ? fromLog[k] : null;
      });
      const changed = fieldKeys.filter((k) => headers[colByKey[k]]);
      const out = {
        date: value.date,
        row: logRow,
        fields,
        changed: changed.length ? changed : fieldKeys,
        dayState: headers[colByKey.dayState] && fromLog.dayState ? fromLog.dayState : null,
        ids,
        writeId: existing.id,
        deduplicated: true,
      };
      if (value.fields.waterDeltaL !== undefined) out.waterDeltaL = Math.round(value.fields.waterDeltaL * 1000) / 1000;
      if (existing.undone) out.undone = true;
      return out;
    }
    if (op === 'workout.upsert') {
      const d = Dates.fromKey(value.date);
      const all = Workouts.rows();
      const ctx = SheetApi.exCtx_(all, true);
      const s = Workouts.sessionsOn(all, d).find((x) => Exercises.normalize(x.session) === Exercises.normalize(value.session));
      const saved = !existing.undone ? (s ? s.rows : Workouts.ofSession(all, d, value.session)) : [];
      const workoutName = Tabs.get('workouts').name;
      const logRows = existing.changes
        .filter((c) => c.tab === workoutName && c.after)
        .map((c) => Object.assign({ date: d, session: value.session }, SheetApi.rowFromAfter_('workouts', c.after)));
      const exercises = value.exercises.map((ex) => {
        const norm = Exercises.normalize(ex.name);
        const row = saved.find((r) => Exercises.normalize(r.exercise) === norm)
          || logRows.find((r) => r.exercise && Exercises.normalize(r.exercise) === norm)
          || Object.assign({ date: d, session: value.session }, SheetApi.sessionRow_(ex, null));
        return SheetApi.exercise_(row, ctx);
      });
      const effectiveRows = saved.length ? saved : logRows;
      const first = effectiveRows[0] || {};
      const state = s && !existing.undone ? s.state : (value.complete ? 'Concluído' : 'Parcial');
      const workSets = effectiveRows.reduce((sum, r) => sum + (Number(r.workSetsDone) || 0), 0);
      const workVolume = Math.round(effectiveRows.reduce((sum, r) => sum + (Number(r.workVolume) || 0), 0) * 100) / 100;
      const concluded = Workouts.sessionsOn(all, d).filter((x) => x.state === Sessions.STATE.DONE).length;
      const day = SheetApi.has_('diary') ? Days.get(d) : null;
      let next = null;
      if (state === 'Concluído') {
        try { next = Sessions.nextSession(d, all); } catch (err) { next = null; }
      }
      const out = {
        date: value.date,
        session: s ? s.session : value.session,
        state,
        plan: first.plan || null,
        objective: first.objective || null,
        phase: first.phase || null,
        exercises,
        workSets,
        workVolume,
        sessionsConcluded: day && SheetApi.isNum_(day.sessions) ? day.sessions : concluded,
        next,
        writeId: existing.id,
        deduplicated: true,
      };
      if (existing.undone) out.undone = true;
      return out;
    }
    if (op === 'measures.upsert') {
      const m = !existing.undone && SheetApi.has_('measures') ? Measures.on(value.date) : null;
      const measuresName = Tabs.get('measures').name;
      const fromLog = {};
      existing.changes.filter((c) => c.tab === measuresName && c.after).forEach((c) => {
        Object.assign(fromLog, SheetApi.rowFromAfter_('measures', c.after));
      });
      const source = m || fromLog;
      const out = {
        date: value.date,
        row: m ? m._row : null,
        fields: SheetApi.pick_(source, Object.keys(value.fields)),
        objective: (source && source.objective) || Measures.objectiveOn_(Dates.fromKey(value.date)),
        writeId: existing.id,
        deduplicated: true,
      };
      if (existing.undone) out.undone = true;
      return out;
    }
    if (op === 'profile.upsert') {
      const snap = existing.meta && existing.meta.snapshot;
      const base = snap && typeof snap === 'object' ? Object.assign({}, snap) : SheetApi.profileGet_();
      const out = Object.assign({}, base, { writeId: existing.id, deduplicated: true });
      if (existing.undone) out.undone = true;
      return out;
    }
    const targetDate = op === 'food.copy' ? value.to : value.date;
    const foodName = Tabs.get('food').name;
    const dayRows = !existing.undone && SheetApi.has_('food') ? FoodLog.rows(targetDate) : [];
    const items = existing.changes
      .filter((c) => c.tab === foodName && c.kind === 'append' && c.after)
      .map((c) => {
        const fromLog = SheetApi.rowFromAfter_('food', c.after);
        const live = fromLog.entryId ? dayRows.find((r) => r.entryId === fromLog.entryId) : null;
        return SheetApi.foodItem_(live || fromLog);
      });
    const totals = FoodLog.dayTotals(targetDate);
    const out = op === 'food.copy' ? {
      from: value.from,
      to: value.to,
      meal: value.meal,
      items,
      totals: totals ? SheetApi.pick_(totals, SheetApi.TOTAL_KEYS) : null,
      dayState: Diary.dayState(targetDate),
      writeId: existing.id,
      deduplicated: true,
    } : {
      date: value.date,
      meal: value.meal,
      items,
      totals: totals ? SheetApi.pick_(totals, SheetApi.TOTAL_KEYS) : null,
      dayState: Diary.dayState(value.date),
      writeId: existing.id,
      deduplicated: true,
    };
    if (existing.undone) out.undone = true;
    return out;
  },

  /** Computes writeState ('none' | 'unknown') for an exception caught in SheetApi.run. */
  writeStateFor_(err, phase) {
    if (err && err.writeState === 'unknown') return 'unknown';
    if (err && err.code === 'rollback_failed') return 'unknown';
    if (err && Array.isArray(err.apiErrors) && err.apiErrors.some((e) => e.code === 'rollback_failed' || e.code === 'internal')) {
      return 'unknown';
    }
    if (phase === 'committed' || phase === 'writing') return 'unknown';
    const isInternal = !(err && (err.apiErrors || err.name === 'Error'));
    if (phase === 'undo') {
      if (Undo.lastApplyState_ !== 'not_started') return 'unknown';
      return isInternal ? 'unknown' : 'none';
    }
    if (phase === 'action') {
      if (ChangeLog.lastRunState_ === 'rolled_back') return 'none';
      if (ChangeLog.lastRunState_ === 'not_started') return isInternal ? 'unknown' : 'none';
      return 'unknown';
    }
    return isInternal ? 'unknown' : 'none';
  },

  /** An exception as {ok: false, writeState, errors}. */
  error_(err, args, writeState) {
    const state = writeState === 'none' ? 'none' : 'unknown';
    if (err && err.apiErrors) {
      const hasId = args && typeof args === 'object' && args.writeId !== undefined;
      return {
        ok: false,
        writeState: state,
        errors: err.apiErrors.map((e) => Object.assign({}, e, {
          path: e.path === 'rows' ? 'args.exercises' : e.path === 'args' && hasId ? 'args.writeId' : e.path,
        })),
      };
    }
    const message = err && err.message ? err.message : String(err);
    if (err && err.code === 'rollback_failed') return SheetApi.fail_('', 'rollback_failed', message, 'unknown');
    if (/^Outra alteração está em andamento/.test(message)) return SheetApi.fail_('', 'unavailable', message, state);
    if (err && err.name === 'Error') return SheetApi.fail_('args', 'rejected', message, state);
    console.error(err);
    return SheetApi.fail_('', 'internal', message, state);
  },

  fail_(path, code, message, writeState) {
    const state = writeState === 'none' ? 'none' : 'unknown';
    return { ok: false, writeState: state, errors: [{ path, code, message }] };
  },

  /* Action labels (Log "Ação"): readable text + the op summary as JSON ------------------------- */

  label_(meta) {
    const day = Dates.format(meta.date || meta.to);
    const text = meta.op === 'diary.upsert' ? `Diário ${day}`
      : meta.op === 'workout.upsert' ? `treino ${meta.session} ${day}`
        : meta.op === 'measures.upsert' ? `Medidas ${day}`
          : meta.op === 'profile.upsert' ? `Perfil ${day}`
            : meta.op === 'food.copy' ? `cópia alimentação ${Dates.format(meta.from)} → ${day}`
              : `alimentação ${meta.meal} ${day}`;
    return `${SheetApi.LABEL_PREFIX} ${text} ${JSON.stringify(meta)}`;
  },

  /** {text, meta} of a Log label; meta null for actions not made by this API (menu, Hoje). */
  parseLabel_(label) {
    const s = String(label === null || label === undefined ? '' : label);
    const i = s.indexOf(' {"op":');
    if (s.indexOf(SheetApi.LABEL_PREFIX) === 0 && i > 0) {
      try {
        return { text: s.slice(0, i), meta: JSON.parse(s.slice(i + 1)) };
      } catch (err) {
        // a hand-edited label: fall through
      }
    }
    return { text: s, meta: null };
  },

  /* Serialisation ------------------------------------------------------------------------------ */

  has_(id) {
    return !!Tabs.findSheet(id);
  },

  isNum_(v) {
    return typeof v === 'number' && isFinite(v);
  },

  /** Picks keys of a row object; dates as yyyy-MM-dd, empty as null. */
  pick_(row, keys) {
    const out = {};
    keys.forEach((k) => {
      const v = row ? row[k] : null;
      out[k] = v instanceof Date ? Dates.key(v) : (v === undefined ? null : v);
    });
    return out;
  },

  /** Only the keys whose value is present. */
  compact_(obj) {
    const out = {};
    Object.keys(obj).forEach((k) => { if (obj[k] !== null && obj[k] !== undefined) out[k] = obj[k]; });
    return out;
  },

  pair_(kg, reps) {
    return SheetApi.isNum_(kg) && SheetApi.isNum_(reps) ? { kg, reps } : null;
  },

  work_(sets) {
    return sets.map((s) => ({ kg: s.kg, reps: s.reps, rir: s.rir }));
  },

  /**
   * Context for exercise_: the exercise catalogue, a plan cache and, when `withPrevious`, the
   * work-set history index (Progression.index) used for `previous` / `comparison`.
   */
  exCtx_(all, withPrevious) {
    return { catalogue: Exercises.list(), plans: {}, index: withPrevious ? Progression.index(all) : null };
  },

  /**
   * A Registro de treino row as the API exercise shape: warm-up and feeder apart, `work` = the
   * work sets done (the only ones in volume and comparison). With ctx.index, also the previous
   * session of the exercise before the row's date and Progression.compare's verdict.
   */
  exercise_(row, ctx) {
    const entry = Progression.entry(row);
    const planId = row.plan ? String(row.plan) : '';
    if (planId && !(planId in ctx.plans)) {
      const v = SheetApi.has_('plans') ? Plans.get(planId) : null;
      ctx.plans[planId] = v ? v.rows : [];
    }
    const out = SheetApi.compact_({
      name: String(row.exercise).trim(),
      group: Exercises.groupOf(row.exercise, planId ? ctx.plans[planId] : [], ctx.catalogue),
      equipment: row.equipment,
      warmup: SheetApi.pair_(row.warmupKg, row.warmupReps),
      feeder: SheetApi.pair_(row.feederKg, row.feederReps),
    });
    out.work = SheetApi.work_(entry.sets);
    out.workSets = SheetApi.isNum_(row.workSetsDone) ? row.workSetsDone : entry.sets.length;
    out.volume = SheetApi.isNum_(row.workVolume) ? row.workVolume : null;
    out.prescription = SheetApi.isNum_(row.workSetsPrescribed) || SheetApi.isNum_(row.repsMin)
      ? { sets: row.workSetsPrescribed, repsMin: row.repsMin, repsMax: row.repsMax } : null;
    Object.assign(out, SheetApi.compact_({ pain: row.pain, note: row.note }));
    if (ctx.index) {
      const prev = Progression.previous(ctx.index[Exercises.normalize(row.exercise)] || [], row.date);
      out.previous = prev ? {
        date: Dates.key(prev.date), session: prev.session, work: SheetApi.work_(prev.sets),
        volume: Math.round(prev.volume * 100) / 100, equipment: prev.equipment,
      } : null;
      out.comparison = prev ? Progression.compare(prev, entry) : null;
    }
    return out;
  },

  FOOD_KEYS: ['entryId', 'meal', 'food', 'qty', 'unit', 'kcal', 'protein', 'carbs', 'fat', 'fiber', 'calc', 'source', 'check', 'favorite', 'note'],
  TOTAL_KEYS: ['kcal', 'protein', 'carbs', 'fat', 'fiber', 'noCalcItems', 'estimatedItems'],

  foodItem_(row) {
    const out = SheetApi.pick_(row, SheetApi.FOOD_KEYS);
    out.calc = FoodLog.kind(row);
    return out;
  },

  /* catalog ------------------------------------------------------------------------------------ */

  catalog_() {
    // Milliseconds each step took, returned as `timings` so a slow catalog can be traced to a step.
    const timings = {};
    const started = Date.now();
    const lap = (name, fn) => {
      const t = Date.now();
      const value = fn();
      timings[name] = (timings[name] || 0) + (Date.now() - t);
      return value;
    };
    const today = Dates.today();
    const plan = lap('plan', () => (SheetApi.has_('plans') ? Plans.on(today) : null));
    const trainingPhase = lap('trainingPhase', () => Sessions.phaseOn(today, plan));
    const all = lap('workouts', () => Workouts.rows());
    const idx = lap('index', () => Progression.index(all));
    const concluded = lap('concludedSessions', () => Workouts.concluded(all, today));
    let next = null;
    try { next = lap('nextSession', () => Sessions.nextSession(today, all, concluded)); } catch (err) { next = null; }
    let lastWorkout = null;
    if (all.length) {
      const last = all.slice().sort((a, b) => Dates.compare(a.date, b.date) || a._row - b._row)[all.length - 1];
      const s = Workouts.sessionsOn(all, last.date).find((x) => Exercises.normalize(x.session) === Exercises.normalize(last.session));
      lastWorkout = { date: Dates.key(last.date), session: s.session, state: s.state };
    }
    const todayRow = lap('diary', () => (SheetApi.has_('diary') ? Days.get(today) : null));
    let todayDiary = null;
    let todayTotals = null;
    if (todayRow) {
      todayDiary = SheetApi.compact_(SheetApi.pick_(todayRow, Object.keys(Diary.FIELDS)));
      if (!Object.keys(todayDiary).length) todayDiary = null;
      const t = SheetApi.compact_(SheetApi.pick_(todayRow, SheetApi.TOTAL_KEYS));
      if (Object.keys(t).length) todayTotals = t;
    }
    const foodRows = lap('foodsRead', () => (SheetApi.has_('foods') ? Foods.all() : []));
    const result = {
      today: Dates.key(today),
      timezone: Config.timezone(),
      client: { name: Config.get('client.name') },
      phase: lap('phase', () => SheetApi.phase_(today)),
      trainingPhase,
      sessions: lap('sessions', () => Sessions.names(today)),
      rotation: lap('rotation', () => Sessions.rotation(today)),
      rotationMode: Sessions.mode(),
      nextSession: next,
      lastWorkout,
      todayDiary,
      todayTotals,
      weeklySessions: lap('weeklySessions', () => SheetApi.weeklySessions_(concluded, today)),
      progressionSuggestions: lap('suggestions', () => (SheetApi.has_('plans') ? Progression.suggestions(today) : [])),
      recentGroups: lap('recentGroups', () => SheetApi.recentGroups_(all, today)),
      exercises: lap('exercises', () => Exercises.known(today).map((e) => ({ name: e.name, group: e.group }))),
      plan: lap('planRows', () => (plan ? plan.rows : []).filter((r) => r.exercise !== null).map((r) => {
        const p = Sessions.prescription(r, trainingPhase);
        const prev = Progression.previous(idx[Exercises.normalize(r.exercise)] || [], today);
        const lastWork = prev ? {
          date: Dates.key(prev.date),
          session: prev.session,
          work: SheetApi.work_(prev.sets),
          text: Progression.setsText(prev.sets),
        } : null;
        return Object.assign({ session: r.session, exercise: r.exercise, group: r.group }, p, {
          prescription: Sessions.prescriptionText(p),
          lastWork,
        });
      })),
      foods: lap('foods', () => foodRows.map((f) => String(f.name).trim())),
      foodTable: lap('foodTable', () => foodRows.filter((f) => Foods.isValid(f)).map((f) => [
        String(f.name).trim(), f.baseUnit, f.baseQty, f.kcal, f.protein, f.carbs, f.fat,
        Foods.key_(f.householdUnit) ? f.householdUnit : null,
        Foods.key_(f.householdUnit) ? f.perHousehold : null,
      ])),
      favorites: lap('favorites', () => (SheetApi.has_('favorites') && SheetApi.has_('ingredients') ? Favorites.names() : [])),
      meals: FoodLog.MEALS.slice(),
      units: Units.LIST.slice(),
      foodLog: Tabs.ENUMS.FOOD_LOG.slice(),
      recent: lap('recent', () => SheetApi.recent_()),
    };
    timings.total = Date.now() - started;
    result.timings = timings;
    return result;
  },

  /** Concluded sessions per Monday-based week, oldest first, with the current week through today. */
  weeklySessions_(concluded, today) {
    const counts = [0, 0, 0, 0];
    const start = Dates.addDays(Dates.weekStart(today), -7 * (counts.length - 1));
    concluded.forEach(({ date }) => {
      const week = Math.floor(Dates.diffDays(start, date) / 7);
      if (week >= 0) counts[week] += 1;
    });
    return counts;
  },

  /** How many days, ending today, catalog.recentGroups covers. */
  RECENT_GROUP_DAYS: 7,

  /**
   * Work sets per muscle group over the last RECENT_GROUP_DAYS days (today included), for the
   * body map: [{group, sets}], most sets first. A partial session's sets count (they were done);
   * an exercise with no group anywhere (Exercícios, then its plan row) is left out.
   */
  recentGroups_(rows, today) {
    const start = Dates.addDays(today, 1 - SheetApi.RECENT_GROUP_DAYS);
    const catalogue = Exercises.list();
    const plans = {};
    const planRows = (id) => {
      if (!id || !SheetApi.has_('plans')) return [];
      if (!(id in plans)) { const v = Plans.get(String(id)); plans[id] = v ? v.rows : []; }
      return plans[id];
    };
    const by = {};
    rows.filter((r) => Dates.within(r.date, start, today)).forEach((r) => {
      const sets = Progression.workSets(r).length;
      const group = sets ? Exercises.groupOf(r.exercise, planRows(r.plan), catalogue) : null;
      if (group) by[group] = (by[group] || 0) + sets;
    });
    return Object.keys(by)
      .map((group) => ({ group, sets: by[group] }))
      .sort((x, y) => y.sets - x.sets || (x.group < y.group ? -1 : 1));
  },

  /** Actions of the last RECENT_MINUTES not undone, newest first (bot writes carry their summary). */
  recent_() {
    if (!SheetApi.has_('log')) return [];
    const since = Date.now() - SheetApi.RECENT_MINUTES * 60 * 1000;
    return ChangeLog.actions()
      .filter((a) => !a.undone && a.at instanceof Date && a.at.getTime() >= since)
      .reverse()
      .map((a) => {
        const p = SheetApi.parseLabel_(a.label);
        return Object.assign({ writeId: a.id, at: a.at.toISOString(), action: p.text }, SheetApi.publicMeta_(p.meta));
      });
  },

  /* phase.get ---------------------------------------------------------------------------------- */

  OBJECTIVE_KEYS: ['id', 'name', 'analysisType', 'start', 'end', 'status', 'startWeightKg', 'startWaistCm', 'expectation',
    'weightRateMinPct', 'weightRateMaxPct', 'reason', 'reviewer'],
  GOAL_KEYS: ['id', 'start', 'end', 'status', 'kcal', 'protein', 'proteinMin', 'proteinMax', 'fat', 'carbs', 'fiber',
    'kcalTolerance', 'fatTolerance', 'strengthPerWeek', 'cardioPerWeek', 'activitiesPerWeek', 'stepsPerDay', 'bmr', 'tdee'],

  /** Ids and targets in force on `date` (never the current ones), plus the latest stored recommendation. */
  phase_(date) {
    const on = (repo) => (SheetApi.has_(repo.tab) ? repo.on(date) : null);
    const o = on(Objectives);
    const g = on(Goals);
    const p = on(Plans);
    const objective = o ? SheetApi.pick_(Object.assign({}, o.fields, { id: o.id, start: o.start, end: o.end, status: o.status }), SheetApi.OBJECTIVE_KEYS) : null;
    if (objective) {
      const rule = Rules.resolve(o.fields.analysisType);
      objective.label = rule && rule.rule ? rule.rule.label : null;
      objective.days = Dates.diffDays(o.start, date) + 1;
      objective.weeks = Math.floor((objective.days - 1) / 7) + 1;
    }
    const goal = g ? SheetApi.pick_(Object.assign({}, g.fields, { id: g.id, start: g.start, end: g.end, status: g.status }), SheetApi.GOAL_KEYS) : null;
    if (goal) goal.waterL = SheetApi.waterGoalL_();
    const plan = p ? {
      id: p.id, start: Dates.key(p.start), end: p.end ? Dates.key(p.end) : null, status: p.status,
      sessions: Sessions.planSessions(date), trainingPhase: Sessions.phaseOn(date, p),
    } : null;
    return { date: Dates.key(date), objective, goal, plan, recommendation: SheetApi.lastRecommendation_(date, o ? o.id : null) };
  },

  /** Latest stored Semanas analysis of the objective up to the week of `date`, or null. */
  lastRecommendation_(date, objectiveId) {
    if (!objectiveId || !SheetApi.has_('weeks')) return null;
    const until = Dates.key(Dates.weekStart(date));
    const rows = Weeks.list().filter((r) => r.objective === objectiveId && Dates.key(r.start) <= until);
    const r = rows[rows.length - 1];
    if (!r) return null;
    return {
      week: Dates.key(r.start), status: r.status, code: r.recommendation, reason: r.recommendationReason,
      nextReview: r.nextReview ? Dates.key(r.nextReview) : null,
    };
  },

  /* week.get ----------------------------------------------------------------------------------- */

  /**
   * The Semanas row of the week containing `date`: the stored row of a closed week (frozen
   * values), or the running week (or a closed week never stored) analysed now without writing.
   */
  week_(date) {
    const start = Dates.weekStart(date);
    const closed = Dates.compare(Dates.weekEnd(start), Dates.today()) < 0;
    const stored = SheetApi.has_('weeks') ? Weeks.stored(start) : null;
    let row;
    let source;
    if (stored && closed) {
      row = stored;
      source = 'stored';
    } else {
      row = Weeks.toRow_(Weeks.analyze(start));
      source = 'computed';
    }
    const out = SheetApi.pick_(row, Tabs.columns('weeks').map((c) => c.key));
    out.computedAt = row.computedAt instanceof Date ? row.computedAt.toISOString() : null;
    return Object.assign({ source, closed }, out);
  },

  /* diary ---------------------------------------------------------------------------------------- */

  diaryUpsert_(v) {
    const r = Diary.save(v.date, v.fields);
    const day = Days.get(v.date);
    const fieldKeys = Object.keys(v.fields).map((k) => (k === 'waterDeltaL' ? 'waterL' : k));
    const fields = SheetApi.pick_(day, fieldKeys);
    const ids = day ? SheetApi.pick_(day, ['objective', 'goal', 'plan']) : Days.idsOn(Dates.fromKey(v.date));
    const out = { date: v.date, row: r.row, fields, changed: r.changed, dayState: r.dayState, ids };
    if (v.fields.waterDeltaL !== undefined) out.waterDeltaL = Math.round(v.fields.waterDeltaL * 1000) / 1000;
    return out;
  },

  /** A Diário row: date, ids, the typed fields present, food totals and state. */
  dayRow_(row) {
    const out = { date: Dates.key(row.date) };
    Object.assign(out, SheetApi.compact_(SheetApi.pick_(row, Object.keys(Diary.FIELDS))));
    Object.assign(out, SheetApi.compact_(SheetApi.pick_(row, SheetApi.TOTAL_KEYS.concat(['sessions']))));
    out.dayState = Diary.dayState(row);
    out.ids = SheetApi.pick_(row, ['objective', 'goal', 'plan']);
    return out;
  },

  diaryRange_(from, to) {
    return Diary.rows()
      .filter((r) => r.date && Dates.within(r.date, from, to))
      .sort((a, b) => Dates.compare(a.date, b.date))
      .map((r) => SheetApi.dayRow_(r));
  },

  /* workouts ------------------------------------------------------------------------------------- */

  /** Request exercise → Hoje-style row for Sessions.save_; absent warm-up/feeder/pain/note keep what was saved. */
  sessionRow_(ex, saved) {
    const keep = (k) => (saved ? saved[k] : null);
    const w = ex.work || [];
    const row = {
      exercise: ex.name,
      warmupKg: ex.warmup ? ex.warmup.kg : keep('warmupKg'),
      warmupReps: ex.warmup ? ex.warmup.reps : keep('warmupReps'),
      feederKg: ex.feeder ? ex.feeder.kg : keep('feederKg'),
      feederReps: ex.feeder ? ex.feeder.reps : keep('feederReps'),
      work1Kg: w[0] ? w[0].kg : null,
      work1Reps: w[0] ? w[0].reps : null,
      rir1: w[0] && w[0].rir !== undefined ? w[0].rir : null,
      work2Kg: w[1] ? w[1].kg : null,
      work2Reps: w[1] ? w[1].reps : null,
      rir2: w[1] && w[1].rir !== undefined ? w[1].rir : null,
      pain: ex.pain !== undefined ? ex.pain : keep('pain'),
      note: ex.note !== undefined ? ex.note : keep('note'),
    };
    if (ex.equipment !== undefined) row.equipment = ex.equipment;
    return row;
  },

  workoutUpsert_(v) {
    const d = Dates.fromKey(v.date);
    const before = Workouts.rows();
    const rows = v.exercises.map((ex) => {
      const saved = Workouts.ofSession(before, d, v.session).find((r) => Exercises.normalize(r.exercise) === Exercises.normalize(ex.name));
      return SheetApi.sessionRow_(ex, saved || null);
    });
    const res = v.complete ? Sessions.complete(d, v.session, rows) : Sessions.savePartial(d, v.session, rows);
    const all = Workouts.rows();
    const ctx = SheetApi.exCtx_(all, true);
    const saved = Workouts.ofSession(all, d, res.session);
    const exercises = v.exercises.map((ex) => {
      const row = saved.find((r) => Exercises.normalize(r.exercise) === Exercises.normalize(ex.name));
      return SheetApi.exercise_(row, ctx);
    });
    return {
      date: v.date, session: res.session, state: res.state, plan: res.plan, objective: res.objective, phase: res.phase,
      exercises, workSets: res.workSets, workVolume: res.workVolume, sessionsConcluded: res.sessionsConcluded, next: res.next,
    };
  },

  /** Sessions of a date: [{session, state, plan, phase, exercises}]. */
  sessions_(all, date) {
    const ctx = SheetApi.exCtx_(all, true);
    return Workouts.sessionsOn(all, date).map((s) => ({
      session: s.session, state: s.state, plan: s.rows[0].plan, phase: s.rows[0].phase,
      exercises: s.rows.map((r) => SheetApi.exercise_(r, ctx)),
    }));
  },

  workoutRange_(from, to) {
    const all = Workouts.rows();
    const ctx = SheetApi.exCtx_(all, false);
    return all
      .filter((r) => Dates.within(r.date, from, to))
      .sort((a, b) => Dates.compare(a.date, b.date) || a._row - b._row)
      .map((r) => Object.assign({ date: Dates.key(r.date), session: String(r.session).trim(), state: r.sessionState, plan: r.plan },
        SheetApi.exercise_(r, ctx)));
  },

  exerciseHistory_(name, limit) {
    const entries = Progression.history(name).slice().reverse().slice(0, limit);
    return {
      name,
      group: Exercises.groupOf(name, [], Exercises.list()),
      sessions: entries.map((e) => ({
        date: Dates.key(e.date), session: e.session, plan: e.plan, state: e.state, equipment: e.equipment,
        work: SheetApi.work_(e.sets), volume: Math.round(e.volume * 100) / 100,
      })),
    };
  },

  /* food ------------------------------------------------------------------------------------------ */

  foodAdd_(v) {
    const rows = [];
    v.items.forEach((it) => {
      let r;
      if (it.kind === 'food') {
        r = FoodLog.add({ date: v.date, meal: v.meal, food: it.food, qty: it.qty, unit: it.unit, measure: it.measure, note: it.note });
      } else if (it.kind === 'favorite') {
        r = FoodLog.addFavorite({ date: v.date, meal: v.meal, name: it.favorite, portions: it.portions });
      } else {
        r = FoodLog.addNoCalc({ date: v.date, meal: v.meal, description: it.description, qty: it.qty, unit: it.unit, note: it.note });
      }
      rows.push(...r.rows);
    });
    const totals = FoodLog.dayTotals(v.date);
    return {
      date: v.date, meal: v.meal,
      items: rows.map((row) => SheetApi.foodItem_(Tabs.readRow('food', row))),
      totals: totals ? SheetApi.pick_(totals, SheetApi.TOTAL_KEYS) : null,
      dayState: Diary.dayState(v.date),
    };
  },

  foodCopy_(v) {
    const r = FoodLog.copy({ from: v.from, to: v.to, meal: v.meal });
    const totals = FoodLog.dayTotals(v.to);
    return {
      from: v.from,
      to: v.to,
      meal: v.meal,
      items: r.rows.map((row) => SheetApi.foodItem_(Tabs.readRow('food', row))),
      totals: totals ? SheetApi.pick_(totals, SheetApi.TOTAL_KEYS) : null,
      dayState: Diary.dayState(v.to),
    };
  },

  foodsSeed_(v) {
    const existing = Foods.all();
    const seen = {};
    existing.forEach((f) => { seen[Foods.key_(f.name)] = true; });
    const toInsert = [];
    v.foods.forEach((f) => {
      const k = Foods.key_(f.name);
      if (!k || seen[k]) return;
      seen[k] = true;
      toInsert.push(Object.assign({}, f, { valid: Foods.validity(f) }));
    });
    if (toInsert.length) {
      Tabs.appendMany('foods', toInsert);
      if (typeof Setup !== 'undefined' && Setup.refreshValidationLists) Setup.refreshValidationLists();
    }
    return { added: toInsert.length, skipped: v.foods.length - toInsert.length, total: existing.length + toInsert.length };
  },

  /* measures -------------------------------------------------------------------------------------- */

  measuresUpsert_(v) {
    const row = Measures.save(v.date, v.fields);
    const saved = Measures.on(v.date);
    return {
      date: v.date,
      row,
      fields: SheetApi.pick_(saved, Object.keys(v.fields)),
      objective: saved ? saved.objective : Measures.objectiveOn_(Dates.fromKey(v.date)),
    };
  },

  /* profile --------------------------------------------------------------------------------------- */

  PROFILE_MEASURE_KEYS: ['waistCm', 'hipCm', 'chestCm', 'armCm', 'thighCm'],
  OBJECTIVE_SKIP_INHERIT: ['id', 'start', 'end', 'status'],
  GOAL_SKIP_INHERIT: ['id', 'start', 'end', 'status', 'bmr', 'bmrMethod', 'activityFactor', 'tdee'],

  waterGoalL_() {
    try {
      return Config.get('routine.waterGoalL');
    } catch (err) {
      return null;
    }
  },

  inheritVersionFields_(tabId, fields, skipKeys) {
    const out = {};
    if (!fields) return out;
    Tabs.columns(tabId).forEach((col) => {
      if (skipKeys.indexOf(col.key) >= 0) return;
      if (fields[col.key] !== undefined && fields[col.key] !== null) out[col.key] = fields[col.key];
    });
    return out;
  },

  latestMeasures_() {
    if (!SheetApi.has_('measures')) return null;
    const rows = Measures.list();
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      if (SheetApi.PROFILE_MEASURE_KEYS.some((k) => SheetApi.isNum_(r[k]))) {
        return Object.assign({ date: Dates.key(r.date) }, SheetApi.pick_(r, SheetApi.PROFILE_MEASURE_KEYS));
      }
    }
    return null;
  },

  profileGet_() {
    const today = Dates.today();
    const phase = SheetApi.phase_(today);
    const latestWeight = SheetApi.has_('diary') ? Diary.latestWeight(today) : null;
    const startWeightKg = Config.get('client.startWeightKg');
    const cfgStrength = Config.get('routine.strengthPerWeek');
    const cfgCardio = Config.get('routine.cardioPerWeek');
    const waterL = SheetApi.waterGoalL_();
    const objective = phase.objective ? {
      id: phase.objective.id,
      name: phase.objective.name,
      analysisType: phase.objective.analysisType,
      label: phase.objective.label,
      start: phase.objective.start,
      status: phase.objective.status,
    } : null;
    return {
      today: Dates.key(today),
      profile: {
        name: Config.get('client.name'),
        heightCm: Config.get('client.heightCm'),
        startWeightKg,
        weightKg: latestWeight ? latestWeight.weightKg : startWeightKg,
        weightDate: latestWeight ? Dates.key(latestWeight.date) : null,
        measures: SheetApi.latestMeasures_(),
      },
      objective,
      routine: {
        strengthPerWeek: cfgStrength !== null ? cfgStrength : (phase.goal ? phase.goal.strengthPerWeek : null),
        cardioPerWeek: cfgCardio !== null ? cfgCardio : (phase.goal ? phase.goal.cardioPerWeek : null),
      },
      goals: {
        id: phase.goal ? phase.goal.id : null,
        start: phase.goal ? phase.goal.start : null,
        kcal: phase.goal ? phase.goal.kcal : null,
        protein: phase.goal ? phase.goal.protein : null,
        carbs: phase.goal ? phase.goal.carbs : null,
        fat: phase.goal ? phase.goal.fat : null,
        waterL,
      },
    };
  },

  profileUpsert_(v) {
    const day = Dates.fromKey(v.date);
    const changed = { config: [], objective: null, goal: null, diary: false, measures: false };
    const setConfigIfChanged = (key, value) => {
      if (value === undefined) return;
      let cur;
      try {
        cur = Config.get(key);
      } catch (err) {
        cur = undefined;
      }
      if (cur === undefined || !Tabs.sameCell(cur, value)) {
        Config.set(key, value);
        changed.config.push(key);
      }
    };

    if (v.profile) {
      if (v.profile.name !== undefined) setConfigIfChanged('client.name', v.profile.name);
      if (v.profile.heightCm !== undefined) setConfigIfChanged('client.heightCm', v.profile.heightCm);
      if (v.profile.startWeightKg !== undefined) {
        setConfigIfChanged('client.startWeightKg', v.profile.startWeightKg);
      } else if (v.profile.weightKg !== undefined && Config.get('client.startWeightKg') === null) {
        setConfigIfChanged('client.startWeightKg', v.profile.weightKg);
      }
      if (v.profile.weightKg !== undefined) {
        const diaryRes = Diary.save(v.date, { weightKg: v.profile.weightKg });
        if (diaryRes.changed.length) changed.diary = true;
      }
    }

    if (v.routine) {
      if (v.routine.strengthPerWeek !== undefined) setConfigIfChanged('routine.strengthPerWeek', v.routine.strengthPerWeek);
      if (v.routine.cardioPerWeek !== undefined) setConfigIfChanged('routine.cardioPerWeek', v.routine.cardioPerWeek);
    }

    if (v.goals && v.goals.waterL !== undefined) {
      setConfigIfChanged('routine.waterGoalL', v.goals.waterL);
    }

    const beforeObj = SheetApi.has_('objectives') ? Objectives.on(day) : null;
    const beforeGoal = SheetApi.has_('goals') ? Goals.on(day) : null;
    const beforePlan = SheetApi.has_('plans') ? Plans.on(day) : null;
    const beforeIds = {
      objective: beforeObj ? beforeObj.id : null,
      goal: beforeGoal ? beforeGoal.id : null,
      plan: beforePlan ? beforePlan.id : null,
    };

    let activeObjId = beforeIds.objective;
    let activeGoalId = beforeIds.goal;
    let createdObjRow = null;

    if (v.objective && SheetApi.has_('objectives')) {
      const rule = Rules.resolve(v.objective.analysisType);
      const defaultName = rule && rule.rule ? rule.rule.label : v.objective.analysisType;
      const nextName = v.objective.name !== undefined ? v.objective.name : defaultName;
      const sameType = beforeObj && beforeObj.fields.analysisType === v.objective.analysisType;
      const sameName = beforeObj && (v.objective.name === undefined || String(beforeObj.fields.name || '').trim() === nextName);
      if (!beforeObj || !sameType || !sameName) {
        const latestObj = Objectives.latest();
        if (beforeObj && latestObj && beforeObj.id === latestObj.id && Dates.sameDay(beforeObj.start, day)) {
          const objPatch = {
            analysisType: v.objective.analysisType,
            name: nextName,
          };
          if (v.objective.reason !== undefined) objPatch.reason = v.objective.reason;
          Tabs.update('objectives', beforeObj.rows[0]._row, objPatch);
          changed.objective = 'updated';
        } else {
          const inheritedObj = SheetApi.inheritVersionFields_(
            'objectives',
            beforeObj ? beforeObj.fields : null,
            SheetApi.OBJECTIVE_SKIP_INHERIT,
          );
          const objFields = Object.assign(inheritedObj, {
            name: nextName,
            analysisType: v.objective.analysisType,
            reason: v.objective.reason || 'Perfil atualizado no app',
          });
          if (v.routine && v.routine.strengthPerWeek !== undefined) {
            objFields.strengthPerWeek = v.routine.strengthPerWeek;
          } else if (objFields.strengthPerWeek === undefined) {
            objFields.strengthPerWeek = Config.get('routine.strengthPerWeek');
          }
          if (v.routine && v.routine.cardioPerWeek !== undefined) {
            objFields.cardioPerWeek = v.routine.cardioPerWeek;
          } else if (objFields.cardioPerWeek === undefined) {
            objFields.cardioPerWeek = Config.get('routine.cardioPerWeek');
          }
          if (objFields.reviewer === undefined) objFields.reviewer = Config.get('client.reviewer') || null;
          if (objFields.goal === undefined && beforeGoal) objFields.goal = beforeGoal.id;
          if (objFields.plan === undefined && beforePlan) objFields.plan = beforePlan.id;
          const opened = Objectives.open(objFields, day);
          activeObjId = opened.id;
          createdObjRow = opened.rows[0];
          changed.objective = 'created';
        }
      }
    }

    const hasGoalFields = !!(v.goals && (
      v.goals.kcal !== undefined
      || v.goals.protein !== undefined
      || v.goals.carbs !== undefined
      || v.goals.fat !== undefined
    ));
    if (hasGoalFields && SheetApi.has_('goals')) {
      const nextKcal = v.goals.kcal !== undefined ? v.goals.kcal : beforeGoal.fields.kcal;
      const nextProtein = v.goals.protein !== undefined ? v.goals.protein : beforeGoal.fields.protein;
      const nextFat = v.goals.fat !== undefined ? v.goals.fat : (beforeGoal ? beforeGoal.fields.fat : null);
      const energyInputsChanged = !beforeGoal
        || !Tabs.sameCell(beforeGoal.fields.kcal, nextKcal)
        || !Tabs.sameCell(beforeGoal.fields.protein, nextProtein)
        || !Tabs.sameCell(beforeGoal.fields.fat, nextFat);
      let nextCarbs;
      if (v.goals.carbs !== undefined) {
        nextCarbs = v.goals.carbs;
      } else if ((energyInputsChanged || beforeGoal.fields.carbs === null) && SheetApi.isNum_(nextFat)) {
        nextCarbs = Energy.carbs(nextKcal, nextProtein, nextFat);
      } else {
        nextCarbs = beforeGoal ? beforeGoal.fields.carbs : null;
      }
      const nextStrength = v.routine && v.routine.strengthPerWeek !== undefined
        ? v.routine.strengthPerWeek
        : (beforeGoal ? beforeGoal.fields.strengthPerWeek : Config.get('routine.strengthPerWeek'));
      const nextCardio = v.routine && v.routine.cardioPerWeek !== undefined
        ? v.routine.cardioPerWeek
        : (beforeGoal ? beforeGoal.fields.cardioPerWeek : Config.get('routine.cardioPerWeek'));

      const sameGoal = beforeGoal
        && Tabs.sameCell(beforeGoal.fields.kcal, nextKcal)
        && Tabs.sameCell(beforeGoal.fields.protein, nextProtein)
        && Tabs.sameCell(beforeGoal.fields.fat, nextFat)
        && Tabs.sameCell(beforeGoal.fields.carbs, nextCarbs)
        && Tabs.sameCell(beforeGoal.fields.strengthPerWeek, nextStrength)
        && Tabs.sameCell(beforeGoal.fields.cardioPerWeek, nextCardio);

      if (!sameGoal) {
        const latestGoal = Goals.latest();
        if (beforeGoal && latestGoal && beforeGoal.id === latestGoal.id && Dates.sameDay(beforeGoal.start, day)) {
          const patch = {
            kcal: nextKcal,
            protein: nextProtein,
            fat: nextFat,
            carbs: nextCarbs,
            strengthPerWeek: nextStrength,
            cardioPerWeek: nextCardio,
          };
          if (v.objective && v.objective.reason !== undefined) patch.reason = v.objective.reason;
          if (activeObjId) patch.objective = activeObjId;
          Tabs.update('goals', beforeGoal.rows[0]._row, patch);
          changed.goal = 'updated';
        } else {
          const inheritedGoal = SheetApi.inheritVersionFields_(
            'goals',
            beforeGoal ? beforeGoal.fields : null,
            SheetApi.GOAL_SKIP_INHERIT,
          );
          const goalFields = Object.assign(inheritedGoal, {
            objective: activeObjId,
            kcal: nextKcal,
            protein: nextProtein,
            fat: nextFat,
            carbs: nextCarbs,
            strengthPerWeek: nextStrength,
            cardioPerWeek: nextCardio,
            reason: (v.objective && v.objective.reason) || 'Perfil atualizado no app',
          });
          if (goalFields.reviewer === undefined) goalFields.reviewer = Config.get('client.reviewer') || null;
          const weightArg = v.profile && v.profile.weightKg !== undefined ? v.profile.weightKg : undefined;
          const opened = Goals.open(goalFields, day, { weightKg: weightArg });
          if (v.goals.carbs !== undefined) {
            const savedRow = Tabs.readRow('goals', opened.rows[0]);
            if (!Tabs.sameCell(savedRow.carbs, v.goals.carbs)) {
              Tabs.update('goals', opened.rows[0], { carbs: v.goals.carbs });
            }
          }
          activeGoalId = opened.id;
          changed.goal = 'created';
        }
      }
    }

    if (createdObjRow && activeGoalId && activeGoalId !== beforeIds.goal) {
      Tabs.update('objectives', createdObjRow, { goal: activeGoalId });
    }

    if (v.profile && v.profile.measures) {
      const before = Measures.on(v.date);
      Measures.save(v.date, v.profile.measures);
      const after = Measures.on(v.date);
      if (!before || Object.keys(v.profile.measures).some((k) => !Tabs.sameCell(before[k], after ? after[k] : null))) {
        changed.measures = true;
      }
    }

    if (changed.objective || changed.goal) {
      Core.emit('phase.changed', {
        date: day,
        before: beforeIds,
        after: { objective: activeObjId, goal: activeGoalId, plan: beforeIds.plan },
      });
    }

    return Object.assign(SheetApi.profileGet_(), { changed });
  },

  /* day.get --------------------------------------------------------------------------------------- */

  day_(key) {
    const d = Dates.fromKey(key);
    const row = SheetApi.has_('diary') ? Days.get(d) : null;
    let diary = null;
    if (row) {
      diary = SheetApi.compact_(SheetApi.pick_(row, Object.keys(Diary.FIELDS)));
      if (!Object.keys(diary).length) diary = null;
    }
    const all = Workouts.rows();
    return {
      date: key,
      ids: row ? SheetApi.pick_(row, ['objective', 'goal', 'plan']) : Days.idsOn(d),
      diary,
      totals: row ? SheetApi.pick_(row, SheetApi.TOTAL_KEYS) : null,
      dayState: Diary.dayState(row),
      food: SheetApi.has_('food') ? FoodLog.rows(d).map((r) => SheetApi.foodItem_(r)) : [],
      workout: SheetApi.sessions_(all, d),
    };
  },

  /* write.undo ------------------------------------------------------------------------------------ */

  undo_(v) {
    const r = v.writeId === undefined ? Undo.last() : Undo.action(v.writeId);
    const p = SheetApi.parseLabel_(r.action);
    const out = { writeId: r.actionId, undone: Object.assign({ action: p.text, changes: r.changes }, SheetApi.publicMeta_(p.meta)) };
    if (Array.isArray(r.warnings) && r.warnings.length) out.warnings = r.warnings.slice();
    return out;
  },
};
