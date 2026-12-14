// Standalone only. stage-shape embeds the same public dictionary used by SQLite.
(function (root, rows) {
  'use strict';
  var C = root.ShapeCore;
  var byName = new Map();
  var movements = new Map();
  var catalogSlugs = new Set(rows.map(function (row) { return row.slug; }));
  function key(name) { return C.fold(name).replace(/(\d)°$/, '$1'); }
  rows.forEach(function (row) {
    [row.name].concat(row.aliases).forEach(function (name) {
      var k = key(name);
      if (!byName.has(k)) byName.set(k, row);
      else if (byName.get(k) !== row) byName.set(k, null);
    });
  });
  // A canonical name wins over any ambiguous nickname. Never use ranked search for a guide.
  rows.forEach(function (row) { byName.set(key(row.name), row); });
  function find(item) {
    var row = byName.get(key(item.name));
    if (!row || (item.equipment && row.equipment !== item.equipment)) return null;
    if (item.group && C.fold(item.group) !== C.fold(row.group)) {
      var body = root.ShapeBody;
      if (!body || !body.keysOf(item.group).some(function (k) { return body.keysOf(row.group).includes(k); })) return null;
    }
    return row;
  }

  function teach(slugs, pose, setup, action, back) {
    slugs.trim().split(/\s+/).forEach(function (slug) {
      if (!catalogSlugs.has(slug)) throw new Error('Exercício ausente do catálogo: ' + slug);
      if (movements.has(slug)) throw new Error('Guia duplicado: ' + slug);
      movements.set(slug, { pose: pose, steps: [setup, action, back] });
    });
  }

  teach('supino-reto-barra supino-reto-halter supino-reto-halter-pegada-neutra', 'bench',
    'Apoie os pés no chão e as costas no banco. Comece com a carga acima do peito.',
    'Desça a carga em direção ao peito, com os punhos alinhados aos cotovelos.',
    'Empurre para cima sem tirar os ombros do banco.');
  teach('supino-inclinado-barra supino-inclinado-halter supino-inclinado-halter-pegada-neutra', 'incline',
    'Apoie as costas no banco inclinado e os pés no chão. Segure a carga acima dos ombros.',
    'Desça em direção à parte alta do peito, com os antebraços verticais.',
    'Empurre para cima mantendo o tronco apoiado.');
  teach('remada-curvada-barra remada-curvada-supinada remada-curvada-halter', 'row',
    'Leve o quadril para trás e incline o tronco com a coluna neutra. Deixe os braços para baixo.',
    'Leve os cotovelos para trás, aproximando a carga do abdômen.',
    'Estenda os braços sem mudar a inclinação do tronco.');
  teach('levantamento-terra-romeno terra-romeno-halter', 'hinge',
    'Em pé, segure a carga junto às coxas. Flexione um pouco os joelhos.',
    'Leve o quadril para trás. Deslize a carga perto das pernas enquanto mantém a coluna neutra.',
    'Quando sentir alongar atrás das coxas, estenda o quadril e volte a ficar em pé.');
  teach('rosca-direta-halter rosca-direta-barra rosca-direta-barra-w rosca-martelo-halter rosca-inversa-halter rosca-inversa-barra', 'curl',
    'Fique em pé com os braços ao lado do tronco e os punhos alinhados aos antebraços.',
    'Dobre os cotovelos e aproxime a carga dos ombros sem balançar o corpo.',
    'Abaixe devagar, mantendo os cotovelos junto ao corpo.');
  teach('agachamento-livre agachamento-peso-corporal agachamento-goblet', 'squat',
    'Apoie os pés inteiros no chão. Ajuste a distância entre eles para uma base estável.',
    'Flexione quadris e joelhos juntos. Desça até onde mantiver o controle, com os joelhos na direção dos pés.',
    'Empurre o chão com os pés e estenda quadris e joelhos juntos.');
  teach('desenvolvimento-halter desenvolvimento-barra', 'press',
    'Sente-se com os pés apoiados. Posicione a carga à altura dos ombros.',
    'Empurre a carga acima da cabeça, sem arquear a lombar.',
    'Desça devagar até a posição inicial.');
  teach('elevacao-lateral-halter', 'raise',
    'Em pé, segure um halter de cada lado com os cotovelos ligeiramente flexionados.',
    'Abra os braços até a altura dos ombros, sem encolhê-los.',
    'Desça sem embalo, mantendo a mesma flexão nos cotovelos.');
  teach('puxada-alta-pronada puxada-supinada', 'pull',
    'Sente-se com as coxas sob o apoio. Segure a barra com os braços estendidos.',
    'Traga os cotovelos para baixo e a barra em direção ao alto do peito.',
    'Deixe os braços subirem devagar sem balançar o tronco.');
  teach('remada-baixa-triangulo remada-baixa-pegada-aberta', 'seatedRow',
    'Apoie os pés, mantenha os joelhos um pouco dobrados e segure o puxador à frente.',
    'Leve os cotovelos para trás e aproxime o puxador do abdômen.',
    'Estenda os braços devagar, sem arredondar as costas.');
  teach('cadeira-extensora', 'extend',
    'Alinhe os joelhos ao eixo da máquina. Ajuste o rolo na frente das pernas, acima dos tornozelos.',
    'Estenda os joelhos com controle, mantendo o quadril no assento.',
    'Volte devagar, sem deixar as placas baterem.');
  teach('cadeira-flexora', 'flex',
    'Alinhe os joelhos ao eixo da máquina. Apoie o rolo atrás das pernas, acima dos calcanhares.',
    'Dobre os joelhos para levar o rolo para baixo, mantendo o quadril apoiado.',
    'Deixe o rolo subir devagar até o início.');
  teach('mesa-flexora', 'prone',
    'Deite de bruços com os joelhos alinhados ao eixo e o rolo acima dos calcanhares.',
    'Dobre os joelhos, aproximando os calcanhares dos glúteos sem levantar o quadril.',
    'Estenda as pernas devagar, mantendo o tronco apoiado.');
  teach('leg-press-45 leg-press-horizontal', 'legPress',
    'Apoie as costas e o quadril no encosto e os pés inteiros na plataforma.',
    'Empurre a plataforma na direção dos pés, sem travar os joelhos.',
    'Dobre os joelhos na direção dos pés. Pare antes que o quadril saia do banco.');
  teach('panturrilha-em-pe panturrilha-peso-corporal', 'calf',
    'Fique em pé com a frente dos pés bem apoiada e o tronco estável.',
    'Eleve os calcanhares sem dobrar os joelhos nem girar os pés.',
    'Baixe os calcanhares com controle, sem quicar.');

  /* GUIDE_MODULES */

  // Original, static two-frame diagrams. Coordinates and colors are all local constants.
  // Side views overlay the far limbs. Front views mirror one arm around the spine.
  function frame(row, end) {
    var pose = movements.get(row.slug).pose;
    // Orange belongs to the muscle map. Motion of a limb is not muscle activation.
    var ink = 'var(--text)', active = 'var(--guide-motion)', steel = 'var(--hint)', paper = 'var(--surface)';
    var parts = [];
    function line(points, width, color) {
      parts.push('<polyline points="' + points.join(' ') + '" stroke="' + color + '" stroke-width="' + width + '"/>');
    }
    function dot(p, radius, color) {
      parts.push('<circle cx="' + p[0] + '" cy="' + p[1] + '" r="' + radius + '" fill="' + color + '"/>');
    }
    function weight(p) {
      dot(p, row.equipment === 'barra' ? 8 : 6, ink);
      dot(p, 2.5, paper);
    }
    function bench(a, b) {
      line([b, [b[0],136]], 4, steel);
      line([a,b], 7, steel);
    }
    function body(head, shoulder, hip) {
      line([head, shoulder], 7, ink);
      line([shoulder, hip], 16, ink);
      line([shoulder, [(shoulder[0]+hip[0])/2, (shoulder[1]+hip[1])/2]], 20, ink);
      dot(head, 9, ink);
    }
    function arm(shoulder, elbow, hand) {
      line([shoulder,elbow,hand], 10, paper);
      line([shoulder,elbow], 8, active);
      line([elbow,hand], 6, active);
      dot(hand, 4, active);
    }
    function leg(hip, knee, ankle, toe, moving) {
      var color = moving ? active : ink;
      line([hip,knee], 13, color);
      line([knee,ankle], 9, color);
      line([ankle,toe], 6, ink);
    }
    var hip = [66,71], shoulder = [66,32], hand, knee, ankle;
    line([[8,140],[142,140]], 2, 'var(--line-strong)');
    if (typeof pose === 'function') {
      pose({ line, dot, weight, bench, body, arm, leg, ink, active, steel, paper }, end, row);
    } else if (pose === 'bench' || pose === 'incline') {
      var inclined = pose === 'incline';
      hip = [81,99];
      shoulder = inclined ? [46,79] : [42,99];
      bench(inclined ? [20,77] : [20,110], [81,110]);
      body(inclined ? [30,70] : [24,99], shoulder, hip);
      leg(hip,[113,99],[111,136],[125,136]);
      // The forearm remains upright in this side projection. The upper arm moves out of plane.
      hand = [shoulder[0] + 9 * Number(end), shoulder[1] - 44 + 30 * Number(end)];
      arm(shoulder, [hand[0],hand[1] + 22 - Number(end)], hand);
      weight(hand);
    } else if (pose === 'row' || pose === 'hinge' || pose === 'curl' || pose === 'squat' || pose === 'calf') {
      var bent = pose === 'row' || (pose === 'hinge' && end);
      var squat = pose === 'squat' && end;
      var rise = pose === 'calf' && end;
      hip = squat ? [45,102] : bent ? [48,78] : [66,rise ? 64 : 71];
      shoulder = squat ? [65,68] : bent ? [81,57] : [66,hip[1]-39];
      body(squat ? [74,52] : bent ? [96,47] : [66,shoulder[1]-18], shoulder, hip);
      knee = squat ? [80,100] : bent ? [72,102] : [66,hip[1]+32];
      leg(hip,knee,[66,rise ? 127 : 135],[82,136],pose === 'squat' || pose === 'calf' || pose === 'hinge');
      if (pose === 'squat') {
        if (row.equipment === 'barra') {
          arm(shoulder,[shoulder[0]-9,hip[1]-19],[shoulder[0]-6,shoulder[1]]);
          weight([shoulder[0]-6,shoulder[1]]);
        } else if (row.equipment === 'halter') {
          arm(shoulder,[79,shoulder[1]+17],[82,shoulder[1]-3]);
          weight([82,shoulder[1]-3]);
        } else arm(shoulder,[88,shoulder[1]],[110,shoulder[1]]);
      } else if (pose === 'calf') {
        arm(shoulder,[67,shoulder[1]+21],[78,hip[1]]);
        if (row.equipment === 'maquina') line([[50,shoulder[1]-8],[76,shoulder[1]-8]],6,steel);
      } else {
        var rowPull = pose === 'row' && end;
        hand = rowPull ? [70,77] : bent ? [81,101] : pose === 'curl' && end ? [80,37] : [76,75];
        arm(shoulder,rowPull ? [58,58] : bent ? [81,79] : [67,54],hand);
        weight(hand);
      }
    } else if (pose === 'raise' || pose === 'press' || pose === 'pull') {
      var standing = pose === 'raise', high = pose === 'pull' ? !end : end;
      var y = standing ? 32 : 61;
      if (!standing) bench([49,111],[101,111]);
      body([75,y-18],[75,y],[75,y+39]);
      line([[63,y],[87,y]], 14, ink);
      [-1,1].forEach(function (sign) {
        function pt(x, dy) { return [75+sign*x,y+dy]; }
        leg(pt(6,39),pt(14,standing ? 71 : 42),[75+sign*15,135],[75+sign*25,136]);
        var low = pose === 'pull' ? 3 : -9;
        hand = standing ? (end ? pt(55,3) : pt(19,43)) : high ? pt(24,-42) : pt(29,low);
        arm(pt(13,0),standing ? (end ? pt(34,0) : pt(17,22)) : high ? pt(19,-21) : pt(29,low+19),hand);
        if (pose !== 'pull') weight(hand);
      });
      if (pose === 'pull') {
        line([[75,3],[75,Math.min(hand[1],30)]],2,steel);
        line([[34,hand[1]],[116,hand[1]]],5,steel);
        line([[51,94],[99,94]],6,steel);
      } else if (row.equipment === 'barra') line([[43,hand[1]],[107,hand[1]]],4,steel);
    } else if (pose === 'prone') {
      bench([24,98],[92,98]);
      body([16,84],[34,87],[70,87]);
      arm([34,87],[25,106],[10,116]);
      ankle = end ? [102,52] : [135,87];
      leg([70,87],[102,87],ankle,end ? [113,50] : [137,99],true);
      dot(end ? [110,60] : [128,79], 7, steel);
    } else if (pose === 'legPress') {
      var angled = row.slug === 'leg-press-45';
      hip = [60,105];
      line([[11,81],[52,116],[79,116]],7,steel);
      body([20,67],[33,78],hip);
      arm([33,78],[34,99],[49,112]);
      knee = angled ? (end ? [78,75] : [49,73]) : (end ? [93,99] : [80,78]);
      ankle = angled ? (end ? [105,55] : [82,77]) : (end ? [125,106] : [99,105]);
      leg(hip,knee,ankle,[ankle[0]-(angled ? 10 : 0),ankle[1]-12],true);
      var x = ankle[0]+6, y0 = ankle[1]-6;
      line([[x-(angled ? 22 : 0),y0-22],[x+(angled ? 15 : 0),y0+15]],6,steel);
    } else if (pose === 'seatedRow' || pose === 'extend' || pose === 'flex') {
      var rowing = pose === 'seatedRow';
      var straight = pose === 'extend' ? end : !end;
      hip = [46,100];
      bench([28,111],[74,111]);
      if (!rowing) line([[34,60],[34,108]],6,steel);
      body([46,43],[46,61],hip);
      ankle = rowing ? [110,102] : straight ? [113,100] : [80,134];
      leg(hip,[80,rowing ? 91 : 100],ankle,rowing || straight ? [115,87] : [94,136],!rowing);
      if (rowing) {
        hand = end ? [61,81] : [88,73];
        line([hand,[142,86]],3,steel);
        arm([46,61],end ? [39,82] : [67,67],hand);
        line([[hand[0],hand[1]-5],[hand[0],hand[1]+5]],5,ink);
      } else {
        arm([46,61],[45,82],[53,103]);
        var side = pose === 'extend' ? 9 : -9;
        dot(straight ? [105,100-side] : [80+side,127],7,steel);
      }
    } else {
      throw new Error('Posição desconhecida: ' + row.slug);
    }
    return '<svg viewBox="0 -6 150 156" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      parts.join('') + '</svg>';
  }

  function thumbnail(item, h) {
    var row = find(item);
    if (!row || !movements.has(row.slug)) return null;
    var mini = h('span', { class: 'exercise-mini', 'aria-hidden': 'true' });
    mini.innerHTML = frame(row, true); // Only trusted local drawing primitives, never catalog strings.
    return mini;
  }

  function muscleLevels(row) {
    var entries = [{ group: row.group, sets: 3 }].concat(row.secondary.map(function (g) { return { group: g, sets: 1 }; }));
    return root.ShapeBody.levels(entries);
  }

  function muscleDetail(row, h) {
    var images = [];
    if (row.slug === 'supino-inclinado-barra') {
      images.push(h('img', { class: 'guide-anatomy', src: 'assets/guide-supino-inclinado-barra.webp',
        alt: 'Supino com barra no banco inclinado. Peitorais em destaque.', width: '720', height: '720' }));
    }
    if (root.ShapeBody) {
      var levels = muscleLevels(row);
      var viewer = root.ShapeMuscleView && root.ShapeMuscleView.create(levels);
      images.push(viewer || root.ShapeBody.create(levels));
    }
    return h('div', { class: 'guide-muscles' }, h('p', {},
      h('strong', { text: 'Principal · ' + row.group }),
      row.secondary.length ? h('span', { text: 'Também trabalha ' + row.secondary.join(', ') }) : null), images);
  }

  // Only movements with a continuous path defined at the joints get a player.
  function demo(row, h) {
    var pose = movements.get(row.slug).pose;
    if (pose !== 'bench' && pose !== 'incline' &&
        !/^(supino-(reto|inclinado|declinado)-smith|rosca-punho(-inversa|-halter|-polia)?|prancha-copenhagen)$/.test(row.slug)) return null;
    var display = h('div', { class: 'guide-animation', 'aria-hidden': 'true' });
    var cycle = 0, last = 0, token = 0;
    var length = row.slug === 'prancha-copenhagen' ? 5800 : 3600;
    function stop() {
      if (token) root.cancelAnimationFrame(token);
      token = last = 0;
      play.textContent = 'Reproduzir';
    }
    function draw(progress) {
      display.innerHTML = frame(row, progress);
      slider.value = Math.round(100 * progress);
    }
    function tick(now) {
      if (!display.isConnected || !display.getClientRects().length || root.document.hidden) return stop();
      if (last) cycle = Math.min(1, cycle + Math.min(100, now - last) / length);
      last = now;
      var descent = row.slug === 'prancha-copenhagen' ? 0.30 : 0.46;
      var phase = Math.min(1, Math.min(cycle, 1 - cycle) / descent);
      draw((1 - Math.cos(Math.PI * phase)) / 2);
      if (cycle >= 1) return stop();
      token = root.requestAnimationFrame(tick);
    }
    var play = h('button', { class: 'btn-text', type: 'button', text: 'Reproduzir', onclick: function () {
      if (token) return stop();
      if (cycle >= 1) cycle = 0;
      play.textContent = 'Pausar';
      token = root.requestAnimationFrame(tick);
    } });
    var slider = h('input', { type: 'range', min: '0', max: '100', value: '0', 'aria-label': 'Posição no movimento',
      oninput: function () {
        stop();
        var progress = Number(slider.value) / 100;
        cycle = Math.acos(1 - 2 * progress) / Math.PI * (row.slug === 'prancha-copenhagen' ? 0.30 : 0.46);
        draw(progress);
      } });
    draw(0);
    return h('div', { class: 'guide-player' }, display, h('div', { class: 'guide-playback' }, play, slider));
  }

  function content(row, h) {
    var movement = movements.get(row.slug);
    var info = h('div', { class: 'exercise-info' },
      h('div', { class: 'muscle-key' },
        h('p', {}, 'Principal', h('strong', { text: row.group })),
        row.secondary.length ? h('p', {}, 'Também trabalha', h('strong', { text: row.secondary.join(', ') })) : null));
    if (root.ShapeBody) {
      var map = root.ShapeBody.create(muscleLevels(row));
      map.setAttribute('aria-hidden', 'true'); // The adjacent text explains the two intensities.
      info.prepend(map);
    }
    if (!movement) return info;
    var poses = h('div', { class: 'exercise-poses' });
    var isHold = ['abdominal-prancha', 'prancha-alta', 'prancha-lateral', 'abdominal-canoa',
      'agachamento-isometrico', 'suspensao-na-barra', 'pinca-com-anilha', 'prancha-copenhagen'].includes(row.slug);
    var labels = isHold ? ['Preparação', 'Sustentação'] : ['Início', 'Movimento'];
    labels.forEach(function (label, index) {
      var figure = h('figure');
      figure.innerHTML = frame(row, index === 1);
      figure.appendChild(h('figcaption', { text: label }));
      poses.appendChild(figure);
    });
    var grip = {
      'rosca-martelo-halter': 'Mantenha as palmas voltadas uma para a outra.',
      'rosca-inversa-barra': 'Comece com as palmas para trás.',
      'rosca-inversa-halter': 'Comece com as palmas para trás.',
      'rosca-direta-barra': 'Comece com as palmas para a frente.',
      'rosca-direta-halter': 'Comece com as palmas para a frente.',
      'puxada-supinada': 'Vire as palmas para você.',
      'puxada-alta-pronada': 'Vire as palmas para a frente.',
      'barra-fixa': 'Vire as palmas para a frente.',
      'barra-fixa-supinada': 'Vire as palmas para você.',
      'barra-fixa-neutra': 'Mantenha as palmas voltadas uma para a outra.',
      'remada-curvada-supinada': 'Segure a barra com as palmas para a frente.',
      'agachamento-livre': 'Apoie a barra na parte alta das costas, abaixo do pescoço.',
      'agachamento-goblet': 'Segure o halter junto ao peito, na vertical.',
    }[row.slug];
    if (row.slug.endsWith('pegada-neutra')) grip = 'Mantenha as palmas voltadas uma para a outra.';
    var player = demo(row, h);
    var switcher = null;
    if (player) {
      player.hidden = true;
      switcher = h('button', { class: 'btn-text guide-demo-toggle', type: 'button', text: 'Ver movimento',
        'aria-expanded': 'false', onclick: function () {
          player.hidden = !player.hidden;
          poses.hidden = !player.hidden;
          switcher.textContent = player.hidden ? 'Ver movimento' : 'Comparar posições';
          switcher.setAttribute('aria-expanded', String(!player.hidden));
          if (!player.hidden) player.querySelector('button').focus({ preventScroll: true });
        } });
    }
    return h('div', {}, info, poses, player, switcher, h('ol', {}, movement.steps.map(function (step, i) {
      return h('li', { text: !i && grip ? step + ' ' + grip : step });
    })));
  }

  root.ShapeExerciseGuides = {
    library: rows, find: find, content: content, thumbnail: thumbnail, muscleDetail: muscleDetail, demo: demo,
    illustrated: function (row) { return movements.has(row.slug); },
  };
})(window, /* CATALOG */[]);
