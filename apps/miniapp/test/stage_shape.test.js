import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ShapeCore from '../src/core.js';
import ShapeBody from '../src/body.js';

// Only absolute M/L/Q/C/Z commands are emitted by the local drawing primitives.
// A Bézier can leave the viewBox between two interior ends. Its control points
// can also be outside while the whole visible curve stays inside.
function checkPath(d, radius, point, slug) {
  let start, from;
  assert.ok(d.startsWith('M') && radius >= 0, slug);
  for (const [, command, coords] of d.matchAll(/([MLQCZ])([^MLQCZ]*)/g)) {
    const pairs = coords.trim() ? coords.trim().split(/\s+/).map(pair => pair.split(',').map(Number)) : [];
    assert.equal(pairs.length, { M: 1, L: 1, Q: 2, C: 3, Z: 0 }[command], slug);
    for (const pair of pairs) assert.ok(pair.length === 2 && pair.every(Number.isFinite), slug);
    if (command === 'M') start = pairs[0];
    const to = command === 'Z' ? start : pairs.at(-1);
    point(...to, radius, true);
    if (command === 'Q' || command === 'C') {
      const quad = command === 'Q';
      function evaluate(j, t) {
        const u = 1 - t;
        return quad ? u*u*from[j] + 2*u*t*pairs[0][j] + t*t*to[j] :
          u*u*u*from[j] + 3*u*u*t*pairs[0][j] + 3*u*t*t*pairs[1][j] + t*t*t*to[j];
      }
      for (const j of [0, 1]) {
        const p = from[j], q = pairs[0][j], r = pairs[1][j];
        // Roots of the derivative on this axis, divided by the degree.
        const a = quad ? 0 : -p + 3*q - 3*r + to[j];
        const b = (quad ? 1 : 2) * (p - 2*q + r);
        const c = q - p;
        const disc = b*b - 4*a*c;
        const roots = Math.abs(a) < 1e-9 ? (b ? [-c / b] : []) :
          disc < 0 ? [] : [(-b - Math.sqrt(disc)) / (2*a), (-b + Math.sqrt(disc)) / (2*a)];
        for (const t of roots) {
          if (t > 0 && t < 1) point(evaluate(0, t), evaluate(1, t), radius, true);
        }
      }
    }
    from = to;
  }
}

test('guide geometry catches clipped curves and stroke edges without rejecting harmless control points', () => {
  const draw = d => checkDrawing('<svg viewBox="0 0 100 100">' +
    '<polyline points="3,4 5,6" stroke-width="1"/>'.repeat(2) +
    '<path d="' + d + '" stroke-width="2"/></svg>', 'probe');
  draw('M10,50Q50,-40 90,50C110,50 90,0 30,40Z');
  assert.throws(() => draw('M10,50Q50,-49 90,50'), /fora do quadro/);
  assert.throws(() => draw('M20,12C-12,50 -30,70 40,90'), /fora do quadro/);
  assert.throws(() => draw('M20,12L100,40'), /fora do quadro/);
});

// Include stroke radii and both axes of the plates, also in the small previews.
function checkDrawing(svg, slug) {
  assert.doesNotMatch(svg, /undefined|NaN|Infinity/, slug);
  const [x, y, w, h] = svg.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  function point(cx, cy, r, path = false) {
    assert.ok((path ? r >= 0 : r > 0) && cx - r >= x && cx + r <= x + w && cy - r >= y && cy + r <= y + h,
      slug + ' fora do quadro em (' + cx + ', ' + cy + '), raio ' + r);
  }
  const lines = [...svg.matchAll(/<polyline points="([^"]+)"[^>]*stroke-width="([^"]+)"/g)];
  assert.ok(lines.length > 1, slug);
  for (const [, points, width] of lines) {
    for (const pair of points.split(' ')) {
      const [cx, cy] = pair.split(',').map(Number);
      point(cx, cy, Number(width) / 2);
    }
  }
  for (const [, cx, cy, r] of svg.matchAll(/<circle cx="([^"]+)" cy="([^"]+)" r="([^"]+)"/g)) {
    point(Number(cx), Number(cy), Number(r));
  }
  for (const [, cx, cy, rx, ry] of svg.matchAll(/<ellipse cx="([^"]+)" cy="([^"]+)" rx="([^"]+)" ry="([^"]+)"/g)) {
    assert.ok(cx - rx >= x && Number(cx) + Number(rx) <= x + w &&
      cy - ry >= y && Number(cy) + Number(ry) <= y + h, slug + ' anilha cortada');
  }
  for (const [, d, attrs] of svg.matchAll(/<path d="([^"]+)"([^>]*)>/g)) {
    const stroke = attrs.match(/stroke-width="([^"]+)"/);
    checkPath(d, stroke ? Number(stroke[1]) / 2 : 0, point, slug);
  }
}

