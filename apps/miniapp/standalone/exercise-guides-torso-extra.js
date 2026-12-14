// Complemento de peito, costas e lombar: dois quadros por movimento (Início e Movimento),
// desenhados apenas com as primitivas de exercise-guides.js.
// viewBox 0 -6 150 156, piso em y = 140.
function registerTorsoExtraGuides(teach) {
  'use strict';
  var NECK = 18, TORSO = 39, UPPER = 22, FORE = 22, THIGH = 32, SHIN = 33;

  function round(n) { return Math.round(n * 10) / 10; }
  function at(p, len, deg) {
    var a = deg * Math.PI / 180;
    return [round(p[0] + len * Math.cos(a)), round(p[1] + len * Math.sin(a))];
  }
  function joint(a, c, l1, l2, side) {
    var dx = c[0] - a[0], dy = c[1] - a[1], n = Math.hypot(dx, dy) || 1;
    var dist = Math.min(n, l1 + l2), x = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
    var h = Math.sqrt(Math.max(l1 * l1 - x * x, 0)), ux = dx / n, uy = dy / n;
    return [round(a[0] + ux * x - side * uy * h), round(a[1] + uy * x + side * ux * h)];
  }
  function side(sign, x, y) { return [75 + sign * x, y]; }
  function front(d, y) {
    d.body([75, y - NECK], [75, y], [75, y + TORSO]);
    d.line([[63, y], [87, y]], 14, d.ink);
  }
  function grip(d, hand) { d.line([[hand[0], hand[1] - 6], [hand[0], hand[1] + 6]], 5, d.ink); }
  function plate(d, p, r) {
    d.dot(p, r || 8, d.ink);
    d.dot(p, 2.5, d.paper);
  }
  function stillArm(d, s, e, h) {
    d.line([s, e, h], 7, d.ink);
    d.dot(h, 4, d.ink);
  }

  // Base de banco reto, inclinado ou declinado para supinos e crucifixos.
  function benchBody(d, mode) {
    if (mode === 'decline') {
      var hip = [88, 92], shoulder = at(hip, TORSO, 164), knee = at(hip, THIGH, -16);
      var pad = at([0, 0], 11, 74), seat = [round(hip[0] + pad[0]), round(hip[1] + pad[1])];
      var headEnd = at(shoulder, 22, 164);
      d.bench([round(headEnd[0] + pad[0]), round(headEnd[1] + pad[1])], seat);
      d.line([seat, [round(knee[0] + pad[0]), round(knee[1] + pad[1])]], 7, d.steel);
      d.dot([127, 108], 5, d.steel);
      d.body(at(shoulder, NECK, 164), shoulder, hip);
      d.leg(hip, knee, [120, 116], [131, 119]);
      return { hip: hip, shoulder: shoulder };
    }
    var inclined = mode === 'incline';
    var h = [81, 99], s = inclined ? [46, 79] : [42, 99];
    d.bench(inclined ? [20, 77] : [20, 110], [81, 110]);
    d.body(inclined ? [30, 70] : [24, 99], s, h);
    d.leg(h, [113, 99], [111, 136], [125, 136]);
    return { hip: h, shoulder: s };
  }

  function smithPress(mode, railX) {
    return function (d, end) {
      d.line([[railX, 6], [railX, 136]], 4, d.steel);
      d.line([[railX - 6, 6], [railX + 6, 6]], 4, d.steel);
      var b = benchBody(d, mode), s = b.shoulder;
      var hand = [railX, round(s[1] - 43 + 29 * Number(end))];
      var elbow = [railX, round(hand[1] + FORE)];
      d.arm(s, elbow, hand);
      plate(d, hand, 8);
    };
  }

  function benchFly(mode, cable) {
    return function (d, end) {
      var b = benchBody(d, mode), s = b.shoulder;
      var pulley = [round(s[0] + 10), 134];
      var hand = end
        ? [round(s[0] + 24), round(s[1] - 4)]
        : [round(s[0] + 2), round(s[1] - 42)];
      var elbow = end
        ? [round(s[0] + 14), round(s[1] + 7)]
        : [round(s[0] + 8), round(s[1] - 21)];
      if (cable) {
        hand = end
          ? [round(s[0] + 2), round(s[1] - 42)]
          : [round(s[0] + 24), round(s[1] - 4)];
        elbow = end
          ? [round(s[0] + 8), round(s[1] - 21)]
          : [round(s[0] + 14), round(s[1] + 7)];
        d.dot(pulley, 4, d.steel);
        d.line([pulley, hand], 2, d.steel);
      }
      if (!cable && end) {
        // Braço oposto abrindo no mesmo plano para diferenciar crucifixo de supino.
        stillArm(d, s, [round(s[0] - 11), round(s[1] - 8)], [round(s[0] - 20), round(s[1] - 20)]);
        d.weight([round(s[0] - 20), round(s[1] - 20)]);
      }
      d.arm(s, elbow, hand);
      if (cable) grip(d, hand);
      else d.weight(hand);
    };
  }

  function standingPress(band) {
    return function (d, end) {
      var hip = [62, 74], shoulder = at(hip, TORSO, -82), head = at(shoulder, NECK, -82);
      var anchor = [12, 42];
      var hand = end ? [108, 40] : [76, 44];
      var elbow = end ? [88, 40] : [55, 48];
      if (band) {
        d.line([[12, 14], [12, 136]], 4, d.steel);
        d.line([anchor, [round((anchor[0] + hand[0]) / 2), round(anchor[1] - 3)], hand], 2, d.steel);
        d.line([anchor, [round((anchor[0] + hand[0]) / 2), round(anchor[1] + 3)], hand], 2, d.steel);
      } else {
        d.line([[8, -2], [8, 136]], 4, d.steel);
        d.dot(anchor, 4, d.steel);
        d.line([anchor, hand], 2, d.steel);
      }
      d.leg(hip, [48, 103], [36, 135], [50, 136]);
      d.leg(hip, [78, 102], [82, 135], [96, 136]);
      d.body(head, shoulder, hip);
      grip(d, hand);
      d.arm(shoulder, elbow, hand);
    };
  }

  function standingFly(pulleyY, startHand, endHand, startElbow, endElbow) {
    return function (d, end) {
      var y = 32;
      d.line([[8, -2], [8, 136]], 4, d.steel);
      d.line([[142, -2], [142, 136]], 4, d.steel);
      front(d, y);
      [-1, 1].forEach(function (s) {
        d.leg(side(s, 6, y + 39), side(s, 14, y + 71), side(s, 15, 135), side(s, 25, 136));
        var hand = end ? side(s, endHand[0], y + endHand[1]) : side(s, startHand[0], y + startHand[1]);
        var elbow = end ? side(s, endElbow[0], y + endElbow[1]) : side(s, startElbow[0], y + startElbow[1]);
        var pulley = side(s, 63, pulleyY);
        d.line([hand, pulley], 2, d.steel);
        d.dot(pulley, 4, d.steel);
        d.arm(side(s, 13, y), elbow, hand);
      });
    };
  }

  // --- PEITO ---

  teach('supino-unilateral-halter', function (d, end) {
    var b = benchBody(d, 'flat'), s = b.shoulder;
    var hand = [s[0] + (end ? 9 : 0), s[1] - (end ? 14 : 44)];
    stillArm(d, s, [56, 107], [75, 96]);
    d.arm(s, end ? [hand[0], s[1] + 7] : [hand[0], s[1] - 22], hand);
    d.weight(hand);
  },
    'Deite no banco reto com os pés firmes no chão e um halter em uma mão. Apoie a mão livre no abdômen ou na lateral do banco.',
    'Desça o halter em direção ao lado do peito, mantendo o quadril estável sem girar o tronco.',
    'Empurre para cima até quase estender o braço e repita do outro lado ao terminar a série.');

  teach('supino-inclinado-maquina', function (d, end) {
    var hip = [48, 100], shoulder = at(hip, TORSO, -104), head = at(shoulder, NECK, -104);
    var hand = end ? [82, 46] : [58, 62];
    d.bench([28, 111], [74, 111]);
    d.line([[36, 108], [26, 62]], 6, d.steel);
    d.line([[hand[0], hand[1] - 6], [76, 4]], 4, d.steel);
    d.dot([76, 4], 4, d.steel);
    d.leg(hip, [80, 100], [80, 134], [94, 136]);
    d.body(head, shoulder, hip);
    grip(d, hand);
    d.arm(shoulder, end ? [60, 56] : [36, 74], hand);
  },
    'Ajuste o assento para as pegadas ficarem na altura da parte alta do peito. Apoie as costas no encosto inclinado e os pés no chão.',
    'Empurre as pegadas para frente e para cima até quase estender os cotovelos, sem desencostar os ombros.',
    'Volte devagar até as mãos chegarem perto do peito, mantendo o controle da carga.');

  teach('supino-declinado-maquina', function (d, end) {
    var hand = end ? [90, 84] : [60, 74];
    d.bench([28, 111], [74, 111]);
    d.line([[34, 58], [34, 108]], 6, d.steel);
    d.line([[hand[0], hand[1] - 6], [74, 8]], 4, d.steel);
    d.dot([74, 8], 4, d.steel);
    d.leg([46, 100], [78, 100], [78, 134], [92, 136]);
    d.body([46, 43], [46, 61], [46, 100]);
    grip(d, hand);
    d.arm([46, 61], end ? [68, 74] : [38, 76], hand);
  },
    'Ajuste o banco para as pegadas ficarem alinhadas à parte baixa do peito. Apoie as costas no encosto e os pés no chão.',
    'Empurre as pegadas para frente e para baixo até quase estender os cotovelos, sem tirar as costas do apoio.',
    'Retorne devagar até as mãos voltarem à linha da parte baixa do peito.');

  teach('supino-reto-smith', smithPress('flat', 48),
    'Alinhe o banco reto sob a barra guiada, apoie os pés no chão e destrave a barra acima do peito.',
    'Desça a barra em linha reta até a linha média do peito, com os antebraços verticais.',
    'Empurre para cima sem tirar os ombros do banco e trave a barra ao finalizar.');

  teach('supino-inclinado-smith', smithPress('incline', 52),
    'Posicione o banco inclinado sob a barra guiada, apoie bem as costas e destrave a barra acima dos ombros.',
    'Desça a barra com controle em direção à parte alta do peito, mantendo os punhos alinhados aos cotovelos.',
    'Empurre para cima ao longo dos trilhos sem desencostar as costas do banco.');

  teach('supino-declinado-smith', smithPress('decline', 60),
    'Prenda as pernas no banco declinado alinhado sob a barra guiada e destrave a barra acima da parte baixa do peito.',
    'Desça a barra em linha reta até a parte baixa do peito, com os cotovelos controlados.',
    'Empurre para cima mantendo os ombros apoiados e trave a barra com segurança ao encerrar.');

  teach('supino-polia', standingPress(false),
    'Fique de costas para a polia ajustada na altura do peito, com um pé à frente e o tronco firme. Segure as pegadas junto ao peito.',
    'Empurre as pegadas à frente até quase estender os cotovelos, mantendo os ombros encaixados.',
    'Volte devagar até as mãos ficarem alinhadas ao peito, sem deixar os ombros irem para trás.');

  teach('supino-elastico', standingPress(true),
    'Prenda o elástico em um ponto firme na altura do peito ou passe-o atrás das costas. Fique com um pé à frente e as mãos junto ao peito.',
    'Empurre as mãos à frente até quase estender os braços, mantendo o abdômen contraído.',
    'Retorne devagar resistindo à tensão do elástico, sem deixar os cotovelos passarem muito atrás dos ombros.');

  teach('crucifixo-reto-halter', benchFly('flat', false),
    'Deite no banco reto com os pés no chão. Segure os halteres acima do peito com as palmas voltadas entre si e cotovelos levemente dobrados.',
    'Abra os braços em arco para os lados até a linha do peito, mantendo a mesma flexão nos cotovelos.',
    'Aproxime os halteres novamente acima do peito sem bater um no outro.');

  teach('crucifixo-inclinado-halter', benchFly('incline', false),
    'Apoie as costas no banco inclinado e os pés no chão. Segure os halteres acima da parte alta do peito com os cotovelos levemente flexionados.',
    'Abra os braços em arco até sentir alongar o peito, sem deixar os ombros saírem do banco.',
    'Traga os halteres de volta acima do peito mantendo o mesmo ângulo nos cotovelos.');

  teach('crucifixo-declinado-halter', benchFly('decline', false),
    'Prenda as pernas no banco declinado e deite com as costas apoiadas. Segure os halteres acima da parte baixa do peito com leve flexão nos cotovelos.',
    'Abra os braços em arco com controle até a linha do peito, sem forçar os ombros para baixo.',
    'Retorne os halteres acima da parte baixa do peito mantendo os cotovelos estáveis.');

  teach('crossover-polia-baixa', standingFly(128, [48, 32], [7, -4], [31, 18], [23, 9]),
    'Fique entre as polias baixas com um pé à frente e o tronco firme. Segure as pegadas ao lado do quadril com os cotovelos levemente dobrados.',
    'Eleve os braços em arco para frente e para cima até as mãos se encontrarem diante da parte alta do peito.',
    'Abaixe os braços devagar até a posição inicial, sem balançar o tronco.');

  teach('crucifixo-polia-media', standingFly(40, [54, 4], [6, 8], [34, 6], [24, 10]),
    'Ajuste as polias na altura do peito, dê um passo à frente e abra os braços com os cotovelos levemente flexionados.',
    'Aproxime as mãos em arco à frente do peito, mantendo os ombros baixos e estáveis.',
    'Abra os braços devagar até a linha dos ombros, sem perder o alinhamento do tronco.');

  teach('crucifixo-reto-polia', benchFly('flat', true),
    'Centralize o banco reto entre duas polias baixas, deite com os pés no chão e segure as pegadas com os braços abertos na linha do peito.',
    'Aproxime as mãos em arco acima do peito, mantendo os cotovelos levemente flexionados.',
    'Abra os braços devagar controlando a tensão dos cabos até a linha do peito.');

  teach('crucifixo-inclinado-polia', benchFly('incline', true),
    'Posicione o banco inclinado entre duas polias baixas, apoie bem as costas e segure as pegadas com os braços abertos.',
    'Traga as mãos em arco até se encontrarem acima da parte alta do peito, sem tirar os ombros do banco.',
    'Volte devagar abrindo os braços com controle até sentir leve alongamento.');

  teach('flexao-com-palmas', function (d, end) {
    var pivot = [130, 128], toe = [134, 137], len = SHIN + THIGH + TORSO;
    var dir = 180 + (end ? 26 : 8);
    var shoulder = at(pivot, len, dir), hip = at(pivot, len - TORSO, dir);
    var hand = end ? [round(shoulder[0] + 12), round(shoulder[1] + 22)] : [32, 136];
    d.leg(hip, at(pivot, SHIN, dir), pivot, toe);
    d.body(at(shoulder, NECK, dir), shoulder, hip);
    d.arm(shoulder, joint(shoulder, hand, UPPER, FORE, -1), hand);
    if (end) d.line([[hand[0] - 8, hand[1] + 6], [hand[0] + 8, hand[1] + 6]], 2, d.steel);
  },
    'Exercício pliométrico avançado: prefira orientação presencial e domine a flexão de braços antes de tentar. Como alternativa mais segura, use a flexão de braços com subida controlada.',
    'A partir da posição baixa com o abdômen firme, empurre o chão com rapidez apenas se tiver controle para recolocar as mãos sem impacto brusco nos punhos.',
    'Amorteça o retorno dobrando suavemente os cotovelos e interrompa se houver dor nos punhos ou nos ombros.');

  teach('mergulho-assistido', function (d, end) {
    var hand = [70, 72], shoulder = end ? [84, 50] : [72, 30], lean = end ? 25 : 12;
    var hip = at(shoulder, TORSO, 90 + lean), knee = at(hip, THIGH, end ? 98 : 94);
    var ankle = at(knee, SHIN, 192), padY = round(knee[1] + 6);
    d.line([[40, 76], [104, 76]], 5, d.steel);
    d.line([[100, 76], [100, 136]], 4, d.steel);
    d.line([[knee[0], padY], [knee[0], 136]], 4, d.steel);
    d.line([[knee[0] - 16, padY], [knee[0] + 14, padY]], 7, d.steel);
    d.leg(hip, knee, ankle, at(ankle, 11, 110));
    d.body(at(shoulder, NECK, 270 + lean), shoulder, hip);
    d.arm(shoulder, joint(shoulder, hand, UPPER, FORE, 1), hand);
  },
    'Escolha a carga de ajuda, apoie os joelhos na plataforma e segure as barras com os braços estendidos e leve inclinação à frente.',
    'Dobre os cotovelos e desça com controle até os braços ficarem quase paralelos ao chão, sem encolher os ombros.',
    'Empurre as barras até estender os braços, sem deixar a plataforma bater no fim do movimento.');

  teach('supino-fechado-halter', function (d, end) {
    var b = benchBody(d, 'flat'), s = b.shoulder;
    var hand = [s[0] + (end ? 12 : 4), s[1] - (end ? 14 : 43)];
    var elbow = end ? [s[0] + 5, s[1] + 7] : [s[0] + 6, s[1] - 21];
    d.arm(s, elbow, hand);
    d.weight([hand[0] - 4, hand[1]]);
    d.weight([hand[0] + 4, hand[1]]);
  },
    'Deite no banco reto com os pés firmes no chão. Segure dois halteres encostados um no outro acima do peito, com as palmas voltadas entre si.',
    'Mantenha os halteres unidos e desça até o meio do peito, com os cotovelos próximos ao tronco.',
    'Empurre os halteres juntos para cima até quase estender os braços, sem tirar os ombros do banco.');

  teach('crucifixo-unilateral-polia', function (d, end) {
    var y = 32, pulley = [138, 40];
    d.line([[142, -2], [142, 136]], 4, d.steel);
    front(d, y);
    [-1, 1].forEach(function (s) {
      d.leg(side(s, 6, y + 39), side(s, 14, y + 71), side(s, 15, 135), side(s, 25, 136));
    });
    stillArm(d, side(-1, 13, y), side(-1, 22, y + 18), side(-1, 11, y + 36));
    var hand = end ? side(1, 4, y + 8) : side(1, 52, y + 4);
    var elbow = end ? side(1, 24, y + 10) : side(1, 33, y + 6);
    d.line([hand, pulley], 2, d.steel);
    d.dot(pulley, 4, d.steel);
    d.arm(side(1, 13, y), elbow, hand);
  },
    'Fique em leve diagonal para a polia ajustada na altura do peito, com a base firme e a mão livre na cintura.',
    'Traga a pegada em arco até a linha média do peito, mantendo o cotovelo levemente flexionado e o tronco estável.',
    'Volte devagar até a linha do ombro sem girar o tronco e repita do outro lado ao final da série.');

  // --- COSTAS ---

  teach('puxada-unilateral-polia', function (d, end) {
    var y = 61, pulley = [96, 4];
    var hand = end ? side(1, 21, y + 4) : side(1, 21, y - 42);
    var elbow = end ? side(1, 27, y + 22) : side(1, 18, y - 21);
    d.bench([49, 111], [101, 111]);
    front(d, y);
    [-1, 1].forEach(function (s) {
      d.leg(side(s, 6, y + 39), side(s, 14, y + 42), side(s, 15, 135), side(s, 25, 136));
    });
    d.line([[51, 94], [99, 94]], 6, d.steel);
    d.dot(pulley, 4, d.steel);
    d.line([pulley, hand], 2, d.steel);
    stillArm(d, side(-1, 13, y), side(-1, 20, y + 18), side(-1, 14, y + 35));
    d.arm(side(1, 13, y), elbow, hand);
  },
    'Sente-se com as coxas sob o apoio e segure o puxador individual com uma mão, braço estendido acima e mão livre apoiada na coxa.',
    'Traga o cotovelo para baixo e junto ao tronco, mantendo os ombros nivelados sem inclinar o corpo.',
    'Deixe o braço subir devagar até estender novamente e troque de lado ao finalizar a série.');

  teach('puxada-atras-da-nuca', function (d, end) {
    var hip = [54, 100], shoulder = [54, 61], head = [58, 43];
    var hand = end ? [42, 56] : [54, 18];
    var elbow = end ? [52, 79] : [54, 39];
    d.bench([36, 111], [82, 111]);
    d.line([[64, 91], [86, 91]], 6, d.steel);
    d.line([[42, 4], [42, hand[1]]], 2, d.steel);
    d.dot([42, 4], 4, d.steel);
    d.leg(hip, [86, 100], [86, 134], [100, 136]);
    d.body(head, shoulder, hip);
    d.dot(hand, 5, d.steel);
    d.arm(shoulder, elbow, hand);
  },
    'Movimento exigente para a mobilidade dos ombros: realize apenas com orientação presencial e sem desconforto articular. Como alternativa mais segura, prefira a puxada alta pela frente.',
    'Se orientado a fazer, use carga moderada, mantenha a cabeça alinhada sem projetar o pescoço à frente e desça a barra apenas até a altura das orelhas.',
    'Suba a barra devagar com controle e interrompa imediatamente diante de qualquer incômodo nos ombros ou no pescoço.');

  teach('puxada-maquina', function (d, end) {
    var y = 61;
    d.bench([49, 111], [101, 111]);
    front(d, y);
    [-1, 1].forEach(function (s) {
      d.leg(side(s, 6, y + 39), side(s, 14, y + 42), side(s, 15, 135), side(s, 25, 136));
    });
    d.line([[51, 94], [99, 94]], 6, d.steel);
    [-1, 1].forEach(function (s) {
      var pivot = side(s, 24, 4);
      var hand = end ? side(s, 28, y + 2) : side(s, 26, y - 40);
      var elbow = end ? side(s, 28, y + 18) : side(s, 20, y - 20);
      d.line([pivot, hand], 4, d.steel);
      d.dot(pivot, 4, d.steel);
      grip(d, hand);
      d.arm(side(s, 13, y), elbow, hand);
    });
  },
    'Ajuste o assento e o apoio das coxas para alcançar as pegadas com os braços estendidos. Mantenha o tronco firme.',
    'Puxe as pegadas levando os cotovelos para baixo e junto às laterais do tronco.',
    'Retorne devagar até estender os braços, sem soltar a carga nem encolher os ombros.');

  teach('puxada-elastico', function (d, end) {
    var y = 58, anchor = [75, 4];
    d.line([[52, 4], [98, 4]], 5, d.steel);
    front(d, y);
    [-1, 1].forEach(function (s) {
      // Ajoelhado no solo, pés atrás.
      d.leg(side(s, 6, y + 39), side(s, 10, 133), side(s, 13, 136), side(s, 18, 136));
      var hand = end ? side(s, 26, y + 4) : side(s, 24, y - 40);
      var elbow = end ? side(s, 27, y + 19) : side(s, 19, y - 20);
      d.line([anchor, hand], 2, d.steel);
      d.arm(side(s, 13, y), elbow, hand);
    });
  },
    'Prenda o elástico em um ponto alto e firme. Ajoelhe-se ou sente-se mantendo o tronco alinhado e segure as pontas com os braços estendidos.',
    'Puxe os cotovelos para baixo e para perto do tronco, mantendo o abdômen contraído.',
    'Estenda os braços devagar controlando o retorno do elástico, sem perder a postura.');

  teach('remada-pendlay', function (d, end) {
    var hip = [44, 78], shoulder = [83, 76], head = [101, 74];
    var hand = end ? [76, 92] : [83, 120];
    var elbow = end ? [64, 72] : [83, 98];
    d.leg(hip, [66, 104], [62, 135], [78, 136]);
    d.body(head, shoulder, hip);
    d.arm(shoulder, elbow, hand);
    plate(d, hand, 16);
  },
    'Com a barra apoiada no chão, incline o tronco até ficar quase paralelo ao solo, mantendo a coluna neutra e os joelhos levemente dobrados.',
    'Puxe a barra com firmeza até a parte baixa do peito, levando os cotovelos para trás sem levantar o tronco.',
    'Abaixe a barra de volta ao chão com controle e estabilize a postura antes da próxima repetição.');

  teach('remada-curvada-smith', function (d, end) {
    var hip = [48, 78], shoulder = [81, 57], railX = 80;
    var hand = [railX, end ? 77 : 101];
    var elbow = end ? [60, 58] : [80, 79];
    d.line([[railX, 6], [railX, 136]], 4, d.steel);
    d.line([[railX - 6, 6], [railX + 6, 6]], 4, d.steel);
    d.leg(hip, [72, 102], [66, 135], [82, 136]);
    d.body([96, 47], shoulder, hip);
    d.arm(shoulder, elbow, hand);
    plate(d, hand, 8);
  },
    'Destrave a barra no Smith, leve o quadril para trás e incline o tronco com a coluna neutra. Deixe os braços estendidos na linha dos trilhos.',
    'Puxe a barra para cima ao longo dos trilhos em direção ao abdômen, levando os cotovelos para trás.',
    'Desça a barra devagar até estender os braços, mantendo o tronco na mesma inclinação.');

  teach('remada-unilateral-polia', function (d, end) {
    var hip = [46, 100], shoulder = [46, 61], pulley = [138, 84];
    var hand = end ? [61, 81] : [88, 73];
    d.line([[142, 34], [142, 136]], 4, d.steel);
    d.dot(pulley, 4, d.steel);
    d.bench([28, 111], [74, 111]);
    d.leg(hip, [80, 91], [110, 102], [115, 87]);
    d.body([46, 43], shoulder, hip);
    stillArm(d, shoulder, [56, 80], [74, 91]);
    d.line([hand, pulley], 2, d.steel);
    grip(d, hand);
    d.arm(shoulder, end ? [39, 82] : [67, 67], hand);
  },
    'Sente-se de frente para a polia com os pés apoiados e os joelhos levemente dobrados. Segure o puxador com uma mão e apoie a outra na coxa.',
    'Puxe o cotovelo para trás aproximando a mão da lateral do abdômen, sem girar o tronco.',
    'Estenda o braço devagar mantendo as costas retas e repita do outro lado ao terminar a série.');

  teach('remada-unilateral-maquina', function (d, end) {
    var hand = end ? [56, 68] : [89, 64];
    d.bench([28, 111], [74, 111]);
    d.line([[hand[0], hand[1] - 6], [104, 4]], 4, d.steel);
    d.dot([104, 4], 4, d.steel);
    d.line([[60, 66], [60, 92]], 7, d.steel);
    d.leg([46, 100], [78, 100], [78, 134], [92, 136]);
    d.body([46, 43], [46, 61], [46, 100]);
    stillArm(d, [46, 61], [52, 82], [62, 95]);
    grip(d, hand);
    d.arm([46, 61], end ? [34, 70] : [67, 63], hand);
  },
    'Ajuste o assento e apoie o peito no suporte. Segure uma pegada com o braço estendido e mantenha a mão livre apoiada no suporte ou na coxa.',
    'Leve o cotovelo para trás mantendo o peito firme no apoio e sem girar os ombros.',
    'Volte devagar até estender o braço e execute o mesmo número de repetições do outro lado.');

  teach('remada-trx', function (d, end) {
    var ankle = [110, 135], anchor = [138, 4];
    var dir = 180 + (end ? 66 : 48);
    var shoulder = at(ankle, SHIN + THIGH + TORSO, dir);
    var hip = at(ankle, SHIN + THIGH, dir);
    var hand = end ? [78, 38] : at(shoulder, 43, -29);
    d.line([anchor, hand], 3, d.steel);
    d.dot(anchor, 4, d.steel);
    d.leg(hip, at(ankle, SHIN, dir), ankle, [120, 125]);
    d.body(at(shoulder, NECK, dir), shoulder, hip);
    grip(d, hand);
    d.arm(shoulder, joint(shoulder, hand, UPPER, FORE, 1), hand);
  },
    'Segure as alças do TRX com os braços estendidos, dê um passo à frente e incline o corpo para trás mantendo-o alinhado.',
    'Puxe o peito em direção às mãos levando os cotovelos para trás, sem deixar o quadril cair.',
    'Estenda os braços devagar retornando à inclinação inicial com o abdômen firme.');

  teach('remada-elastico', function (d, end) {
    var hip = [42, 126], shoulder = [42, 87], head = [42, 69];
    var foot = [108, 124];
    var hand = end ? [56, 104] : [84, 96];
    var elbow = end ? [34, 105] : [63, 92];
    d.line([foot, [round((foot[0] + hand[0]) / 2), round((foot[1] + hand[1]) / 2 - 3)], hand], 2, d.steel);
    d.line([foot, [round((foot[0] + hand[0]) / 2), round((foot[1] + hand[1]) / 2 + 3)], hand], 2, d.steel);
    d.leg(hip, [73, 120], [105, 130], [110, 118]);
    d.body(head, shoulder, hip);
    d.arm(shoulder, elbow, hand);
  },
    'Sente-se no chão com as pernas estendidas e os joelhos levemente dobrados. Passe o elástico sob os pés e segure as pontas com os braços estendidos.',
    'Puxe as mãos em direção ao abdômen levando os cotovelos para trás e aproximando as escápulas.',
    'Estenda os braços devagar controlando o retorno do elástico, sem arredondar as costas.');

  teach('pullover-maquina', function (d, end) {
    var hip = [46, 100], shoulder = [46, 61], pivot = [42, 61];
    var elbow = end ? [56, 82] : [52, 40];
    var hand = end ? [78, 84] : [32, 30];
    d.bench([28, 111], [74, 111]);
    d.line([[34, 58], [34, 108]], 6, d.steel);
    d.line([pivot, elbow], 5, d.steel);
    d.dot(pivot, 5, d.steel);
    d.dot(elbow, 6, d.steel);
    d.leg(hip, [78, 100], [78, 134], [92, 136]);
    d.body([46, 43], shoulder, hip);
    d.arm(shoulder, elbow, hand);
  },
    'Ajuste o assento para alinhar os ombros ao eixo da máquina. Apoie as costas no encosto e posicione os antebraços nos apoios acima da cabeça.',
    'Leve os cotovelos para baixo em arco até a linha do abdômen, mantendo as costas apoiadas.',
    'Deixe os braços subirem devagar até o alongamento confortável, sem arquear a lombar.');

  teach('barra-fixa-com-peso', function (d, end) {
    var bar = 16, w = 26, y = end ? bar + 7 : bar + Math.round(Math.sqrt(43 * 43 - (w - 13) * (w - 13)));
    d.line([[20, bar], [130, bar]], 5, d.steel);
    d.line([[20, bar], [20, 136]], 4, d.steel);
    d.line([[130, bar], [130, 136]], 4, d.steel);
    front(d, y);
    [-1, 1].forEach(function (s) {
      d.leg(side(s, 7, y + 39), side(s, 13, y + 63), side(s, 7, y + 73), side(s, 4, y + 75));
    });
    // Cinto com anilha suspensa entre as coxas.
    d.line([[66, y + 38], [84, y + 38]], 4, d.steel);
    d.line([[75, y + 38], [75, y + 54]], 3, d.steel);
    plate(d, [75, y + 54], 8);
    [-1, 1].forEach(function (s) {
      var hand = side(s, w, bar);
      d.arm(side(s, 13, y), end ? side(s, w + 2, bar + 21) : side(s, (w + 13) / 2 + 1, (y + bar) / 2), hand);
    });
  },
    'Prenda a carga de forma segura no cinto ou entre os pés e pendure-se na barra com os braços estendidos. Mantenha o abdômen firme.',
    'Puxe o corpo levando os cotovelos para baixo até o queixo passar a barra, sem balançar a carga.',
    'Desça devagar até estender os braços, mantendo o controle durante todo o trajeto.');

  teach('muscle-up', function (d, end) {
    var bar = [74, 60];
    d.line([[74, 60], [74, 136]], 4, d.steel);
    d.dot(bar, 6, d.steel);
    if (end) {
      var sTop = [74, 24], hTop = [74, 63];
      d.leg(hTop, [76, 95], [74, 128], [85, 130]);
      d.body([74, 6], sTop, hTop);
      d.arm(sTop, [72, 42], bar);
    } else {
      var sLow = [64, 82], hLow = [76, 119];
      d.leg(hLow, [106, 108], [94, 135], [104, 136]);
      d.body([60, 64], sLow, hLow);
      d.arm(sLow, joint(sLow, bar, UPPER, FORE, 1), bar);
    }
  },
    'Exercício avançado de transição na barra: busque orientação presencial e domine antes a barra fixa e o mergulho nas paralelas como alternativas mais seguras.',
    'Apenas se tiver controle e espaço livre, puxe o corpo com firmeza até o peito se aproximar da barra e conduza os ombros sobre ela sem trancos.',
    'Estenda os braços acima da barra e desça de volta com controle, interrompendo se houver dor nos ombros ou nos cotovelos.');

  teach('remada-meadows', function (d, end) {
    var hip = [48, 78], shoulder = [81, 57], hand = end ? [76, 78] : [84, 102];
    var pivot = [8, 134], len = Math.hypot(hand[0] - pivot[0], hand[1] - pivot[1]);
    var endPlate = [round(hand[0] + (hand[0] - pivot[0]) * 9 / len), round(hand[1] + (hand[1] - pivot[1]) * 9 / len)];
    d.line([pivot, endPlate], 5, d.steel);
    d.dot(pivot, 4, d.steel);
    d.leg(hip, [56, 108], [48, 135], [62, 136]);
    d.leg(hip, [76, 101], [74, 135], [88, 136]);
    d.body(at(shoulder, NECK, -32.5), shoulder, hip);
    stillArm(d, shoulder, [80, 79], [76, 99]);
    plate(d, endPlate, 9);
    d.arm(shoulder, end ? [58, 60] : [83, 80], hand);
  },
    'Posicione-se de lado para a ponta livre da barra apoiada no chão, com base afastada e tronco inclinado com a coluna neutra. Apoie a mão livre na coxa.',
    'Puxe a ponta da barra levando o cotovelo para trás e para o lado, sem girar o tronco.',
    'Estenda o braço devagar até o início e repita do outro lado ao terminar a série.');

  teach('remada-renegada', function (d, end) {
    var pivot = [130, 128], toe = [134, 137], len = SHIN + THIGH + TORSO, dir = 199;
    var shoulder = at(pivot, len, dir), hip = at(pivot, len - TORSO, dir);
    var floorHand = [round(shoulder[0] + 5), 132];
    var hand = end ? [round(hip[0] - 8), round(hip[1] + 2)] : [round(floorHand[0] - 8), 132];
    var elbow = end ? [round(shoulder[0] + 22), round(shoulder[1] - 6)] : joint(shoulder, hand, UPPER, FORE, -1);
    d.leg(hip, at(pivot, SHIN, dir), pivot, toe);
    d.body(at(shoulder, NECK, dir), shoulder, hip);
    stillArm(d, shoulder, joint(shoulder, floorHand, UPPER, FORE, -1), floorHand);
    d.weight(floorHand);
    d.arm(shoulder, elbow, hand);
    d.weight(hand);
  },
    'Entre em posição de prancha alta com as mãos apoiadas em dois halteres firmes e os pés bem afastados. Mantenha o abdômen contraído.',
    'Puxe um halter em direção ao quadril, levando o cotovelo junto ao corpo sem girar o quadril.',
    'Apoie o halter de volta no chão com controle e alterne o lado sem perder o alinhamento.');

  // --- LOMBAR ---

  teach('hiperextensao-lombar', function (d, end) {
    var hip = [70, 80], legDir = 43;
    var knee = at(hip, THIGH, legDir), ankle = at(knee, SHIN, legDir);
    var torsoDir = end ? -137 : 128;
    var shoulder = at(hip, TORSO, torsoDir), head = at(shoulder, NECK, torsoDir);
    var chest = at(shoulder, 16, torsoDir + 180);
    // Banco romano 45 graus.
    d.line([[72, 86], [72, 136]], 4, d.steel);
    d.line([[72, 86], [122, 136]], 5, d.steel);
    d.dot([70, 86], 6, d.steel);
    d.dot([112, 127], 5, d.steel);
    d.leg(hip, knee, ankle, at(ankle, 10, 133));
    d.body(head, shoulder, hip);
    d.arm(shoulder, at(shoulder, 18, torsoDir + 140), chest);
  },
    'Apoie o quadril na almofada do banco romano e prenda os tornozelos no suporte. Cruze os braços no peito e alinhe o corpo.',
    'Incline o tronco para baixo a partir do quadril com a coluna neutra e suba até alinhar costas e pernas.',
    'Evite arquear a lombar além da linha das pernas e controle a descida em cada repetição.');

  teach('extensao-lombar-maquina', function (d, end) {
    var hip = [60, 96], dir = end ? -102 : -52;
    var shoulder = at(hip, TORSO, dir), head = at(shoulder, NECK, dir);
    var pad = at(shoulder, 10, dir + 180);
    var backPad = [round(pad[0] - 8), round(pad[1] + 2)];
    d.bench([42, 107], [84, 107]);
    d.line([[116, 124], [128, 114]], 6, d.steel);
    d.line([[122, 120], [122, 136]], 4, d.steel);
    d.line([[56, 98], backPad], 4, d.steel);
    d.dot(backPad, 6, d.steel);
    d.dot([68, 92], 5, d.steel);
    d.leg(hip, [90, 96], [116, 118], [125, 111]);
    d.body(head, shoulder, hip);
    d.arm(shoulder, joint(shoulder, [68, 96], UPPER, FORE, -1), [68, 96]);
  },
    'Ajuste o apoio nas costas na altura das escápulas, prenda os pés na base e mantenha o quadril firme no assento.',
    'Empurre o apoio para trás estendendo o tronco até ficar ereto, sem dar trancos.',
    'Volte à frente devagar controlando o retorno da carga, sem soltar as placas.');

  teach('superman', function (d, end) {
    var hip = [80, 130];
    var shoulder = end ? [42, 118] : [41, 130];
    var head = end ? [24, 112] : [23, 128];
    var knee = end ? [111, 122] : [112, 131];
    var ankle = end ? [138, 112] : [138, 133];
    var toe = end ? [143, 118] : [142, 136];
    var elbow = end ? [22, 112] : [22, 133];
    var hand = end ? [8, 108] : [8, 134];
    d.leg(hip, knee, ankle, toe, end);
    d.body(head, shoulder, hip);
    d.arm(shoulder, elbow, hand);
  },
    'Deite de bruços em um colchonete com os braços estendidos à frente e as pernas estendidas atrás. Mantenha o olhar voltado para o chão.',
    'Eleve suavemente o peito, os braços e as pernas do chão ao mesmo tempo, contraindo glúteos e lombar.',
    'Sustente por um instante sem forçar o pescoço e desça devagar até apoiar no chão.');

  teach('levantamento-terra-parcial', function (d, end) {
    var hip = end ? [66, 71] : [48, 82];
    var shoulder = end ? [66, 32] : [80, 61];
    var head = end ? [66, 14] : [95, 51];
    var knee = end ? [66, 103] : [72, 104];
    var hand = end ? [74, 75] : [82, 98];
    var elbow = end ? [67, 54] : [81, 80];
    // Rack com pino de segurança na altura dos joelhos.
    d.line([[98, 18], [98, 136]], 4, d.steel);
    d.line([[74, 106], [98, 106]], 6, d.steel);
    d.leg(hip, knee, [66, 135], [82, 136], true);
    d.body(head, shoulder, hip);
    d.arm(shoulder, elbow, hand);
    plate(d, hand, 8);
  },
    'Ajuste os apoios do rack perto da altura dos joelhos. Aproxime as canelas da barra, leve o quadril para trás e mantenha a coluna neutra.',
    'Empurre o chão com os pés e estenda o quadril até ficar em pé, mantendo a barra rente às coxas.',
    'Leve o quadril para trás e apoie a barra de volta nos suportes com controle, sem soltar o peso.');
}
