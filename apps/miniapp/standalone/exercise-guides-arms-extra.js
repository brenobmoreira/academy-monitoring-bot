// Ombros extras, trapézio, antebraços, pegada e abdômen extra: dois quadros por movimento
// (Início e Movimento), desenhados só com as primitivas de exercise-guides.js.
// Coordenadas no viewBox 0 -6 150 156, piso em y = 140.
// Para antebraços e pegada, um quadro de detalhe ampliado mostra punho e mão quando útil.
function registerArmsExtraGuides(teach) {
  'use strict';
  var NECK = 18, TORSO = 39, UPPER = 22, FORE = 22, THIGH = 32, SHIN = 33, RAD = Math.PI / 180;

  function round(n) { return Math.round(n * 10) / 10; }
  function at(p, len, deg) {
    return [round(p[0] + len * Math.cos(deg * RAD)), round(p[1] + len * Math.sin(deg * RAD))];
  }
  function heading(a, b) { return Math.atan2(b[1] - a[1], b[0] - a[0]) / RAD; }
  function joint(a, c, l1, l2, bend) {
    var dx = c[0] - a[0], dy = c[1] - a[1], n = Math.hypot(dx, dy) || 1;
    var dist = Math.min(n, l1 + l2), x = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
    var h = Math.sqrt(Math.max(l1 * l1 - x * x, 0)), ux = dx / n, uy = dy / n;
    return [round(a[0] + ux * x - bend * uy * h), round(a[1] + uy * x + bend * ux * h)];
  }
  function reach(d, shoulder, hand, bend, k) {
    var elbow = joint(shoulder, hand, UPPER * (k || 1), FORE * (k || 1), bend);
    d.arm(shoulder, elbow, hand);
    return elbow;
  }
  function rest(d, points) {
    d.line(points, 10, d.paper);
    d.line(points, 7, d.ink);
    d.dot(points[points.length - 1], 4, d.ink);
  }
  function side(sign, x, y) { return [round(75 + sign * x), round(y)]; }
  function post(d, x) { d.line([[x, -2], [x, 136]], 4, d.steel); }
  function rail(d, x) { d.line([[x, -2], [x, 138]], 3, d.steel); }
  function cable(d, from, to) {
    d.line([from, to], 2, d.steel);
    d.dot(from, 4, d.steel);
  }
  function grip(d, hand) { d.line([[hand[0], hand[1] - 6], [hand[0], hand[1] + 6]], 5, d.ink); }
  function handle(d, hand) {
    d.dot(hand, 5.5, d.steel);
    d.dot(hand, 2, d.paper);
  }
  function kettlebell(d, hand, down) {
    var dy = down ? 8 : -8;
    d.dot([hand[0], hand[1] + dy * 0.45], 4, d.steel);
    d.dot([hand[0], hand[1] + dy * 0.45], 1.8, d.paper);
    d.dot([hand[0], hand[1] + dy], 6.5, d.ink);
  }

  // Moldura discreta para o detalhe ampliado de punho/mão.
  function insetBox(d, x, y, w, h) {
    d.line([[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]], 1.5, d.steel);
  }
  // Pequena seta de direção para movimentos curtos (punho, pinça, giro).
  function arrow(d, a, b) {
    var u = heading(a, b);
    d.line([a, b], 2, d.steel);
    d.line([at(b, 4.5, u + 145), b, at(b, 4.5, u - 145)], 2, d.steel);
  }

  var HIP = [66, 71], SHOULDER = [66, 32];
  var ELBOW = at(SHOULDER, UPPER, 87), LOW = at(ELBOW, FORE, 72), HIGH = at(ELBOW, FORE, -55);
  function standing(d, x) {
    var ox = x == null ? 66 : x;
    var hip = [ox, 71], sh = [ox, 32];
    d.body([ox, 14], sh, hip);
    d.leg(hip, [ox, 103], [ox, 135], [ox + 16, 136]);
    return { hip: hip, shoulder: sh };
  }
  function seatSide(d, back, lowBack) {
    d.bench([28, 111], [74, 111]);
    if (back) d.line([[34, lowBack ? 74 : 58], [34, 108]], 6, d.steel);
    d.leg([46, 100], [78, 100], [78, 134], [92, 136]);
    d.body([46, 43], [46, 61], [46, 100]);
  }
  // Em pé de frente com altura ajustável dos ombros (útil nos encolhimentos).
  function standFrontShrug(d, shoulderY) {
    var hip = 71;
    d.body([75, 14], [75, shoulderY], [75, hip]);
    d.line([[63, shoulderY], [87, shoulderY]], 14, d.ink);
    [-1, 1].forEach(function (s) {
      d.leg(side(s, 6, hip), side(s, 14, 103), side(s, 15, 135), side(s, 25, 136));
    });
    return function (s) { return side(s, 13, shoulderY); };
  }

  // ---------- Ombros e complexos ----------

  teach('desenvolvimento-atras-da-nuca', function (d, end) {
    // Vista lateral: no início a barra fica atrás da linha da cabeça/nuca; no alto, acima da cabeça.
    var hand = end ? [46, 17] : [34, 48];
    seatSide(d, true, true);
    reach(d, [46, 61], hand, 1);
    d.weight(hand);
  },
    'Sente-se com a coluna neutra e segure a barra além da largura dos ombros. Só faça se tiver mobilidade confortável de ombros; em caso de desconforto, prefira o desenvolvimento pela frente.',
    'Com carga moderada e controle, empurre a barra para cima a partir da altura das orelhas ou da nuca, sem projetar o pescoço à frente nem arquear a lombar.',
    'Desça devagar só até a altura em que os ombros permaneçam confortáveis, sem forçar atrás do pescoço.');

  teach('push-press', function (d, end) {
    // Em pé em escala 0,84: no início faz leve flexão de joelhos (dip) com tronco reto;
    // no movimento, estende pernas e braços empurrando a barra acima da cabeça.
    var k = 0.84, ankle = [66, 135];
    var hip = end ? [66, 81] : [60, 92];
    var knee = end ? [66, 108] : [74, 110];
    var shoulder = [hip[0], round(hip[1] - TORSO * k)];
    var hand = end ? [shoulder[0], round(shoulder[1] - (UPPER + FORE) * k + 1)] : [shoulder[0] + 9, shoulder[1] - 2];
    d.leg(hip, knee, ankle, [80, 136], true);
    d.body([shoulder[0], round(shoulder[1] - NECK * k)], shoulder, hip);
    if (end) d.arm(shoulder, [shoulder[0], round(shoulder[1] - UPPER * k)], hand);
    else d.arm(shoulder, [shoulder[0] + 15, shoulder[1] + 12], hand);
    d.weight(hand);
  },
    'Em pé, com os pés na largura dos ombros, apoie a barra na frente dos ombros com os cotovelos levemente à frente e o tronco firme.',
    'Faça uma flexão curta e controlada dos joelhos mantendo o tronco reto e use o impulso das pernas para empurrar a barra acima da cabeça.',
    'Desça a barra com controle até os ombros, amortecendo levemente com os joelhos antes da próxima repetição.');

  teach('crucifixo-invertido-halter', function (d, end) {
    // Tronco inclinado à frente com coluna neutra; no movimento os braços abrem até a linha dos ombros.
    var hip = [46, 82], shoulder = at(hip, TORSO, -30);
    var hand = end ? at(shoulder, 34, -148) : [round(shoulder[0] + 2), round(shoulder[1] + 42)];
    d.leg(hip, [68, 104], [64, 135], [80, 136]);
    d.body(at(shoulder, NECK, -24), shoulder, hip);
    reach(d, shoulder, hand, end ? 1 : -1);
    d.weight(hand);
  },
    'Em pé, leve o quadril para trás e incline o tronco à frente com a coluna neutra e os joelhos levemente dobrados. Deixe os braços para baixo com os halteres e as palmas voltadas uma para a outra.',
    'Abra os braços para os lados em arco, com os cotovelos levemente flexionados, até a altura dos ombros, sem usar embalo do tronco.',
    'Desça os halteres devagar até a posição inicial, mantendo a inclinação do tronco.');

  teach('flexao-parada-de-mao', function (d, end) {
    // Invertido contra a parede à direita (escala 0,80 para caber dos pés até as mãos no chão).
    var k = 0.8, hand = [98, 136];
    var shoulder = end ? [92, 117] : [98, 101];
    var hip = end ? [97, 86] : [101, 70];
    var knee = end ? [107, 61] : [110, 44];
    var ankle = end ? [117, 35] : [118, 18];
    d.line([[124, -2], [124, 138]], 6, d.steel);
    d.leg(hip, knee, ankle, [120, ankle[1] - 8]);
    d.body([shoulder[0], round(shoulder[1] + NECK * k)], shoulder, hip);
    d.arm(shoulder, joint(shoulder, hand, UPPER * k, FORE * k, 1), hand);
  },
    'Exercício avançado: aprenda com acompanhamento e apoio na parede, ou comece pela flexão pike. Apoie as mãos firmes à frente da parede e suba os pés contra ela com o abdômen contraído.',
    'Dobre os cotovelos devagar, levando a cabeça em direção ao chão com controle e mantendo o corpo alinhado.',
    'Empurre o chão até estender os braços; pare antes de perder o controle e desça com segurança ao encerrar.');

  teach('levantamento-turco', function (d, end) {
    // Início: deitado de costas com um joelho dobrado e kettlebell estendido para o teto.
    // Movimento: em pé com o braço estendido acima do ombro mantendo o kettlebell travado.
    if (!end) {
      var hip = [74, 130], shoulder = [36, 130], hand = [36, 86];
      d.leg(hip, [105, 131], [134, 132], [139, 124]);
      rest(d, [shoulder, [26, 136], [14, 137]]);
      d.body([18, 130], shoulder, hip);
      d.leg(hip, [96, 107], [108, 134], [121, 136], true);
      d.arm(shoulder, [36, 108], hand);
      kettlebell(d, hand, false);
    } else {
      var k = 0.82, sh = [75, 49], hipEnd = [75, round(49 + TORSO * k)];
      var handEnd = [86, 14];
      d.body([75, round(49 - NECK * k)], sh, hipEnd);
      d.line([[65, 49], [85, 49]], 12, d.ink);
      [-1, 1].forEach(function (s) {
        d.leg(side(s, 5, hipEnd[1]), side(s, 11, round(hipEnd[1] + THIGH * k)), side(s, 12, 135), side(s, 21, 136), true);
      });
      rest(d, [side(-1, 11, 49), side(-1, 20, 66), side(-1, 22, 82)]);
      d.arm(side(1, 11, 49), [86, 31], handEnd);
      kettlebell(d, handEnd, false);
    }
  },
    'Exercício técnico avançado: pratique primeiro sem carga ou com peso leve e acompanhamento. Deite de costas com um joelho dobrado e estenda o braço do mesmo lado para o teto com o kettlebell firme e o punho reto.',
    'Mantendo o braço estendido para o teto e o olhar na carga, passe por etapas com controle: apoie no cotovelo, na mão, eleve o quadril, recue a perna de baixo até ajoelhar e fique em pé.',
    'Desfaça as mesmas etapas em ordem inversa até deitar de costas, sempre com o braço firme para cima.');

  // ---------- Trapézio (encolhimentos) ----------

  function shrug(kind) {
    return function (d, end) {
      var sy = end ? 27 : 35, hy = sy + 43;
      if (kind === 'smith') { rail(d, 30); rail(d, 120); }
      if (kind === 'maquina') {
        [-1, 1].forEach(function (s) {
          d.line([side(s, 36, 52), side(s, 36, 136)], 4, d.steel);
          d.line([side(s, 36, 62), side(s, 22, hy)], 4, d.steel);
          d.dot(side(s, 36, 62), 4.5, d.steel);
        });
      }
      var shoulder = standFrontShrug(d, sy);
      if (kind === 'polia') {
        cable(d, [75, 133], [75, hy]);
        d.line([side(-1, 22, hy), side(1, 22, hy)], 4, d.steel);
      } else if (kind === 'barra' || kind === 'smith') {
        d.line([side(-1, 56, hy), side(1, 56, hy)], 4, d.steel);
        [-1, 1].forEach(function (s) {
          d.line([side(s, 51, hy - 11), side(s, 51, hy + 11)], 6, d.ink);
        });
      }
      [-1, 1].forEach(function (s) {
        var hx = kind === 'maquina' ? 22 : kind === 'halter' ? 18 : 14;
        var hand = side(s, hx, hy);
        var sh = shoulder(s);
        d.arm(sh, [round((sh[0] + hand[0]) / 2), round(sy + 21)], hand);
        if (kind === 'halter') d.weight(hand);
        else if (kind === 'maquina') grip(d, hand);
      });
      if (end) {
        arrow(d, [50, 36], [50, 22]);
        arrow(d, [100, 36], [100, 22]);
      }
    };
  }

  teach('encolhimento-halter', shrug('halter'),
    'Em pé, segure um halter em cada mão ao lado do corpo, com as palmas voltadas para as coxas e os braços estendidos.',
    'Eleve os ombros em direção às orelhas, sem dobrar os cotovelos nem girar os ombros.',
    'Desça os ombros devagar até a posição inicial, mantendo o tronco firme.');
  teach('encolhimento-barra', shrug('barra'),
    'Em pé, segure a barra à frente das coxas com as palmas para trás, na largura dos ombros, e os braços estendidos.',
    'Eleve os ombros em direção às orelhas, sem dobrar os cotovelos nem inclinar o tronco.',
    'Desça os ombros devagar até o início, controlando a barra.');
  teach('encolhimento-smith', shrug('smith'),
    'Ajuste a barra do smith na altura das coxas. Segure com as palmas para trás, na largura dos ombros, destrave a barra e mantenha os braços estendidos.',
    'Eleve os ombros na vertical em direção às orelhas, sem dobrar os cotovelos.',
    'Desça os ombros devagar até o início e trave a barra ao fim da série.');
  teach('encolhimento-maquina', shrug('maquina'),
    'Posicione-se na máquina com os pés firmes e segure as pegadas laterais com os braços estendidos e o tronco ereto.',
    'Eleve os ombros em direção às orelhas, sem dobrar os cotovelos nem balançar o corpo.',
    'Desça os ombros devagar, sem deixar as placas baterem.');
  teach('encolhimento-polia', shrug('polia'),
    'De frente para a polia baixa, dê um pequeno passo atrás para tensionar o cabo e segure a barra reta à frente das coxas, com as palmas para trás.',
    'Eleve os ombros em direção às orelhas, mantendo os braços estendidos e o tronco firme.',
    'Desça os ombros devagar até o início, mantendo o cabo tenso.');

  // ---------- Bíceps e tríceps específicos ----------

  teach('rosca-21', function (d, end) {
    // Em pé com barra: mostra as faixas parciais (base até 90° e 90° até o alto) e a amplitude completa.
    var mid = at(ELBOW, FORE, 2), hand = end ? HIGH : mid;
    var arc = [], a;
    standing(d);
    if (!end) {
      for (a = 72; a >= 2; a -= 14) arc.push(at(ELBOW, FORE + 8, a));
      d.line(arc, 2, d.steel);
      d.dot(at(ELBOW, FORE + 8, 2), 3, d.steel);
    } else {
      for (a = 72; a >= -55; a -= 16) arc.push(at(ELBOW, FORE + 8, a));
      d.line(arc, 2, d.steel);
      d.dot(at(ELBOW, FORE + 8, 2), 3, d.steel);
      d.dot(at(ELBOW, FORE + 8, -55), 3, d.steel);
    }
    d.arm(SHOULDER, ELBOW, hand);
    d.weight(hand);
  },
    'Em pé, segure a barra com as palmas para a frente, na largura dos ombros, e mantenha os cotovelos junto ao tronco.',
    'Faça 7 repetições da base até o meio do caminho (90 graus), depois 7 do meio até perto dos ombros e, por fim, 7 repetições completas.',
    'Controle a descida em cada fase, sem balançar o tronco nem usar embalo.');

  teach('jm-press', function (d, end) {
    // Deitado no banco reto: cotovelos avançam um pouco à frente enquanto a barra desce à linha do queixo/alto do peito.
    var shoulder = [42, 99], hip = [81, 99];
    var elbow = end ? [56, 91] : [45, 77];
    var hand = end ? [43, 74] : [46, 55];
    d.bench([20, 110], [81, 110]);
    d.body([24, 99], shoulder, hip);
    d.leg(hip, [113, 99], [111, 136], [125, 136]);
    d.arm(shoulder, elbow, hand);
    d.weight(hand);
  },
    'Deite no banco reto com os pés firmes no chão e segure a barra na largura dos ombros, acima da parte alta do peito.',
    'Dobre os cotovelos deixando-os avançar um pouco à frente enquanto a barra desce com controle em direção à linha do queixo ou do alto do peito, com os antebraços quase verticais.',
    'Empurre a barra de volta para cima estendendo os cotovelos, sem abrir os braços para os lados.');

  // ---------- Antebraços e pegada ----------

  // Detalhe ampliado de flexão/extensão de punho apoiado (canto superior direito).
  function wristInset(d, end, opts) {
    var x = opts.x, y = opts.y, w = 54, h = 44;
    var wrist = [x + 28, y + 23];
    var hand = at(wrist, 15, 36 - 72 * Number(end));
    insetBox(d, x, y, w, h);
    // Superfície de apoio sob o antebraço.
    d.line([[x + 4, y + 30], [x + 27, y + 30]], 4, d.steel);
    // Antebraço e mão ampliados.
    d.line([[x + 6, y + 23], wrist], 7, d.active);
    d.line([wrist, hand], 5, d.active);
    // Polegar/dorso para diferenciar palma para cima (supinada) de palma para baixo (pronada).
    if (opts.pronated) {
      d.line([wrist, at(wrist, 8, 58 - 64 * Number(end))], 3, d.active);
    } else {
      d.line([wrist, at(wrist, 8, 6 - 72 * Number(end))], 3, d.active);
    }
    if (opts.cabled) d.line([hand, [x + w - 3, y + h - 4]], 1.5, d.steel);
    d.dot(hand, opts.dumbbell ? 4.5 : 5.5, d.ink);
    d.dot(hand, 1.8, d.paper);
    if (end === true) arrow(d, [x + 45, y + 34], [x + 45, y + 12]);
  }

  function benchWristCurl(kind) {
    return function (d, end) {
      var hip = [40, 100], shoulder = at(hip, TORSO, -62);
      var elbow = [62, 92], wrist = [84, 93];
      var hand = at(wrist, 10, 35 - 70 * Number(end));
      if (kind === 'polia') post(d, 142);
      d.bench([18, 111], [62, 111]);
      d.leg(hip, [76, 100], [76, 134], [90, 136]);
      d.body(at(shoulder, NECK, -52), shoulder, hip);
      if (kind === 'polia') cable(d, [136, 131], hand);
      if (kind === 'halter') rest(d, [shoulder, [54, 88], [72, 98]]);
      d.arm(shoulder, elbow, wrist);
      d.line([wrist, hand], 5, d.active);
      if (kind === 'polia') handle(d, hand);
      else d.weight(hand);
      wristInset(d, end, {
        x: kind === 'polia' ? 82 : 90,
        y: 2,
        pronated: kind === 'inversa',
        dumbbell: kind === 'halter',
        cabled: kind === 'polia',
      });
    };
  }

  teach('rosca-punho', benchWristCurl('barra'),
    'Sente-se e apoie os antebraços nas coxas ou no banco, com os punhos livres após a borda. Segure a barra com as palmas para cima, na largura dos ombros.',
    'Flexione os punhos para cima, trazendo a barra em direção aos antebraços sem tirá-los do apoio.',
    'Desça a barra devagar até os punhos estenderem com controle.');
  teach('rosca-punho-inversa', benchWristCurl('inversa'),
    'Sente-se e apoie os antebraços nas coxas ou no banco, com os punhos livres após a borda. Segure a barra com as palmas para baixo.',
    'Estenda os punhos para cima, elevando o dorso das mãos com controle e mantendo os antebraços apoiados.',
    'Desça a barra devagar até os punhos voltarem à posição inicial, usando carga moderada.');
  teach('rosca-punho-halter', benchWristCurl('halter'),
    'Sente-se e apoie um antebraço na coxa ou no banco, com o punho livre após a borda. Segure o halter com a palma para cima.',
    'Flexione o punho para cima, aproximando o halter do antebraço sem levantá-lo do apoio.',
    'Desça o halter devagar até estender o punho com controle e troque de lado ao fim da série.');
  teach('rosca-punho-polia', benchWristCurl('polia'),
    'Sente-se no banco de frente para a polia baixa, apoie os antebraços nas coxas com os punhos livres e segure a barra com as palmas para cima.',
    'Flexione os punhos para cima, puxando a barra em direção aos antebraços sem tirá-los das coxas.',
    'Desça devagar até estender os punhos com controle, mantendo o cabo tenso.');

  teach('rosca-punho-atras', function (d, end) {
    var p = standing(d, 52), wrist = [46, 75], hand = at(wrist, 8, end ? 160 : 105);
    d.arm(p.shoulder, [48, 54], wrist);
    d.line([wrist, hand], 5, d.active);
    d.weight(hand);
    // Detalhe ampliado atrás do corpo: antebraço vertical e punho enrolando a barra para cima.
    insetBox(d, 88, 16, 54, 54);
    var iw = [120, 44], ih = at(iw, 16, end ? 155 : 100);
    d.line([[120, 20], iw], 7, d.active);
    d.line([iw, ih], 5, d.active);
    d.dot(ih, 5.5, d.ink);
    d.dot(ih, 1.8, d.paper);
    if (end) arrow(d, [98, 56], [98, 34]);
  },
    'Em pé, segure a barra atrás do corpo, na altura dos glúteos, com as palmas voltadas para trás e os braços estendidos.',
    'Flexione os punhos para cima, enrolando a barra com os dedos e os punhos sem dobrar os cotovelos.',
    'Desça a barra devagar até a ponta dos dedos, sem inclinar o tronco à frente.');

  teach('rosca-inversa-polia', function (d, end) {
    var hand = end ? HIGH : LOW;
    post(d, 142);
    standing(d);
    cable(d, [136, 131], hand);
    d.arm(SHOULDER, ELBOW, hand);
    handle(d, hand);
    // Detalhe ampliado da pegada pronada (dorso da mão para cima sobre a barra).
    insetBox(d, 6, 4, 46, 36);
    d.line([[12, 26], [46, 26]], 4, d.steel);
    d.line([[18, 17], [38, 17]], 6, d.active);
    d.line([[20, 21], [20, 26]], 3, d.active);
    d.line([[28, 21], [28, 26]], 3, d.active);
    d.line([[36, 21], [36, 26]], 3, d.active);
  },
    'De frente para a polia baixa, segure a barra reta com as palmas para baixo, na largura dos ombros, e cole os cotovelos ao tronco.',
    'Dobre os cotovelos e suba a barra em direção aos ombros, mantendo os punhos alinhados aos antebraços.',
    'Desça devagar até estender os braços, mantendo o cabo tenso e os cotovelos parados.');

  teach('rolo-de-punho', function (d, end) {
    var p = standing(d, 46), hand = [89, 36], weightY = end ? 62 : 122;
    var arc = [], a;
    d.line([hand, [89, weightY]], 2, d.steel);
    d.dot([89, weightY], 8, d.ink);
    d.dot([89, weightY], 2.5, d.paper);
    d.arm(p.shoulder, [68, 38], hand);
    d.dot(hand, 5, d.steel);
    if (end) {
      for (a = -140; a <= 20; a += 40) arc.push(at(hand, 12, a));
      d.line(arc, 2, d.steel);
      arrow(d, [108, 114], [108, 66]);
    }
  },
    'Em pé, segure o rolo com as duas mãos e as palmas para baixo, à frente dos ombros, com a carga pendurada perto do chão.',
    'Gire o rolo alternando os punhos para enrolar a corda até a carga subir perto das mãos, sem encolher os ombros.',
    'Desenrole a corda devagar, girando os punhos no sentido contrário até a carga voltar para baixo com controle.');

  teach('pinca-com-anilha', function (d, end) {
    var p = standing(d, 48), hand = [54, 75];
    d.line([[54, 73], [54, 96]], 6, d.ink);
    d.arm(p.shoulder, [50, 54], hand);
    // Detalhe ampliado da pinça: polegar de um lado e dedos do outro nas faces lisas da anilha.
    insetBox(d, 86, 10, 56, 58);
    d.line([[114, 30], [114, 62]], 8, d.ink);
    var gap = end ? 5 : 10;
    d.line([[114, 16], [114 - gap - 4, 28], [114 - gap, 46]], 5, d.active);
    d.line([[114, 16], [114 + gap + 4, 28], [114 + gap, 48]], 5, d.active);
    if (end) {
      arrow(d, [92, 42], [104, 42]);
      arrow(d, [136, 42], [124, 42]);
    }
  },
    'Em pé, segure a anilha pela borda usando apenas a pinça entre o polegar e os demais dedos, sem passar os dedos pelo furo central.',
    'Mantenha a anilha firme ao lado do corpo pelo tempo planejado, com o punho neutro e o tronco ereto.',
    'Apoie a anilha no chão ou suporte com controle antes que ela escorregue, protegendo os pés.');

  teach('caminhada-do-fazendeiro', function (d, end) {
    var hip = [66, 72], shoulder = [66, 33];
    if (!end) {
      d.leg(hip, [66, 104], [66, 135], [82, 136]);
      d.body([66, 15], shoulder, hip);
      d.arm(shoulder, [66, 55], [66, 77]);
      d.weight([66, 77]);
    } else {
      d.leg(hip, [53, 103], [40, 134], [52, 136], true);
      d.body([66, 15], shoulder, hip);
      d.leg(hip, [83, 102], [92, 135], [106, 136], true);
      d.arm(shoulder, [66, 55], [66, 77]);
      d.weight([66, 77]);
      arrow(d, [92, 34], [120, 34]);
    }
  },
    'Em pé, segure um halter firme em cada mão ao lado do corpo, com as palmas voltadas para as coxas, o peito aberto e o abdômen contraído.',
    'Caminhe com passos curtos e firmes, mantendo o tronco reto e os ombros nivelados, sem balançar os halteres.',
    'Ao concluir a distância ou o tempo, pare com estabilidade e apoie os halteres no chão dobrando os joelhos.');

  teach('suspensao-na-barra', function (d, end) {
    // Vista frontal pendurado na barra fixa (escala 0,82): início passivo e sustentação com ombros encaixados.
    var k = 0.82, sy = end ? 44 : 38, hip = round(sy + TORSO * k);
    d.line([[24, 4], [126, 4]], 5, d.steel);
    d.line([[24, 4], [24, 136]], 4, d.steel);
    d.line([[126, 4], [126, 136]], 4, d.steel);
    d.body([75, round(sy - NECK * k + (end ? 0 : 4))], [75, sy], [75, hip]);
    d.line([[64, sy], [86, sy]], 12, d.ink);
    [-1, 1].forEach(function (s) {
      var hand = side(s, 14, 4), sh = side(s, 11, sy);
      d.leg(side(s, 5, hip), side(s, 6, round(hip + THIGH * k)), side(s, 6, round(hip + (THIGH + SHIN) * k)), side(s, 12, round(hip + (THIGH + SHIN) * k + 4)));
      d.arm(sh, [round((sh[0] + hand[0]) / 2), round((sh[1] + hand[1]) / 2)], hand);
    });
    if (end) {
      arrow(d, [50, 34], [50, 48]);
      arrow(d, [100, 34], [100, 48]);
    }
  },
    'Suba com apoio se precisar e segure a barra fixa com as palmas para a frente, na largura dos ombros, envolvendo a barra com os polegares.',
    'Fique pendurado com os braços estendidos, o corpo parado e os ombros levemente encaixados, mantendo a pegada firme pelo tempo planejado.',
    'Quando a pegada começar a ceder, desça com controle até apoiar os pés no chão, sem se soltar de repente.');

  teach('hand-grip', function (d, end) {
    var p = standing(d, 40), hand = [60, 62];
    d.arm(p.shoulder, [44, 54], hand);
    // Detalhe ampliado do hand grip: mola no topo e duas alças em V fechando no movimento.
    insetBox(d, 80, 14, 62, 68);
    var coil = [111, 26], spread = end ? 5 : 17;
    d.line([coil, [111 - spread, 72]], 6, d.steel);
    d.line([coil, [111 + spread, 72]], 6, d.steel);
    d.dot(coil, 6, d.steel);
    d.dot(coil, 2.5, d.paper);
    // Dedos e palma envolvendo as alças.
    d.line([[111 - spread - 4, 44], [111 - spread - 4, 62]], 5, d.active);
    d.line([[111 + spread + 4, 44], [111 + spread + 4, 62]], 5, d.active);
    if (end) {
      arrow(d, [86, 54], [98, 54]);
      arrow(d, [136, 54], [124, 54]);
    }
  },
    'Encaixe uma alça do hand grip na base da palma e envolva a outra alça com os dedos, mantendo o punho alinhado ao antebraço.',
    'Aperte as alças com controle até aproximá-las o máximo que conseguir, sem girar o punho.',
    'Abra a mão devagar, controlando o retorno da mola sem deixar as alças escaparem.');

  // ---------- Abdômen extra ----------

  teach('pes-na-barra', function (d, end) {
    // Pendurado na barra fixa (escala 0,82): pernas sobem até os pés chegarem próximos à barra.
    var k = 0.82, hand = [62, 2];
    var shoulder = end ? [42, 31] : [62, 38];
    var hip = end ? at(shoulder, TORSO * k, 76) : [62, round(38 + TORSO * k)];
    var knee, ankle, toe;
    if (!end) {
      knee = at(hip, THIGH * k, 91);
      ankle = at(knee, SHIN * k, 92);
      toe = at(ankle, 8, 60);
    } else {
      knee = at(hip, THIGH * k, -64);
      ankle = at(knee, SHIN * k, -82);
      toe = at(ankle, 8, -81);
    }
    d.line([[16, 2], [68, 2]], 5, d.steel);
    d.line([[16, 2], [16, 136]], 4, d.steel);
    d.leg(hip, knee, ankle, toe, true);
    d.body(at(shoulder, NECK * k, end ? -87 : -72), shoulder, hip);
    d.dot(hand, 4.5, d.steel);
    d.arm(shoulder, joint(shoulder, hand, UPPER * k, FORE * k, 1), hand);
  },
    'Pendure-se na barra fixa com as mãos na largura dos ombros e as palmas para a frente, deixando o corpo parado. Se ainda não alcançar a barra com controle, comece elevando os joelhos ou as pernas até o quadril.',
    'Contraia o abdômen, enrole a pelve e eleve as pernas até os pés tocarem ou chegarem perto da barra, sem usar balanço excessivo.',
    'Desça as pernas devagar até a vertical, controlando o corpo antes da próxima repetição.');

  teach('pallof-press', function (d, end) {
    // De lado para a polia à esquerda, na altura do peito: mãos saem do centro do peito para a frente.
    var y = 32, pulley = [14, 48], hand = end ? [108, 48] : [75, 48];
    post(d, 8);
    cable(d, pulley, hand);
    [-1, 1].forEach(function (s) {
      d.leg(side(s, 6, y + 39), side(s, 15, y + 71), side(s, 17, 135), side(s, 27, 136));
    });
    d.body([75, y - NECK], [75, y], [75, y + TORSO]);
    d.line([[63, y], [87, y]], 14, d.ink);
    if (end) {
      d.arm(side(-1, 13, y), [85, 44], hand);
      d.arm(side(1, 13, y), [96, 46], hand);
      arrow(d, [86, 30], [112, 30]);
    } else {
      d.arm(side(-1, 13, y), side(-1, 23, 52), hand);
      d.arm(side(1, 13, y), side(1, 23, 52), hand);
    }
    grip(d, hand);
  },
    'Ajuste a polia na altura do peito e fique de lado para ela, com os pés afastados e os joelhos levemente dobrados. Segure a pegada com as duas mãos junto ao centro do peito.',
    'Empurre as mãos para a frente até estender os braços, mantendo o abdômen contraído para o cabo não girar o seu tronco.',
    'Traga as mãos de volta ao centro do peito com controle e troque de lado ao fim da série.');

  teach('rotacao-de-tronco-maquina', function (d, end) {
    // Sentado com quadril e joelhos fixos no apoio; apenas o tronco gira de um lado para o outro.
    var y = 61, dir = end ? 1 : -1;
    var hand = [75 + dir * 18, y + 4];
    d.line([[75, 28], [75, 102]], 26, d.steel);
    d.bench([49, 111], [101, 111]);
    d.line([[54, 102], [96, 102]], 6, d.steel);
    [-1, 1].forEach(function (s) {
      d.leg(side(s, 6, y + 39), side(s, 13, y + 42), side(s, 14, 135), side(s, 24, 136));
    });
    d.body([75 + dir * 4, y - NECK], [75 + dir * 2, y], [75, y + TORSO]);
    d.line([[66 + dir * 2, y], [84 + dir * 2, y]], 14, d.ink);
    [-1, 1].forEach(function (s) {
      var sh = [75 + dir * 2 + s * 9, y];
      var elb = [75 + dir * 12 + s * 14, y + 16];
      d.arm(sh, elb, hand);
    });
    grip(d, hand);
    if (end) arrow(d, [56, 30], [94, 30]);
  },
    'Ajuste o assento e o ângulo inicial da máquina conforme sua mobilidade. Sente-se com os joelhos e o quadril firmes no apoio e segure as pegadas junto ao peito.',
    'Gire o tronco de forma controlada para o lado oposto usando o abdômen, mantendo o quadril parado no assento.',
    'Volte devagar até o início sem deixar as placas baterem e repita para o outro lado ao fim da série.');
}