function checkBarPath(guides, row) {
  let display, slider;
  guides.demo(row, (tag, attr) => {
    if (attr.class === 'guide-animation') display = attr;
    if (tag === 'input') slider = attr;
    return attr;
  });
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const mid = (a, b) => a.map((v, i) => (v + b[i]) / 2);
  for (let pct = 0; pct <= 100; pct++) {
    slider.value = pct;
    slider.oninput();
    const svg = display.innerHTML, label = row.slug + ' ' + pct + '%';
    checkDrawing(svg, label);
    // Each tapered upper arm is drawn between two pairs of outline points.
    // Measure the midlines in the actual SVG, including the turn of the elbow.
    let arms = 0;
    for (const [, path] of svg.matchAll(/<path d="([^"]+)"[^>]*stroke-width="1\.1"/g)) {
      const pts = [...path.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map(([, a, b]) => [+a, +b]);
      if (pts.length !== 10 || Math.abs(distance(pts[0], pts[7]) - 11.4) > 0.2) continue;
      arms++;
      assert.ok(distance(mid(pts[0], pts[7]), mid(pts[2], pts[4])) >= 6, label + ' braço encurtado');
    }
    assert.equal(arms, 2, label);
  }
}

function checkGuide(guides, row) {
  const figures = [], steps = [], captions = [];
  function element(tag, attributes) {
    const node = { appendChild() {} };
    if (tag === 'figure') figures.push(node);
    if (tag === 'figcaption') captions.push(attributes.text);
    if (tag === 'li') steps.push(attributes.text);
    return node;
  }
  guides.content(row, element);
  assert.equal(figures.length, 2, row.slug);
  if (['abdominal-prancha', 'prancha-alta', 'prancha-lateral', 'abdominal-canoa',
    'agachamento-isometrico', 'suspensao-na-barra', 'pinca-com-anilha', 'prancha-copenhagen'].includes(row.slug)) {
    assert.deepEqual(captions, ['Preparação', 'Sustentação'], row.slug);
  } else {
    assert.deepEqual(captions, ['Início', 'Movimento'], row.slug);
  }
  assert.notEqual(figures[0].innerHTML, figures[1].innerHTML, row.slug);
  for (const figure of figures) checkDrawing(figure.innerHTML, row.slug);
  const mini = guides.thumbnail(row, element).innerHTML;
  checkDrawing(mini, row.slug + ' miniatura');
  if (['supino-inclinado-barra', 'supino-reto-barra'].includes(row.slug)) checkBarPath(guides, row);
  for (const { innerHTML: svg } of figures) {
    if (['mesa-flexora', 'mesa-flexora-unilateral', 'superman', 'flexao-de-bracos', 'prancha-alta',
      'abdominal-prancha', 'remada-renegada', 'supino-reto-barra'].includes(row.slug)) {
      const head = Number(svg.match(/<polyline points="[^,]+,([\d.]+) [^"]+"[^>]*stroke-width="9"/)[1]);
      const face = svg.match(/<path d="([^"]+)"[^>]*stroke-width="1\.2"/)[1];
      const nose = Number(face.match(/L[^,]+,(-?[\d.]+)/)[1]);
      assert.ok(row.slug === 'supino-reto-barra' ? nose < head : nose > head, row.slug + ' direção do perfil');
    }
    if (row.slug === 'triceps-frances-halter') {
      const handle = svg.match(/<polyline points="([\d.]+),([\d.]+) ([\d.]+),([\d.]+)"[^>]*stroke-width="3"/);
      assert.equal(handle[1], handle[3], 'halter vertical');
      const hands = [...svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="4\.3"/g)];
      assert.equal(hands.length, 2);
      for (const [, x, y] of hands) {
        assert.ok(Math.abs(x - handle[1]) <= 4 && Math.abs(y - handle[2]) <= 3, 'mãos junto ao disco superior');
      }
    }
  }
  assert.equal(steps.length, 3, row.slug);
  assert.equal(new Set(steps).size, 3, row.slug);
  for (const step of steps) assert.ok(typeof step === 'string' && step.trim(), row.slug);
  if (row.slug === 'barra-fixa') assert.match(steps[0], /palmas para a frente/);
  if (row.slug === 'barra-fixa-supinada') assert.match(steps[0], /palmas para você/);
  if (row.slug === 'barra-fixa-neutra') assert.match(steps[0], /palmas voltadas uma para a outra/);
  return { poses: figures.map(figure => figure.innerHTML), mini, steps };
}

