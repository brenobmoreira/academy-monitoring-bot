import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ShapeCore from '../src/core.js';
import ShapeBody from '../src/body.js';

// The renderer uses only round strokes and circles. Include the stroke radius so a
// joint whose centre is inside the frame but whose outline is cropped fails here.
function checkDrawing(svg, slug) {
  assert.doesNotMatch(svg, /undefined|NaN|Infinity/, slug);
  const [x, y, w, h] = svg.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  function point(cx, cy, r) {
    assert.ok(r > 0 && cx - r >= x && cx + r <= x + w && cy - r >= y && cy + r <= y + h,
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
  assert.equal(steps.length, 3, row.slug);
  assert.equal(new Set(steps).size, 3, row.slug);
  for (const step of steps) assert.ok(typeof step === 'string' && step.trim(), row.slug);
  if (row.slug === 'barra-fixa') assert.match(steps[0], /palmas para a frente/);
  if (row.slug === 'barra-fixa-supinada') assert.match(steps[0], /palmas para você/);
  if (row.slug === 'barra-fixa-neutra') assert.match(steps[0], /palmas voltadas uma para a outra/);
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
    for (const row of illustrated) checkGuide(guides, row);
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
