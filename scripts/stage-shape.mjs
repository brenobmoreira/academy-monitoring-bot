import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const miniapp = new URL('../apps/miniapp/', import.meta.url);
const read = (path) => readFile(new URL(path, miniapp));
const digest = (bytes, encoding) => createHash('sha256').update(bytes).digest(encoding);

function replaceRequired(html, pattern, replacement) {
  if (!pattern.test(html)) throw new Error('Entrada esperada ausente em index.html: ' + pattern);
  return html.replace(pattern, replacement);
}

export async function stageShape(destination) {
  let html = (await read('index.html')).toString('utf8');
  html = replaceRequired(html, /[ \t]*<script src="https:\/\/telegram\.org\/js\/telegram-web-app\.js"><\/script>\r?\n/, '');
  html = replaceRequired(html, /<script src="dev\/voice-stub\.js"><\/script>/,
    ['rest-delivery', 'ean-reader', 'food-scanner', 'food-tools', 'shaping-week', 'product-pilot', 'muscle-view', 'exercise-guides']
      .map(name => '<script src="' + name + '.js"></script>').join('\n  '));
  html = replaceRequired(html, /<\/head>/, [
    '  <meta name="shape-mode" content="standalone">',
    '  <meta name="theme-color" content="#1c1917">',
    '  <link rel="manifest" href="manifest.webmanifest">',
    '  <link rel="apple-touch-icon" href="assets/icon-192.png">',
    '  <script src="register.js" defer></script>',
    '</head>'
  ].join('\n'));
  html = replaceRequired(html, /Este Telegram está desatualizado\.[^']+/, 'Este navegador não conseguiu abrir o Shape. Atualize o navegador e tente novamente.');

  const publicFiles = new Map([
    ['index.html', Buffer.from(html)]
  ]);
  // Only the public exercise dictionary ships offline. Never snapshot an account's catalog.
  const data = new URL('../services/agent/src/agent/data/exercises.shape-br.json', import.meta.url);
  const { exercises } = JSON.parse(await readFile(data, 'utf8'));
  const dictionary = exercises.map(({ slug, name, group, secondary, equipment, aliasesPt, aliasesEn }) =>
    ({ slug, name, group, secondary, equipment, aliases: [...aliasesPt, ...aliasesEn] }));
  // Inline the listed drawing modules in the guide's closure. They share its renderer and
  // ship as a single, integrity-checked offline asset, without adding browser globals.
  const template = (await read('standalone/exercise-guides.js')).toString('utf8');
  const guideModules = [
    ['upper', 'registerUpperGuides'],
    ['lower', 'registerLowerGuides'],
    ['shoulders-biceps', 'registerShouldersBicepsGuides'],
    ['triceps-core', 'registerTricepsCoreGuides'],
    ['torso-extra', 'registerTorsoExtraGuides'],
    ['legs-extra', 'registerLegsExtraGuides'],
    ['arms-extra', 'registerArmsExtraGuides'],
    ['variants-legs', 'registerVariantsLegsGuides'],
    ['variants-torso', 'registerVariantsTorsoGuides'],
    ['variants-arms', 'registerVariantsArmsGuides'],
  ];
  const modules = await Promise.all(guideModules.map(async ([file, register]) => {
    const code = await read('standalone/exercise-guides-' + file + '.js');
    return code.toString('utf8') + '\n' + register + '(teach);';
  }));
  const guides = replaceRequired(template, /\/\* GUIDE_MODULES \*\//, () => modules.join('\n'));
  publicFiles.set('exercise-guides.js', Buffer.from(replaceRequired(guides, /\/\* CATALOG \*\/\[\]/,
    () => JSON.stringify(dictionary))));
  publicFiles.set('muscle-view.js', await read('standalone/muscle-view.js'));
  publicFiles.set('rest-delivery.js', await read('standalone/rest-delivery.js'));
  for (const name of ['ean-reader', 'food-scanner', 'food-tools', 'shaping-week', 'product-pilot']) {
    publicFiles.set(name + '.js', await read('standalone/' + name + '.js'));
  }
  const sourcePaths = [
    'styles.css', 'assets/shape.svg', 'assets/plus-jakarta-sans-latin.woff2', 'src/app.js',
    'assets/shaping-hello.webp', 'assets/shaping-hello-motion.webp',
    'assets/shaping-cheer.webp', 'assets/shaping-cheer-motion.webp', 'assets/guide-supino-inclinado-barra.webp',
    'src/avatar.js', 'src/body.js', 'src/core.js', 'src/guides.js', 'src/import.js', 'src/motion.js',
    'src/league-social.js', 'src/muscle-motion.js', 'src/phase5-ui.js', 'src/photo-meal.js', 'src/league-challenges.js', 'src/phase6-ui.js', 'src/plan-share.js', 'src/progress-photos.js', 'src/seg-pill.js', 'src/share-card.js', 'src/slide-confirm.js', 'src/stroll.js', 'src/voice.js'
  ];
  for (const path of sourcePaths) publicFiles.set(path, await read(path));
  for (const path of ['manifest.webmanifest', 'register.js', 'assets/icon-192.png', 'assets/icon-512.png']) {
    publicFiles.set(path, await read('standalone/' + path.replace(/^assets\//, '')));
  }

  const entries = [...publicFiles].flatMap(([path, bytes]) => {
    const integrity = 'sha256-' + digest(bytes, 'base64');
    return path === 'index.html'
      ? [['', integrity], ['?mode=standalone', integrity]]
      : [[path, integrity]];
  });
  const workerTemplate = (await read('standalone/sw.js')).toString('utf8');
  const release = digest(JSON.stringify([entries, workerTemplate]), 'hex');
  publicFiles.set('sw.js', workerTemplate
    .replace('__SHAPE_RELEASE__', JSON.stringify(release))
    .replace('__SHAPE_PUBLIC_FILES__', JSON.stringify(entries)));

  // Refuse any preexisting destination to keep stale files out of the release.
  await mkdir(destination);
  for (const [path, bytes] of publicFiles) {
    const target = resolve(destination, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes, { flag: 'wx' });
  }
  return release;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [destination] = process.argv.slice(2);
  if (!destination) {
    console.error('Uso: node scripts/stage-shape.mjs <diretório-novo>');
    process.exitCode = 1;
  } else {
    const release = await stageShape(resolve(destination));
    console.log('Shape standalone preparado em %s (%s)', resolve(destination), release.slice(0, 12));
  }
}