import { stageShape } from '../../../scripts/stage-shape.mjs';

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

test('stageShape gera pacote standalone limpo com meta shape-mode e assets PWA', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'shape-stage-test-'));
  const dest = join(baseDir, 'release');

  try {
    const release = await stageShape(dest);
    for (const [scene, count] of [['hello', 30], ['cheer', 36]]) {
      const file = join(dest, 'assets', 'shaping-' + scene);
      const still = await readFile(file + '.webp');
      const animation = await readFile(file + '-motion.webp');
      assert.equal(still.toString('ascii', 8, 12), 'WEBP');
      assert.equal(still.indexOf('ANIM'), -1, 'reduced-motion poster is still');
      const anim = animation.indexOf('ANIM');
      assert.ok(anim > 0);
      assert.equal(animation.readUInt16LE(anim + 12), 1, 'plays once');
      let frames = 0;
      for (let pos = 12; pos + 8 <= animation.length;) {
        const size = animation.readUInt32LE(pos + 4);
        if (animation.toString('ascii', pos, pos + 4) === 'ANMF') frames++;
        pos += 8 + size + (size % 2);
      }
      assert.equal(frames, count);
    }
    assert.match(release, /^[0-9a-f]{64}$/);

    const html = await readFile(join(dest, 'index.html'), 'utf8');
    assert.match(html, /<meta name="shape-mode" content="standalone">/);
    assert.doesNotMatch(html, /dev\/voice-stub\.js/);
    assert.match(html, /<script src="src\/voice\.js"><\/script>/);
    assert.doesNotMatch(html, /telegram-web-app\.js/);

    assert.equal(await exists(join(dest, 'dev/voice-stub.js')), false);
    assert.equal(await exists(join(dest, 'data/foods.taco.json')), false);
    assert.equal(await exists(join(dest, 'src/voice.js')), true, 'src/voice.js must be staged');
    assert.equal(await exists(join(dest, 'src/photo-meal.js')), true, 'src/photo-meal.js must be staged');
    assert.equal(await exists(join(dest, 'src/import.js')), true, 'src/import.js must be staged');
    assert.equal(await exists(join(dest, 'src/plan-share.js')), true, 'src/plan-share.js must be staged');
    assert.equal(await exists(join(dest, 'src/league-social.js')), true, 'src/league-social.js must be staged');
    assert.ok(html.indexOf('src/phase6-ui.js') > html.indexOf('src/league-social.js'));
    assert.equal(await exists(join(dest, 'src/league-challenges.js')), true, 'src/league-challenges.js must be staged');
    assert.ok(html.indexOf('src/app.js') > html.indexOf('src/plan-share.js'));
    assert.ok(html.indexOf('src/app.js') > html.indexOf('src/import.js'));

    for (const required of [
      'manifest.webmanifest',
      'sw.js',
      'register.js',
      'product-pilot.js', 'shaping-week.js', 'rest-delivery.js', 'muscle-view.js',
      'ean-reader.js', 'food-scanner.js', 'food-tools.js', 'assets/guide-supino-inclinado-barra.webp',
      'assets/icon-192.png',
      'assets/icon-512.png',
      'assets/plus-jakarta-sans-latin.woff2',
      'assets/shaping-hello.webp', 'assets/shaping-hello-motion.webp',
      'assets/shaping-cheer.webp', 'assets/shaping-cheer-motion.webp',
    ]) {
      assert.equal(await exists(join(dest, required)), true, `arquivo esperado ausente: ${required}`);
    }

    // Ember's stroll ships in the standalone PWA too, loaded before app.js and precached.
    assert.equal(await exists(join(dest, 'src/stroll.js')), true, 'src/stroll.js must be staged');
    assert.ok(html.indexOf('src/stroll.js') > html.indexOf('src/motion.js'));
    assert.ok(html.indexOf('src/app.js') > html.indexOf('src/stroll.js'));
    assert.equal(await exists(join(dest, 'dev/exercise-transition-proto.html')), false, 'the prototype stays out of the release');

    assert.equal(await exists(join(dest, 'src/guides.js')), true, 'src/guides.js must be staged');
    assert.ok(html.indexOf('src/app.js') > html.indexOf('src/guides.js'));

    assert.equal(await exists(join(dest, 'src/progress-photos.js')), true, 'src/progress-photos.js must be staged');
    assert.ok(html.indexOf('src/phase5-ui.js') > html.indexOf('src/progress-photos.js'));

    // Shared UI primitives (slide to confirm, sliding pill) load before every screen module.
    for (const shared of ['src/slide-confirm.js', 'src/seg-pill.js']) {
      assert.equal(await exists(join(dest, shared)), true, `${shared} must be staged`);
      assert.ok(html.indexOf(shared) > html.indexOf('src/core.js'));
      assert.ok(html.indexOf(shared) < html.indexOf('src/phase5-ui.js'));
    }

    const sw = await readFile(join(dest, 'sw.js'), 'utf8');
    const script = 'exercise-guides.js';
    assert.ok(html.indexOf(script) > html.indexOf('src/body.js'));
    assert.ok(html.indexOf(script) < html.indexOf('src/app.js'));
    assert.ok(sw.includes(script));
    const window = { ShapeCore };
    runInNewContext(await readFile(join(dest, script), 'utf8'), { window });
    const guides = window.ShapeExerciseGuides;
    const source = JSON.parse(await readFile(new URL(
      '../../../services/agent/src/agent/data/exercises.shape-br.json', import.meta.url), 'utf8'));
    assert.equal(guides.library.length, source.count);
    const equipment = ShapeCore.exerciseFacets(guides.library).equipment.map(item => item.key);
    assert.deepEqual(equipment.sort(), [...new Set(source.exercises.map(e => e.equipment))].sort());
    // Test the diagrams independently from the anatomy module, which requires a browser DOM.
    const illustrated = guides.library.filter(guides.illustrated);
    assert.deepEqual(guides.library.filter(row => !guides.illustrated(row)).map(row => row.slug).join(' '), '',
      'Cada exercício precisa ter uma demonstração offline');
    assert.equal(illustrated.length, source.count);
    const aliases = ShapeCore.pickerOptions([
      { name: 'Supino reto com barra', group: 'Peito' },
      { name: 'Supino reto com barra', group: 'Peito' },
    ], guides.library, guides.find);
    assert.equal(aliases.length, source.count);
    assert.equal(aliases[0].name, 'Supino reto com barra');
    assert.equal(aliases[0].equipment, 'barra');
    assert.ok(aliases[0].aliases.includes('Supino Reto Barra'));
    assert.ok(aliases.some(e => e.name === 'Supino Reto Halter'));
    const saved = ['Supino Reto Barra', 'Bench press', 'Supino reto com barra', 'Supino inclinado'];
    const options = ShapeCore.pickerOptions(saved.map(name => ({ name, group: 'Peito' })), guides.library, guides.find);
    assert.deepEqual(options.slice(0, saved.length).map(e => e.name), saved);
    assert.equal(options[3].equipment, '', 'A grafia genérica não identifica o equipamento');
    assert.ok(options.some(e => e.name === 'Supino Inclinado Barra'));
    assert.equal(ShapeCore.pickerOptions([{ name: 'Supino reto com barra', group: 'Costas' }],
      guides.library, guides.find).length, source.count + 1);
    // Check the real staged dictionary, including reciprocal moves between
    // previews. Names alone must never connect different angles or implements.
    const previews = new Map();
    const distinguish = [
      ['remada-baixa-triangulo', 'remada-baixa-pegada-aberta'],
      ['elevacao-pelvica', 'elevacao-pelvica-smith'],
      ['rosca-scott-barra', 'rosca-scott-barra-w'],
    ];
    const watch = new Set(distinguish.flat());
    const linked = new Set();
    const groups = new Set();
    for (const row of illustrated) {
      const sample = checkGuide(guides, row);
      if (watch.has(row.slug)) previews.set(row.slug, sample);
      const related = Array.from(guides.variants(row));
      if (!related.length) continue;
      const family = [row, ...related];
      const key = family.map(x => x.slug).sort().join(' ');
      assert.equal(new Set(family).size, family.length, row.slug);
      for (const alt of related) {
        assert.equal(guides.find(alt), alt);
        assert.equal([alt, ...guides.variants(alt)].map(x => x.slug).sort().join(' '), key, alt.slug);
      }
      linked.add(row.slug);
      groups.add(key);
    }
    for (const [base, alt] of distinguish) {
      const a = previews.get(base), b = previews.get(alt);
      assert.ok(neighbors(base).includes(alt), base + ' ↔ ' + alt);
      for (const i of [0, 1]) assert.notEqual(a.poses[i], b.poses[i], alt + ' pose ' + i);
      assert.notEqual(a.mini, b.mini, alt + ' miniatura');
      assert.notDeepEqual(a.steps, b.steps, alt + ' instruções');
    }
    assert.ok(linked.size >= 276 && groups.size >= 74);
    function neighbors(slug) {
      const row = guides.library.find(r => r.slug === slug);
      return Array.from(guides.variants(row), alt => alt.slug);
    }
    assert.deepEqual(neighbors('agachamento-bulgaro'), [
      'agachamento-bulgaro-barra', 'agachamento-bulgaro-smith', 'agachamento-bulgaro-peso-corporal',
    ]);
    assert.ok(neighbors('supino-inclinado-barra').includes('supino-inclinado-polia'));
    assert.ok(!neighbors('supino-inclinado-barra').includes('supino-reto-polia'));
    assert.ok(!neighbors('passada').includes('recuo-barra'));
    assert.deepEqual(neighbors('prancha-copenhagen'), []);
    window.ShapeBody = ShapeBody;
    for (const exercise of source.exercises) {
      const row = guides.find(exercise);
      assert.equal(row.slug, exercise.slug);
      assert.equal(row.ref, undefined);
      for (const name of [...exercise.aliasesPt, ...exercise.aliasesEn]) {
        assert.equal(guides.find({ name })?.slug, exercise.slug, name);
      }
    }
    assert.equal(guides.find({ name: 'Supino reto com barra', group: 'Pernas' }), null);
    assert.equal(guides.find({ name: 'Supino reto com barra', equipment: 'halter' }), null);
    assert.equal(guides.find({ name: 'Supino personalizado' }), null);
    assert.equal(guides.find({ name: 'constructor' }), null);
    for (const name of ['Supino Declinado Barra', 'Barra Fixa', 'Barra Fixa Supinada', 'Barra Fixa Neutra',
      'Cadeira Abdutora', 'Ponte de Glúteo', 'Desenvolvimento Arnold', 'Rosca Scott Halter',
      'Tríceps Pulley Corda', 'Prancha Lateral', 'Abdominal Canoa', 'Abdominal Borboleta']) {
      const row = guides.find({ name });
      assert.ok(row && guides.illustrated(row), name);
    }
    assert.equal(guides.illustrated(guides.find({ name: 'Supino Reto Smith' })), true);
    const sample = JSON.parse(await readFile(new URL('../dev/sample-catalog.json', import.meta.url), 'utf8'));
    for (const { e: name, g: group } of sample.plan) {
      const row = guides.find({ name, group });
      assert.ok(row && guides.illustrated(row), name);
    }
    assert.match(sw, /src\/slide-confirm\.js/);
    assert.match(sw, /src\/seg-pill\.js/);
    assert.match(sw, /src\/progress-photos\.js/);
    assert.match(sw, /src\/guides\.js/);
    assert.match(sw, /src\/plan-share\.js/);
    assert.match(sw, /src\/league-social\.js/);
    assert.match(sw, /src\/league-challenges\.js/);
    assert.match(sw, /src\/stroll\.js/);
    assert.match(sw, /src\/voice\.js/);
    assert.match(sw, /assets\/plus-jakarta-sans-latin\.woff2/);
    assert.doesNotMatch(sw, /foods\.taco\.json/);
    assert.doesNotMatch(sw, /voice-stub\.js/);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});
