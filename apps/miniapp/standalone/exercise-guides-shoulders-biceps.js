// Ombros e bíceps: dois quadros por movimento (Início e Movimento), desenhados só com as
// primitivas de exercise-guides.js. Coordenadas no viewBox 0 -6 150 156, piso em y = 140.
// Vista lateral: em pé ou sentado olhando para a direita; deitado de bruços com a cabeça à direita.
// Vista frontal: figura espelhada em torno de x = 75. Deitado de lado: vista de frente para o peito.
function registerShouldersBicepsGuides(teach) {
  'use strict';
  // Os mesmos comprimentos de segmento das figuras já existentes.
  var NECK = 18, TORSO = 39, UPPER = 22, FORE = 22, THIGH = 32, SHIN = 33, RAD = Math.PI / 180;

  function round(n) { return Math.round(n * 10) / 10; }
  // Ponto a len unidades de p, no ângulo deg (0 = direita, 90 = para baixo).
  function at(p, len, deg) {
    return [round(p[0] + len * Math.cos(deg * RAD)), round(p[1] + len * Math.sin(deg * RAD))];
  }
  function heading(a, b) { return Math.atan2(b[1] - a[1], b[0] - a[0]) / RAD; }
  // Articulação do meio entre duas pontas fixas. Numa figura de perfil virada para a direita,
  // bend 1 manda o cotovelo para trás e para baixo; -1, para a frente.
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
  // Vista frontal: lado do corpo (sign -1 ou 1) a x unidades do centro, na altura y.
  function side(sign, x, y) { return [round(75 + sign * x), round(y)]; }

  // Aparelhos: coluna com polia, cabo, pegada vertical (corda) e halter de pegada neutra visto de lado.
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
  function hammer(d, elbow, hand) {
    var u = heading(elbow, hand), a = at(hand, 7, u + 90), b = at(hand, 7, u - 90);
    d.line([a, b], 4, d.ink);
    d.dot(a, 4.5, d.ink);
    d.dot(b, 4.5, d.ink);
  }
  // Halter visto de frente com as palmas para trás: barra deitada com as duas cabeças.
  function flatBell(d, hand) {
    d.line([[hand[0] - 7, hand[1]], [hand[0] + 7, hand[1]]], 4, d.ink);
    d.dot([hand[0] - 7, hand[1]], 4.5, d.ink);
    d.dot([hand[0] + 7, hand[1]], 4.5, d.ink);
  }

  // Em pé, de perfil, olhando para a direita: as mesmas medidas da rosca do módulo principal.
  var HIP = [66, 71], SHOULDER = [66, 32];
  function standing(d) {
    d.body([66, 14], SHOULDER, HIP);
    d.leg(HIP, [66, 103], [66, 135], [82, 136]);
  }
  // Rosca de pé: cotovelo parado junto ao tronco, antebraço embaixo ou em cima.
  var ELBOW = at(SHOULDER, UPPER, 87), LOW = at(ELBOW, FORE, 72), HIGH = at(ELBOW, FORE, -55);

  // Em pé, de frente, em escala k (k < 1 deixa caber um braço acima da cabeça).
  function standFront(d, k) {
    k = k || 1;
    var hip = round(135 - 64 * k), y = round(hip - TORSO * k);
    d.body([75, round(y - NECK * k)], [75, y], [75, hip], true);
    [-1, 1].forEach(function (s) {
      d.leg(side(s, 6, hip), side(s, 6 + 8 * k, hip + 32 * k), side(s, 6 + 9 * k, 135), side(s, 16 + 9 * k, 136));
    });
    return { y: y, hip: hip, shoulder: function (s) { return side(s, round(13 * k), y); } };
  }
  // Sentado num banco, de frente.
  function seatFront(d, y) {
    d.bench([49, 111], [101, 111]);
    d.body([75, y - NECK], [75, y], [75, y + TORSO], true);
    [-1, 1].forEach(function (s) {
      d.leg(side(s, 6, y + 39), side(s, 14, y + 42), side(s, 15, 135), side(s, 25, 136));
    });
  }
  // Sentado de perfil, tronco reto: os mesmos pontos do supino máquina.
  function seatSide(d, back) {
    d.bench([28, 111], [74, 111]);
    if (back) d.line([[34, 58], [34, 108]], 6, d.steel);
    d.leg([46, 100], [78, 100], [78, 134], [92, 136]);
    d.body([46, 43], [46, 61], [46, 100]);
  }
  // Banco inclinado de bruços, cabeça à direita. lean é o ângulo do tronco; devolve o ombro.
  function proneIncline(d, lean) {
    var hip = [52, 90], shoulder = at(hip, TORSO, -lean), ankle = [12, 132];
    var low = at(hip, 10, 90 - lean), high = at(at(shoulder, -3, -lean), 10, 90 - lean), foot = at(low, 14, -lean);
    d.line([low, [low[0], 136]], 4, d.steel);
    d.line([foot, [foot[0], 136]], 4, d.steel);
    d.line([low, high], 7, d.steel);
    d.leg(hip, joint(hip, ankle, THIGH, SHIN, -1), ankle, [19, 137]);
    d.body(at(shoulder, NECK, -lean + 10), shoulder, hip);
    return shoulder;
  }

  // ---------- Ombros ----------

  teach('desenvolvimento-maquina', function (d, end) {
    var y = 61;
    d.line([[75, 24], [75, 100]], 30, d.steel);
    seatFront(d, y);
    [-1, 1].forEach(function (s) {
      var hand = end ? side(s, 24, y - 41) : side(s, 30, y - 8);
      d.line([hand, side(s, 46, y + 34)], 4, d.steel);
      d.line([[hand[0] - 6, hand[1]], [hand[0] + 6, hand[1]]], 5, d.ink);
      d.arm(side(s, 13, y), end ? side(s, 20, y - 20) : side(s, 31, y + 12), hand);
    });
  },
    'Ajuste o assento para as pegadas ficarem na altura dos ombros. Apoie as costas no encosto e os pés no chão.',
    'Empurre as pegadas para cima até quase estender os cotovelos, sem tirar a lombar do encosto.',
    'Desça devagar até as mãos voltarem à altura dos ombros.');

  teach('desenvolvimento-smith', function (d, end) {
    var hand = end ? [62, 20] : [62, 50];
    rail(d, 62);
    seatSide(d, true);
    reach(d, [46, 61], hand, 1);
    d.weight(hand);
  },
    'Sente-se no banco com encosto sob a barra do smith, de modo que ela desça à frente do rosto. Segure com as palmas para a frente, um pouco além da largura dos ombros.',
    'Destrave e empurre a barra para cima até quase estender os cotovelos, sem arquear a lombar.',
    'Desça devagar até a barra chegar à altura do queixo.');

  teach('desenvolvimento-arnold', function (d, end) {
    var y = 61;
    seatFront(d, y);
    [-1, 1].forEach(function (s) {
      var hand = end ? side(s, 24, y - 42) : side(s, 13, y - 8);
      d.arm(side(s, 13, y), end ? side(s, 19, y - 21) : side(s, 12, y + 10), hand);
      d.weight(hand);
    });
  },
    'Sente-se com as costas apoiadas e segure os halteres à frente do peito, com as palmas voltadas para você e os cotovelos à frente.',
    'Empurre os halteres para cima enquanto abre os cotovelos e gira as palmas para a frente, até quase estender os braços.',
    'Desça pelo mesmo caminho, girando as palmas de volta para você.');

  teach('desenvolvimento-kettlebell', function (d, end) {
    var k = 0.88, f = standFront(d, k), shoulder = f.shoulder(1);
    var hand = end ? side(1, 19, 8) : side(1, 11, f.y + 8);
    d.arm(f.shoulder(-1), side(-1, 16, f.y + 19), side(-1, 18, f.y + 37));
    d.weight([hand[0] + 6, hand[1] + 5]);
    // Na posição de apoio o cotovelo fica sob a mão, à frente das costelas.
    if (end) reach(d, shoulder, hand, 1, k);
    else d.arm(shoulder, side(1, 14, f.y + 17), hand);
  },
    'Em pé, apoie o kettlebell na frente do ombro, com o punho reto, o corpo do kettlebell descansando no antebraço e o cotovelo sob a mão.',
    'Contraia abdômen e glúteos e empurre o kettlebell para cima até estender o braço, com o bíceps perto da orelha.',
    'Desça devagar até apoiar o kettlebell de novo no ombro e troque de lado ao fim da série.');

  teach('desenvolvimento-landmine', function (d, end) {
    // Barra presa no chão à frente: a mão anda num arco em volta da ponta presa.
    var k = 0.8, anchor = [141, 134], hip = [30, 86], shoulder = at(hip, TORSO * k, -84);
    var start = [shoulder[0] + 8, shoulder[1] + 2], bar = Math.hypot(anchor[0] - start[0], anchor[1] - start[1]);
    var hand = end ? joint(shoulder, anchor, 43 * k, bar, -1) : start;
    var plate = at(hand, 10, heading(hand, anchor));
    d.line([hand, anchor], 4, d.steel);
    d.dot(anchor, 4, d.steel);
    d.leg(hip, joint(hip, [12, 135], 32 * k, 33 * k, -1), [12, 135], [22, 136]);
    d.body(at(shoulder, NECK * k, -84), shoulder, hip);
    d.leg(hip, joint(hip, [46, 135], 32 * k, 33 * k, -1), [46, 135], [57, 136]);
    d.weight(plate);
    reach(d, shoulder, hand, 1, k);
  },
    'Fique de frente para a ponta presa da barra, com um pé um pouco à frente. Segure a outra ponta na altura do ombro, com o cotovelo à frente do tronco.',
    'Empurre a barra para cima e para a frente até estender o braço, sem girar nem arquear o tronco.',
    'Desça devagar até a ponta da barra voltar à altura do ombro.');

  teach('desenvolvimento-unilateral-halter', function (d, end) {
    var y = 61, hand = end ? side(1, 24, y - 42) : side(1, 29, y - 9);
    seatFront(d, y);
    d.arm(side(-1, 13, y), side(-1, 22, y + 20), side(-1, 15, y + 37));
    d.arm(side(1, 13, y), end ? side(1, 19, y - 21) : side(1, 29, y + 10), hand);
    d.weight(hand);
  },
    'Sente-se com as costas apoiadas e segure um halter na altura do ombro, com a palma para a frente. Apoie a outra mão na coxa.',
    'Empurre o halter para cima até quase estender o braço, sem inclinar o tronco para o lado.',
    'Desça devagar até a altura do ombro e troque de lado ao fim da série.');

  teach('elevacao-lateral-polia', function (d, end) {
    var f, hand = end ? side(1, 55, 35) : [74, 74];
    post(d, 8);
    f = standFront(d);
    d.arm(f.shoulder(-1), side(-1, 26, 48), side(-1, 14, 66));
    cable(d, [14, 130], hand);
    d.arm(f.shoulder(1), end ? side(1, 34, 32) : joint(f.shoulder(1), hand, UPPER, FORE, 1), hand);
  },
    'De lado para a polia baixa, segure a pegada com a mão mais distante, à frente do quadril. Apoie a outra mão na cintura.',
    'Eleve o braço para o lado até a altura do ombro, com o cotovelo levemente flexionado e sem inclinar o tronco.',
    'Desça devagar até a mão voltar à frente do quadril, mantendo o cabo tenso.');

  teach('elevacao-lateral-maquina', function (d, end) {
    var y = 61;
    d.line([[75, 30], [75, 98]], 30, d.steel);
    seatFront(d, y);
    [-1, 1].forEach(function (s) {
      var elbow = end ? side(s, 35, y - 1) : side(s, 16, y + 21);
      d.dot(side(s, end ? 43 : 23, elbow[1] - 3), 6, d.steel);
      d.arm(side(s, 13, y), elbow, [elbow[0] - s * 4, elbow[1] + 9]);
    });
  },
    'Ajuste o assento para os ombros ficarem alinhados ao eixo da máquina. Apoie as costas e encaixe as almofadas na parte de fora dos braços, perto dos cotovelos.',
    'Eleve os cotovelos para os lados até a altura dos ombros, sem encolher os ombros.',
    'Desça devagar, sem deixar as placas baterem.');

  teach('elevacao-lateral-elastico', function (d, end) {
    var f = standFront(d);
    d.line([[58, 138], [92, 138]], 3, d.steel);
    [-1, 1].forEach(function (s) {
      var hand = end ? side(s, 55, 35) : side(s, 19, 75);
      d.line([side(s, 12, 137), hand], 2, d.steel);
      d.arm(f.shoulder(s), end ? side(s, 34, 32) : side(s, 17, 54), hand);
    });
  },
    'Pise no meio do elástico com os pés na largura do quadril e segure uma ponta em cada mão, ao lado das coxas.',
    'Abra os braços até a altura dos ombros, com os cotovelos levemente flexionados e sem encolher os ombros.',
    'Desça devagar, controlando o retorno do elástico.');

  teach('elevacao-lateral-inclinada', function (d, end) {
    // Deitado de lado no encosto inclinado, visto de frente: os dois ombros aparecem um sobre o outro.
    var lean = -130, hip = [88, 96], mid = at(hip, TORSO, lean), up = lean + 90;
    var top = at(mid, 12, up), bottom = at(mid, 12, up + 180), seat = at(hip, 22, up + 180), rest = at(seat, 62, lean);
    // No início o braço aponta para a frente do corpo: visto de frente, a mão fica sobre o umbigo.
    var hand = end ? at(top, 43, -90) : at(mid, 24, lean + 180);
    var elbow = end ? at(top, 22, -93) : [round((top[0] + hand[0]) / 2), round((top[1] + hand[1]) / 2)];
    d.line([rest, seat, [120, seat[1]]], 7, d.steel);
    d.line([seat, [seat[0], 136]], 4, d.steel);
    d.line([[114, seat[1]], [114, 136]], 4, d.steel);
    d.arm(bottom, joint(bottom, rest, UPPER, FORE, 1), rest);
    d.leg(at(hip, 6, up + 180), joint(at(hip, 6, up + 180), [108, 135], THIGH, SHIN, -1), [108, 135], [118, 136]);
    d.body(at(mid, NECK, lean), mid, hip, true);
    d.leg(at(hip, 6, up), joint(at(hip, 6, up), [124, 135], THIGH, SHIN, -1), [124, 135], [134, 136]);
    d.arm(top, elbow, hand);
    d.weight(hand);
  },
    'Deite de lado no banco inclinado, com o ombro de baixo apoiado no encosto. Segure o halter com a mão de cima, à frente do corpo, perto do umbigo.',
    'Eleve o braço para o lado, com o cotovelo levemente flexionado, até ele apontar para o teto.',
    'Desça devagar pelo mesmo caminho e troque de lado ao fim da série.');

  teach('elevacao-em-y', function (d, end) {
    var shoulder = proneIncline(d, 38), hand = end ? at(shoulder, 43, -60) : [shoulder[0] + 1, round(shoulder[1] + 43)];
    reach(d, shoulder, hand, end ? 1 : -1);
    d.weight(hand);
  },
    'Deite de bruços no banco inclinado, com os pés no chão. Segure os halteres com os braços estendidos para baixo e os polegares para cima.',
    'Eleve os braços à frente e um pouco para fora, formando um Y com o tronco, até ficarem na linha da cabeça, sem encolher os ombros.',
    'Desça devagar até os braços voltarem a ficar estendidos para baixo.');

  // Elevação frontal de perfil. load desenha a carga na mão.
  function frontRaise(load) {
    return function (d, end, row) {
      var hand = end ? at(SHOULDER, 43, -8) : [72, 75];
      if (load === 'polia') {
        post(d, 8);
        standing(d);
        cable(d, [13, 131], hand);
      } else standing(d);
      if (load === 'anilha') d.line([[hand[0] + 3, hand[1] - 13], [hand[0] + 3, hand[1] + 13]], 6, d.ink);
      reach(d, SHOULDER, hand, 1);
      if (load === 'peso') d.weight(hand);
    };
  }
  teach('elevacao-frontal-halter', frontRaise('peso'),
    'Em pé, segure os halteres à frente das coxas, com as palmas voltadas para as coxas e os cotovelos levemente flexionados.',
    'Eleve os braços à frente até a altura dos ombros, com as palmas para baixo e sem balançar o tronco.',
    'Desça devagar até os halteres voltarem à frente das coxas.');
  teach('elevacao-frontal-barra', frontRaise('peso'),
    'Em pé, segure a barra à frente das coxas, com as palmas para trás e as mãos na largura dos ombros.',
    'Eleve a barra à frente até a altura dos ombros, com os cotovelos levemente flexionados e o tronco firme.',
    'Desça a barra devagar até as coxas, sem embalo.');
  teach('elevacao-frontal-polia', frontRaise('polia'),
    'De costas para a polia baixa, segure a pegada à frente das coxas, com o cabo passando entre as pernas e a palma voltada para trás.',
    'Eleve o braço à frente até a altura do ombro, com o cotovelo levemente flexionado e sem inclinar o tronco.',
    'Desça devagar até a frente das coxas, mantendo o cabo tenso.');
  teach('elevacao-frontal-anilha', frontRaise('anilha'),
    'Em pé, segure a anilha à frente do quadril com as duas mãos nas laterais, com os cotovelos levemente flexionados.',
    'Eleve a anilha à frente até a altura dos ombros, sem arquear a lombar.',
    'Desça devagar até a anilha voltar à frente do quadril.');

  teach('crucifixo-invertido-maquina', function (d, end) {
    var y = 61;
    seatFront(d, y);
    d.line([[75, 76], [75, 92]], 24, d.steel);
    [-1, 1].forEach(function (s) {
      var hand = end ? side(s, 52, y + 1) : side(s, 9, y + 3);
      grip(d, hand);
      d.arm(side(s, 13, y), end ? side(s, 31, y - 1) : side(s, 20, y + 5), hand);
    });
  },
    'Sente-se de frente para o aparelho, com o peito no apoio. Ajuste o assento para as pegadas ficarem na altura dos ombros e segure-as com as palmas voltadas uma para a outra.',
    'Abra os braços para os lados em arco, com os cotovelos levemente flexionados, até ficarem alinhados ao tronco.',
    'Volte devagar até as mãos ficarem à frente do peito.');

  teach('crucifixo-invertido-polia', function (d, end) {
    var f;
    function hand(s) { return end ? side(s, 54, 34) : side(s, -10, 38); }
    post(d, 8);
    post(d, 142);
    f = standFront(d);
    // Cada mão segura o cabo da polia do lado oposto.
    [-1, 1].forEach(function (s) { cable(d, side(-s, 62, 26), hand(s)); });
    [-1, 1].forEach(function (s) {
      d.arm(f.shoulder(s), end ? side(s, 33, 32) : side(s, 2, 37), hand(s));
    });
  },
    'Fique entre as duas polias, ajustadas na altura dos ombros. Cruze os braços à frente e segure o cabo da esquerda com a mão direita e o da direita com a esquerda.',
    'Abra os braços para os lados em arco, com os cotovelos levemente flexionados, até ficarem alinhados aos ombros.',
    'Volte devagar até cruzar as mãos à frente do peito.');

  teach('face-pull', function (d, end) {
    var hand = end ? [70, 12] : at(SHOULDER, 42, -14), knot = end ? [81, 13] : hand;
    post(d, 142);
    standing(d);
    cable(d, [137, 16], knot);
    if (end) d.line([hand, knot], 4, d.ink);
    else grip(d, hand);
    d.arm(SHOULDER, end ? [58, 30] : joint(SHOULDER, hand, UPPER, FORE, 1), hand);
  },
    'De frente para a polia alta, ajustada na altura do rosto ou um pouco acima, segure a corda com as palmas voltadas uma para a outra e os braços estendidos.',
    'Puxe a corda em direção ao rosto, abrindo as mãos e levando os cotovelos para os lados, na altura dos ombros.',
    'Estenda os braços devagar, sem deixar o tronco ir à frente.');

  // Remada alta de frente. bar desenha a carga na altura das mãos.
  function uprightRow(bar) {
    return function (d, end) {
      var f, hy = end ? 50 : 76;
      if (bar === 'smith') { rail(d, 34); rail(d, 116); }
      f = standFront(d);
      if (bar === 'polia') {
        cable(d, [75, 131], [75, hy]);
        d.line([side(-1, 16, hy), side(1, 16, hy)], 4, d.steel);
      } else if (bar !== 'halter') {
        d.line([side(-1, 56, hy), side(1, 56, hy)], 4, d.steel);
        [-1, 1].forEach(function (s) { d.line([side(s, 51, hy - 11), side(s, 51, hy + 11)], 6, d.ink); });
      }
      [-1, 1].forEach(function (s) {
        var hand = side(s, bar === 'halter' ? 12 : 10, hy);
        if (bar === 'halter') flatBell(d, hand);
        d.arm(f.shoulder(s), end ? side(s, 30, 38) : side(s, 12, 54), hand);
      });
    };
  }
  teach('remada-alta-barra', uprightRow('barra'),
    'Em pé, segure a barra à frente das coxas, com as palmas para trás e as mãos um pouco mais próximas que a largura dos ombros.',
    'Puxe a barra rente ao corpo, levando os cotovelos para os lados, até eles chegarem à altura dos ombros.',
    'Desça a barra devagar até as coxas.');
  teach('remada-alta-polia', uprightRow('polia'),
    'De frente para a polia baixa, segure a barra reta à frente das coxas, com as palmas para trás e as mãos próximas.',
    'Puxe a barra rente ao corpo, levando os cotovelos para os lados, até eles chegarem à altura dos ombros.',
    'Desça devagar até as coxas, mantendo o cabo tenso.');
  teach('remada-alta-halter', uprightRow('halter'),
    'Em pé, segure um halter em cada mão à frente das coxas, com as palmas para trás.',
    'Puxe os halteres rente ao corpo, levando os cotovelos para os lados, até eles chegarem à altura dos ombros.',
    'Desça os halteres devagar até as coxas.');
  teach('remada-alta-smith', uprightRow('smith'),
    'Ajuste a barra do smith na altura do meio das coxas. Segure com as palmas para trás, as mãos na largura dos ombros, e destrave a barra.',
    'Puxe a barra para cima, levando os cotovelos para os lados, até eles chegarem à altura dos ombros.',
    'Desça devagar até as coxas e trave a barra ao fim da série.');

  // Rotação do ombro de pé, de frente: cotovelo dobrado a 90 graus e preso à cintura.
  function rotation(outward) {
    return function (d, end) {
      var f, x = outward ? 8 : 142, across = side(1, -6, 57), away = side(1, 31, 57);
      var hand = outward === end ? away : across;
      post(d, x);
      f = standFront(d);
      d.arm(f.shoulder(-1), side(-1, 17, 54), side(-1, 19, 75));
      cable(d, [outward ? 13 : 137, 57], hand);
      d.arm(f.shoulder(1), side(1, 15, 54), hand);
    };
  }
  teach('rotacao-externa-polia', rotation(true),
    'Ajuste a polia na altura do cotovelo e fique de lado para ela. Segure a pegada com a mão mais distante, com o cotovelo dobrado a 90 graus junto à cintura e a mão à frente do abdômen.',
    'Gire o antebraço para fora, afastando a mão do corpo, sem descolar o cotovelo da cintura.',
    'Volte devagar até a mão ficar de novo à frente do abdômen.');
  teach('rotacao-interna-polia', rotation(false),
    'Ajuste a polia na altura do cotovelo e fique de lado para ela. Segure a pegada com a mão mais próxima, com o cotovelo dobrado a 90 graus junto à cintura.',
    'Gire o antebraço para dentro até a mão ficar à frente do abdômen, sem descolar o cotovelo da cintura.',
    'Volte devagar, deixando a mão se afastar do corpo até o início.');

  teach('rotacao-externa-halter', function (d, end) {
    // Deitado de lado no chão, visto de frente: ombros um sobre o outro, cabeça à esquerda.
    // Os joelhos dobram em direção a quem olha, por isso as pernas aparecem mais curtas.
    var y = 118, mid = [44, y], hip = [83, y], top = [44, y - 12], bottom = [44, y + 12];
    var elbow = [66, y - 12], hand = end ? [66, y - 34] : [66, y + 9];
    d.arm(bottom, [23, 133], [6, 131]);
    d.leg([83, y + 6], [110, y + 8], [136, y + 10], [140, y + 11]);
    d.body([26, y - 2], mid, hip, true);
    d.leg([83, y - 6], [110, y - 4], [136, y - 2], [140, y - 1]);
    d.arm(top, elbow, hand);
    d.weight(hand);
  },
    'Deite de lado com a cabeça apoiada no braço de baixo. Segure o halter com a mão de cima, com o cotovelo dobrado a 90 graus junto à cintura e o antebraço à frente do abdômen.',
    'Gire o antebraço para cima, sem descolar o cotovelo do corpo, até apontar para o teto ou até onde for confortável.',
    'Desça devagar até o antebraço voltar à frente do abdômen e troque de lado ao fim da série.');

  teach('flexao-pike', function (d, end) {
    // V invertido: pés e mãos parados, o quadril alto e a cabeça descendo à frente das mãos.
    var hand = [40, 136], ankle = [106, 132], shoulder = end ? [36, 113] : [44, 93];
    var hip = joint(shoulder, ankle, TORSO, THIGH + SHIN, -1);
    d.leg(hip, at(hip, THIGH, heading(hip, ankle)), ankle, [116, 137]);
    d.body(at(shoulder, NECK, heading(hip, shoulder)), shoulder, hip);
    d.arm(shoulder, joint(shoulder, hand, UPPER, FORE, -1), hand);
  },
    'Apoie mãos e pés no chão e eleve o quadril, formando um V invertido. Deixe as mãos na largura dos ombros e as pernas estendidas.',
    'Dobre os cotovelos e leve o topo da cabeça em direção ao chão, à frente das mãos, mantendo o quadril alto.',
    'Empurre o chão até estender os braços, sem deixar o quadril cair.');

  // ---------- Bíceps ----------

  teach('rosca-alternada-halter', function (d, end) {
    standing(d);
    d.arm(SHOULDER, ELBOW, LOW);
    hammer(d, ELBOW, LOW);
    if (end) {
      d.arm(SHOULDER, ELBOW, HIGH);
      d.weight(HIGH);
    }
  },
    'Em pé, segure um halter em cada mão ao lado do corpo, com as palmas voltadas para as coxas e os cotovelos junto ao tronco.',
    'Dobre um cotovelo e suba o halter girando a palma para cima, sem afastar o braço do corpo nem balançar o tronco.',
    'Desça devagar, girando a palma de volta para a coxa, e repita com o outro braço.');

  teach('rosca-martelo-cruzada', function (d, end) {
    var f = standFront(d), hand = end ? side(1, -5, 44) : side(1, 19, 75);
    d.arm(f.shoulder(-1), side(-1, 17, 54), side(-1, 19, 75));
    d.weight(side(-1, 19, 75));
    d.arm(f.shoulder(1), end ? side(1, 14, 54) : side(1, 17, 54), hand);
    d.weight(hand);
  },
    'Em pé, segure um halter em cada mão ao lado do corpo, com as palmas voltadas para as coxas.',
    'Dobre um cotovelo e leve o halter na diagonal, à frente do peito, em direção ao ombro oposto, sem girar o punho.',
    'Desça pelo mesmo caminho e repita com o outro braço.');

  // Rosca de pé de frente para a polia baixa. kind: corda, barra ou unilateral (pegada única).
  function cableCurl(kind) {
    return function (d, end) {
      var hand = end ? HIGH : LOW;
      post(d, 142);
      // Na unilateral, a mão livre fica na cintura, atrás do tronco.
      if (kind === 'unilateral') d.arm(SHOULDER, [54, 50], [64, 67]);
      standing(d);
      cable(d, [136, 131], hand);
      if (kind === 'corda') grip(d, hand);
      d.arm(SHOULDER, ELBOW, hand);
      if (kind !== 'corda') handle(d, hand);
    };
  }
  teach('rosca-martelo-polia', cableCurl('corda'),
    'De frente para a polia baixa, segure a corda com as palmas voltadas uma para a outra e os cotovelos junto ao corpo.',
    'Dobre os cotovelos e leve a corda em direção aos ombros, mantendo os braços parados.',
    'Desça devagar até estender os braços, mantendo o cabo tenso.');
  teach('rosca-direta-polia', cableCurl('barra'),
    'De frente para a polia baixa, segure a barra com as palmas para cima, na largura dos ombros, e os cotovelos junto ao corpo.',
    'Dobre os cotovelos e leve a barra em direção aos ombros, sem balançar o tronco.',
    'Desça devagar até estender os braços, mantendo o cabo tenso.');
  teach('rosca-unilateral-polia', cableCurl('unilateral'),
    'De frente para a polia baixa, segure a pegada com uma mão, com a palma para cima e o cotovelo junto ao corpo. Apoie a outra mão na cintura.',
    'Dobre o cotovelo e leve a pegada em direção ao ombro, sem levar o braço para a frente.',
    'Desça devagar até estender o braço e troque de lado ao fim da série.');

  teach('rosca-polia-alta', function (d, end) {
    var f;
    post(d, 8);
    post(d, 142);
    f = standFront(d);
    [-1, 1].forEach(function (s) {
      var elbow = side(s, 35, 32), hand = end ? side(s, 22, 15) : side(s, 57, 32);
      cable(d, side(s, 62, 12), hand);
      d.arm(f.shoulder(s), elbow, hand);
    });
  },
    'Fique entre as duas polias altas e segure uma pegada em cada mão, com as palmas para cima e os braços abertos na altura dos ombros.',
    'Dobre os cotovelos e traga as mãos em direção às orelhas, sem baixar os braços.',
    'Estenda os cotovelos devagar até o início.');

  teach('rosca-bayesiana', function (d, end) {
    // De costas para a polia baixa, com um pé à frente: o braço começa atrás do tronco.
    var hip = [62, 75], shoulder = at(hip, TORSO, -86);
    var elbow = at(shoulder, UPPER, 106), hand = end ? at(elbow, FORE, -40) : at(shoulder, 43, 112);
    post(d, 8);
    d.leg(hip, joint(hip, [40, 135], THIGH, SHIN, -1), [40, 135], [53, 136]);
    d.body(at(shoulder, NECK, -86), shoulder, hip);
    d.leg(hip, joint(hip, [86, 135], THIGH, SHIN, -1), [86, 135], [100, 136]);
    cable(d, [13, 128], hand);
    d.arm(shoulder, end ? elbow : joint(shoulder, hand, UPPER, FORE, -1), hand);
    handle(d, hand);
  },
    'De costas para a polia baixa, dê um passo à frente e segure a pegada com o braço estendido atrás do corpo e a palma para a frente.',
    'Dobre o cotovelo e leve a pegada em direção ao ombro, mantendo o cotovelo atrás do tronco.',
    'Desça devagar até estender o braço atrás do corpo e troque de lado ao fim da série.');

  // The side view hides the bar shape. Show a front detail above the pad.
  function preacher(load) {
    return function (d, end) {
      var hip = [44, 100], shoulder = at(hip, TORSO, -78), slope = 42;
      var elbow = at(shoulder, UPPER, slope), hand = at(elbow, FORE, end ? -72 : 56);
      // A almofada passa da linha do cotovelo e se apoia numa coluna entre as pernas.
      var padTop = at(at(shoulder, 8, slope), 8, slope + 90), padLow = at(at(elbow, 12, slope), 8, slope + 90);
      if (load === 'polia') post(d, 143);
      d.line([padLow, [padLow[0], 136]], 5, d.steel);
      d.line([padTop, padLow], 9, d.steel);
      d.bench([24, 111], [56, 111]);
      d.leg(hip, [76, 100], [76, 134], [90, 136]);
      d.body(at(shoulder, NECK, -70), shoulder, hip);
      if (load === 'polia') cable(d, [137, 131], hand);
      if (load === 'maquina') {
        d.line([elbow, at(hand, 4, heading(elbow, hand))], 5, d.steel);
        d.dot(elbow, 6, d.steel);
      }
      d.arm(shoulder, elbow, hand);
      if (load === 'martelo') hammer(d, elbow, hand);
      else if (load === 'polia' || load === 'maquina') handle(d, hand);
      else d.weight(hand);
      if (load === 'barra' || load === 'barra-w') {
        var bent = load === 'barra-w';
        var bar = bent ? [[77,19],[90,19],[102,12],[112,19],[122,12],[134,19],[145,19]]
          : [[77,19],[145,19]];
        d.line(bar, 3, d.steel);
        [83,139].forEach(function (x) {
          d.line([[x,12],[x,26]], 5, d.ink);
        });
        // The grip follows the diagonal sections of the EZ bar.
        var grip = 'var(--guide-copper, #bd7446)';
        d.line(bent ? [[93,17],[99,14]] : [[93,19],[99,19]], 6, grip);
        d.line(bent ? [[125,14],[131,17]] : [[125,19],[131,19]], 6, grip);
      }
    };
  }
  teach('rosca-scott-barra', preacher('barra'),
    'Sente-se no banco Scott com as axilas junto ao topo da almofada e a parte de trás dos braços apoiada nela. Segure a barra reta com as palmas para cima, na largura dos ombros.',
    'Dobre os cotovelos e leve a barra em direção aos ombros, sem tirar os braços da almofada.',
    'Desça devagar até quase estender os cotovelos, sem soltar o peso no final.');
  teach('rosca-scott-barra-w', preacher('barra-w'),
    'Apoie os braços no banco Scott. Segure a barra W nas curvas, com as palmas inclinadas para cima e os punhos alinhados.',
    'Dobre os cotovelos e aproxime a barra dos ombros. Mantenha os braços apoiados e os ombros baixos.',
    'Volte devagar, sem travar os cotovelos nem deixar o peso puxar os braços no fim da descida.');
  teach('rosca-scott-halter', preacher('halter'),
    'Apoie a parte de trás de um braço na almofada do banco Scott, com a axila junto ao topo. Segure o halter com a palma para cima.',
    'Dobre o cotovelo e leve o halter em direção ao ombro, sem tirar o braço da almofada.',
    'Desça devagar até quase estender o cotovelo e troque de lado ao fim da série.');
  teach('rosca-scott-maquina', preacher('maquina'),
    'Ajuste o assento para as axilas ficarem junto ao topo da almofada e os cotovelos alinhados ao eixo da máquina. Segure as pegadas com as palmas para cima.',
    'Dobre os cotovelos e leve as pegadas em direção aos ombros, sem tirar os braços da almofada.',
    'Desça devagar até quase estender os cotovelos, sem deixar as placas baterem.');
  teach('rosca-scott-polia', preacher('polia'),
    'Posicione o banco Scott de frente para a polia baixa. Apoie a parte de trás dos braços na almofada e segure a barra com as palmas para cima.',
    'Dobre os cotovelos e leve a barra em direção aos ombros, sem tirar os braços da almofada.',
    'Desça devagar até quase estender os cotovelos, mantendo o cabo tenso.');
  teach('rosca-scott-martelo', preacher('martelo'),
    'Apoie a parte de trás dos braços na almofada do banco Scott e segure os halteres com as palmas voltadas uma para a outra.',
    'Dobre os cotovelos e leve os halteres em direção aos ombros, sem girar os punhos.',
    'Desça devagar até quase estender os cotovelos, sem tirar os braços da almofada.');

  teach('rosca-maquina', function (d, end) {
    // Almofada mais deitada que a do Scott, com o eixo da máquina no cotovelo.
    var hip = [44, 100], shoulder = at(hip, TORSO, -84), slope = 20;
    var elbow = at(shoulder, UPPER, slope), hand = at(elbow, FORE, end ? -95 : 35);
    var padTop = at(at(shoulder, 6, slope), 8, slope + 90), padLow = at(at(elbow, 9, slope), 8, slope + 90);
    d.line([[padLow[0] - 4, padLow[1]], [padLow[0] - 4, 136]], 5, d.steel);
    d.line([padTop, padLow], 9, d.steel);
    d.bench([24, 111], [56, 111]);
    d.leg(hip, [76, 100], [76, 134], [90, 136]);
    d.body(at(shoulder, NECK, -84), shoulder, hip);
    d.line([elbow, at(hand, 4, heading(elbow, hand))], 5, d.steel);
    d.dot(elbow, 6, d.steel);
    d.arm(shoulder, elbow, hand);
    handle(d, hand);
  },
    'Ajuste o assento para os cotovelos ficarem alinhados ao eixo da máquina, com o peito junto ao apoio. Apoie os braços na almofada e segure as pegadas com as palmas para cima.',
    'Dobre os cotovelos e traga as pegadas em direção aos ombros, sem tirar os braços da almofada.',
    'Estenda os braços devagar, sem deixar as placas baterem.');

  teach('rosca-concentrada', function (d, end) {
    // Sentado e inclinado à frente, com o cotovelo apoiado na parte interna da coxa.
    var hip = [42, 100], shoulder = at(hip, TORSO, -48), elbow = at(shoulder, UPPER, 88);
    var hand = at(elbow, FORE, end ? -55 : 86);
    d.bench([14, 111], [52, 111]);
    d.arm(shoulder, joint(shoulder, [82, 96], UPPER, FORE, -1), [82, 96]);
    d.leg(hip, [74, 100], [76, 134], [90, 136]);
    d.body(at(shoulder, NECK, -40), shoulder, hip);
    d.arm(shoulder, elbow, hand);
    d.weight(hand);
  },
    'Sente-se na ponta do banco com as pernas afastadas. Apoie a parte de trás do braço na parte interna da coxa e segure o halter com a palma virada para a perna oposta.',
    'Dobre o cotovelo e leve o halter em direção ao ombro, sem tirar o braço da coxa.',
    'Desça devagar até estender o braço e troque de lado ao fim da série.');

  // Banco inclinado, sentado de costas: os braços pendem atrás da linha do tronco.
  function inclineCurl(neutral) {
    return function (d, end) {
      var hip = [56, 100], lean = -122, shoulder = at(hip, TORSO, lean);
      var seat = at(hip, 10, lean - 90), rest = at(seat, 62, lean), brace = at(seat, 34, lean);
      var elbow = [round(shoulder[0] + 0.3), round(shoulder[1] + UPPER)], hand = end ? at(elbow, FORE, -62) : [elbow[0], round(elbow[1] + FORE)];
      d.line([rest, seat, [84, seat[1]]], 7, d.steel);
      d.line([[80, seat[1]], [80, 136]], 4, d.steel);
      d.line([brace, [brace[0], 136]], 4, d.steel);
      d.leg(hip, [88, 100], [88, 134], [102, 136]);
      d.body(at(shoulder, NECK, -118), shoulder, hip);
      d.arm(shoulder, elbow, hand);
      if (neutral) hammer(d, elbow, hand);
      else d.weight(hand);
    };
  }
  teach('rosca-inclinada-halter', inclineCurl(false),
    'Sente-se no banco inclinado com as costas e a cabeça apoiadas. Deixe os braços estendidos para baixo, com as palmas para a frente.',
    'Dobre os cotovelos e suba os halteres sem levar os cotovelos à frente.',
    'Desça devagar até estender os braços por completo.');
  teach('rosca-martelo-inclinada', inclineCurl(true),
    'Sente-se no banco inclinado com as costas apoiadas e os braços estendidos para baixo, com as palmas voltadas para o corpo.',
    'Dobre os cotovelos e suba os halteres sem girar os punhos nem levar os cotovelos à frente.',
    'Desça devagar até estender os braços por completo.');

  teach('rosca-spider', function (d, end) {
    var shoulder = proneIncline(d, 40), elbow = [round(shoulder[0] + 0.4), round(shoulder[1] + UPPER)];
    var hand = end ? at(elbow, FORE, -45) : [elbow[0], round(elbow[1] + FORE)];
    d.arm(shoulder, elbow, hand);
    d.weight(hand);
  },
    'Deite de bruços no banco inclinado, com o peito apoiado e os pés no chão. Deixe os braços estendidos para baixo, com as palmas para a frente.',
    'Dobre os cotovelos e suba os halteres sem mover os braços nem tirar o peito do banco.',
    'Desça devagar até estender os braços.');

  teach('rosca-drag', function (d, end) {
    var hand = end ? [77, 50] : [74, 75];
    standing(d);
    reach(d, SHOULDER, hand, 1);
    d.weight(hand);
  },
    'Em pé, segure a barra à frente das coxas, com as palmas para a frente, na largura dos ombros.',
    'Suba a barra rente ao corpo, levando os cotovelos para trás, até a parte baixa do peito.',
    'Desça pelo mesmo caminho, com a barra encostando no corpo.');

  teach('rosca-zottman', function (d, end) {
    var hand = end ? HIGH : LOW, arc = [], a, tip;
    standing(d);
    d.arm(SHOULDER, ELBOW, hand);
    d.weight(hand);
    // No alto, uma seta curva lembra o giro das palmas para baixo.
    if (end) {
      for (a = 200; a <= 340; a += 35) arc.push(at(hand, 11, a));
      tip = arc[arc.length - 1];
      d.line(arc, 2, d.steel);
      d.line([at(tip, 4, 160), tip, at(tip, 4, 260)], 2, d.steel);
    }
  },
    'Em pé, segure um halter em cada mão ao lado do corpo, com as palmas para a frente e os cotovelos junto ao tronco.',
    'Suba os halteres com as palmas para cima. No alto, gire as palmas para baixo.',
    'Desça devagar com as palmas para baixo e, embaixo, gire-as de volta para a frente.');

  teach('rosca-elastico', function (d, end) {
    var hand = end ? HIGH : LOW;
    standing(d);
    d.line([[60, 138], [84, 138]], 3, d.steel);
    d.line([[70, 137], hand], 2.5, d.steel);
    d.arm(SHOULDER, ELBOW, hand);
  },
    'Pise no meio do elástico com os pés na largura do quadril e segure as pontas com as palmas para a frente e os cotovelos junto ao corpo.',
    'Dobre os cotovelos e leve as mãos em direção aos ombros, sem balançar o tronco.',
    'Desça devagar, controlando o retorno do elástico.');
}
