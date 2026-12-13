// Peito e costas: dois quadros por movimento (Início e Movimento), desenhados só com as
// primitivas de exercise-guides.js. Coordenadas no viewBox 0 -6 150 156, piso em y = 140.
// Vista lateral: deitado com a cabeça à esquerda, em pé ou sentado olhando para a direita.
// Vista frontal: figura espelhada em torno de x = 75.
function registerUpperGuides(teach) {
  'use strict';
  // Os mesmos comprimentos de segmento das figuras já existentes.
  var NECK = 18, TORSO = 39, UPPER = 22, FORE = 22, THIGH = 32, SHIN = 33;

  function round(n) { return Math.round(n * 10) / 10; }
  // Ponto a len unidades de p, no ângulo deg (0 = direita, 90 = para baixo).
  function at(p, len, deg) {
    var a = deg * Math.PI / 180;
    return [round(p[0] + len * Math.cos(a)), round(p[1] + len * Math.sin(a))];
  }
  // Cotovelo ou joelho entre duas pontas fixas. side escolhe para que lado a articulação dobra.
  function joint(a, c, l1, l2, side) {
    var dx = c[0] - a[0], dy = c[1] - a[1], n = Math.hypot(dx, dy) || 1;
    var dist = Math.min(n, l1 + l2), x = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
    var h = Math.sqrt(Math.max(l1 * l1 - x * x, 0)), ux = dx / n, uy = dy / n;
    return [round(a[0] + ux * x - side * uy * h), round(a[1] + uy * x + side * ux * h)];
  }
  // Vista frontal: lado do corpo (sign -1 ou 1) a x unidades do centro, na altura y.
  function side(sign, x, y) { return [75 + sign * x, y]; }
  function front(d, y) {
    d.body([75, y - NECK], [75, y], [75, y + TORSO]);
    d.line([[63, y], [87, y]], 14, d.ink);
  }
  function grip(d, hand) { d.line([[hand[0], hand[1] - 6], [hand[0], hand[1] + 6]], 5, d.ink); }

  // Flexões: corpo rígido que gira no tornozelo (ou no joelho). high e low são a inclinação do
  // corpo em graus nos dois quadros; as mãos ficam paradas sob a posição alta dos ombros.
  function pushup(o) {
    return function (d, end) {
      var len = (o.knees ? 0 : SHIN) + THIGH + TORSO, dir = 180 + (end ? o.low : o.high);
      var top = at(o.pivot, len, 180 + o.high), hand = [round(top[0] + o.reach), o.handY];
      var shoulder = at(o.pivot, len, dir), hip = at(o.pivot, len - TORSO, dir);
      if (o.support) o.support(d);
      if (o.knees) d.leg(hip, o.pivot, o.ankle, o.toe);
      else d.leg(hip, at(o.pivot, SHIN, dir), o.pivot, o.toe);
      d.body(at(shoulder, NECK, dir), shoulder, hip);
      d.arm(shoulder, joint(shoulder, hand, UPPER, FORE, -1), hand);
    };
  }
  // Banco baixo com dois pés, de x0 a x1.
  function box(d, x0, x1, y) {
    d.line([[x0 + 4, y], [x0 + 4, 136]], 4, d.steel);
    d.bench([x0, y], [x1 - 4, y]);
  }

  // Barra fixa em vista frontal. width(row) = distância de cada mão ao centro; pad = máquina assistida.
  // Pendurado, os joelhos dobram e os pés vão para trás: as pernas aparecem curtas de frente.
  function hang(width, pad) {
    return function (d, end, row) {
      var bar = 16, w = width(row), y = end ? bar + 7 : bar + Math.round(Math.sqrt(43 * 43 - (w - 13) * (w - 13)));
      d.line([[20, bar], [130, bar]], 5, d.steel);
      d.line([[20, bar], [20, 136]], 4, d.steel);
      d.line([[130, bar], [130, 136]], 4, d.steel);
      if (pad) d.line([[75, y + 75], [75, 136]], 4, d.steel);
      front(d, y);
      [-1, 1].forEach(function (s) {
        if (pad) d.leg(side(s, 6, y + 39), side(s, 7, y + 69), side(s, 7, y + 74), side(s, 7, y + 76));
        else d.leg(side(s, 6, y + 39), side(s, 10, y + 62), side(s, -2, y + 71), side(s, -5, y + 74)); // tornozelos cruzados
      });
      if (pad) d.line([[56, y + 75], [94, y + 75]], 7, d.steel);
      [-1, 1].forEach(function (s) {
        var hand = side(s, w, bar);
        d.arm(side(s, 13, y), end ? side(s, w + 2, bar + 21) : side(s, (w + 13) / 2 + 1, (y + bar) / 2), hand);
      });
    };
  }

  teach('flexao-de-bracos', pushup({ pivot: [130, 128], toe: [134, 137], high: 19, low: 8, reach: 5, handY: 136 }),
    'Apoie as mãos no chão um pouco além da largura dos ombros e estenda as pernas. Deixe o corpo em linha reta.',
    'Dobre os cotovelos e desça o peito em direção ao chão, sem deixar o quadril cair.',
    'Empurre o chão até estender os braços, mantendo o abdômen firme.');
  teach('flexao-inclinada', pushup({
    pivot: [132, 128], toe: [136, 137], high: 38, low: 24, reach: 3, handY: 106,
    support: function (d) { box(d, 34, 72, 110); },
  }),
    'Apoie as mãos na borda de um banco firme, na largura dos ombros, e leve os pés para trás. Deixe o corpo em linha reta.',
    'Dobre os cotovelos e leve o peito em direção à borda do banco.',
    'Empurre o banco até estender os braços, sem dobrar o quadril.');
  teach('flexao-declinada', pushup({
    pivot: [134, 86], toe: [139, 93], high: -4.7, low: -15, reach: 5, handY: 136,
    support: function (d) { box(d, 118, 146, 96); },
  }),
    'Apoie a ponta dos pés em um banco firme e as mãos no chão, um pouco além dos ombros. Alinhe cabeça, quadril e pés.',
    'Dobre os cotovelos e desça o peito em direção ao chão, sem arquear a lombar.',
    'Empurre o chão até estender os braços, mantendo o corpo alinhado.');
  teach('flexao-ajoelhada', pushup({
    knees: true, pivot: [96, 132], ankle: [128, 134], toe: [139, 133], high: 32, low: 15, reach: 4, handY: 136,
  }),
    'Apoie os joelhos e as mãos no chão, com as mãos um pouco além da largura dos ombros. Alinhe ombros, quadril e joelhos.',
    'Dobre os cotovelos e desça o peito em direção ao chão, sem dobrar o quadril.',
    'Empurre o chão até estender os braços, mantendo o abdômen firme.');

  teach('supino-declinado-barra supino-declinado-halter', function (d, end) {
    var hip = [88, 92], shoulder = at(hip, TORSO, 164), knee = at(hip, THIGH, -16);
    var pad = at([0, 0], 11, 74), seat = [round(hip[0] + pad[0]), round(hip[1] + pad[1])];
    var head = at(shoulder, 22, 164), hand = end ? [62.5, 89] : [round(shoulder[0] + 10), round(shoulder[1] - 42)];
    d.bench([round(head[0] + pad[0]), round(head[1] + pad[1])], seat);
    d.line([seat, [round(knee[0] + pad[0]), round(knee[1] + pad[1])]], 7, d.steel);
    d.dot([127, 108], 5, d.steel);
    d.body(at(shoulder, NECK, 164), shoulder, hip);
    d.leg(hip, knee, [120, 116], [131, 119]);
    d.arm(shoulder, end ? [60, 109] : [56, 82], hand);
    d.weight(hand);
  },
    'Prenda as pernas no apoio do banco declinado e deite com as costas apoiadas. Segure a carga acima da parte baixa do peito.',
    'Desça a carga em direção à parte baixa do peito, com os antebraços verticais.',
    'Empurre para cima sem tirar os ombros do banco.');

  teach('supino-maquina', function (d, end) {
    var hand = end ? [89, 70] : [60, 72];
    d.bench([28, 111], [74, 111]);
    d.line([[34, 58], [34, 108]], 6, d.steel);
    d.line([[hand[0], hand[1] - 6], [70, 4]], 4, d.steel);
    d.dot([70, 4], 4, d.steel);
    d.leg([46, 100], [78, 100], [78, 134], [92, 136]);
    d.body([46, 43], [46, 61], [46, 100]);
    grip(d, hand);
    d.arm([46, 61], end ? [67.5, 66] : [38, 74], hand);
  },
    'Ajuste o banco para as pegadas ficarem na altura do meio do peito. Apoie as costas no encosto e os pés no chão.',
    'Empurre as pegadas à frente até quase estender os cotovelos, sem tirar as costas do encosto.',
    'Volte devagar até as mãos ficarem perto do peito.');

  teach('crucifixo-maquina', function (d, end) {
    var y = 61;
    d.line([[75, 30], [75, 96]], 30, d.steel);
    d.bench([49, 111], [101, 111]);
    front(d, y);
    [-1, 1].forEach(function (s) {
      d.leg(side(s, 6, y + 39), side(s, 14, y + 42), side(s, 15, 135), side(s, 25, 136));
      var hand = end ? side(s, 5, y + 4) : side(s, 54, y - 3);
      grip(d, hand);
      d.arm(side(s, 13, y), end ? side(s, 25, y + 6) : side(s, 34, y + 2), hand);
    });
  },
    'Ajuste o banco para as mãos ficarem na altura dos ombros. Apoie as costas e segure as pegadas com os cotovelos levemente flexionados.',
    'Aproxime as mãos à frente do peito, mantendo a mesma flexão nos cotovelos.',
    'Abra os braços devagar até a linha dos ombros, sem levar as mãos para trás do corpo.');

  teach('crossover', function (d, end) {
    var y = 32;
    d.line([[8, -2], [8, 136]], 4, d.steel);
    d.line([[142, -2], [142, 136]], 4, d.steel);
    front(d, y);
    [-1, 1].forEach(function (s) {
      d.leg(side(s, 6, y + 39), side(s, 14, y + 71), side(s, 15, 135), side(s, 25, 136));
      var hand = end ? side(s, 6, y + 34) : side(s, 49, y - 20), pulley = side(s, 63, 2);
      d.line([hand, pulley], 2, d.steel);
      d.dot(pulley, 4, d.steel);
      d.arm(side(s, 13, y), end ? side(s, 22, y + 19) : side(s, 31, y - 9), hand);
    });
  },
    'Fique entre as polias altas, com um pé à frente e o tronco levemente inclinado. Segure as pegadas com os cotovelos levemente flexionados.',
    'Traga as mãos para baixo e para a frente, em arco, até se encontrarem diante do corpo.',
    'Abra os braços devagar até a altura dos ombros, sem mudar a flexão dos cotovelos.');

  teach('mergulho-paralelas', function (d, end) {
    var hand = [70, 72], shoulder = end ? [84, 50] : [72, 30], lean = end ? 25 : 12;
    // Joelhos dobrados e pés para trás, longe do chão.
    var hip = at(shoulder, TORSO, 90 + lean), knee = at(hip, THIGH, end ? 100 : 95), ankle = at(knee, SHIN, 195);
    d.line([[40, 76], [104, 76]], 5, d.steel);
    d.line([[100, 76], [100, 136]], 4, d.steel);
    d.leg(hip, knee, ankle, at(ankle, 11, 110));
    d.body(at(shoulder, NECK, 270 + lean), shoulder, hip);
    d.arm(shoulder, joint(shoulder, hand, UPPER, FORE, 1), hand);
  },
    'Apoie as mãos nas barras e sustente o corpo com os braços estendidos. Incline levemente o tronco à frente.',
    'Dobre os cotovelos e desça até os braços ficarem quase paralelos ao chão, sem encolher os ombros.',
    'Empurre as barras até estender os braços.');

  teach('pullover-halter pullover-barra', function (d, end) {
    var shoulder = [58, 99], hand = end ? at(shoulder, 42, 197) : [62, 56];
    d.bench([36, 110], [97, 110]);
    d.body([40, 99], shoulder, [97, 99]);
    d.leg([97, 99], [128, 101], [127, 134], [141, 136]);
    d.arm(shoulder, end ? joint(shoulder, hand, UPPER, FORE, 1) : [59, 77], hand);
    d.weight(hand);
  },
    'Deite no banco com os pés no chão. Segure a carga acima do peito com os cotovelos levemente flexionados.',
    'Leve a carga em arco para trás da cabeça, até sentir alongar, sem arquear a lombar.',
    'Traga a carga de volta acima do peito, mantendo a flexão dos cotovelos.');

  teach('barra-fixa barra-fixa-supinada barra-fixa-neutra', hang(function (row) {
    return row && row.slug === 'barra-fixa' ? 28 : 16;
  }),
    'Pendure-se na barra com os braços estendidos. Contraia o abdômen e leve os ombros para baixo.',
    'Puxe o corpo levando os cotovelos para baixo, até o queixo passar a barra.',
    'Desça devagar até estender os braços, sem balançar.');
  teach('barra-fixa-assistida', hang(function () { return 24; }, true),
    'Escolha a carga de ajuda, apoie os joelhos na plataforma e segure as pegadas com os braços estendidos.',
    'Puxe o corpo levando os cotovelos para baixo, até o queixo passar as pegadas.',
    'Desça devagar até estender os braços, sem deixar a plataforma bater.');

  teach('puxada-neutra', function (d, end) {
    var y = 61, hy = end ? y : y - 42;
    d.bench([49, 111], [101, 111]);
    front(d, y);
    [-1, 1].forEach(function (s) {
      d.leg(side(s, 6, y + 39), side(s, 14, y + 42), side(s, 15, 135), side(s, 25, 136));
    });
    d.line([[51, 94], [99, 94]], 6, d.steel);
    d.line([[75, 3], [75, Math.min(hy, 30)]], 2, d.steel);
    d.line([[66, hy], [84, hy]], 5, d.steel);
    [-1, 1].forEach(function (s) {
      d.arm(side(s, 13, y), end ? side(s, 17, y + 20) : side(s, 11, y - 21), side(s, 8, hy));
    });
  },
    'Sente-se com as coxas sob o apoio. Segure o puxador com as palmas voltadas uma para a outra e os braços estendidos.',
    'Traga os cotovelos para baixo e o puxador em direção ao alto do peito.',
    'Deixe os braços subirem devagar sem balançar o tronco.');

  teach('remada-unilateral-halter', function (d, end) {
    var hip = [52, 72], shoulder = [91, 64], hand = end ? [73, 77] : [89, 108];
    d.bench([14, 110], [108, 110]);
    d.line([[22, 110], [22, 136]], 4, d.steel);
    d.line([shoulder, [97, 85], [103, 106]], 7, d.ink);
    d.dot([103, 106], 4, d.ink);
    d.leg(hip, [54, 104], [22, 105], [11, 104]);
    d.body(at(shoulder, NECK, -11.6), shoulder, hip);
    d.leg(hip, [42, 102], [38, 135], [52, 136]);
    d.arm(shoulder, end ? [71, 55] : [90, 86], hand);
    d.weight(hand);
  },
    'Apoie um joelho e a mão do mesmo lado no banco, com a mão sob o ombro. Deixe as costas retas e o outro pé no chão.',
    'Puxe o halter em direção ao quadril, com o cotovelo junto ao corpo e sem girar o tronco.',
    'Estenda o braço devagar, mantendo as costas retas.');

  teach('remada-apoiada-halter', function (d, end) {
    var hip = [54, 88], shoulder = at(hip, TORSO, -35), ankle = [10, 132];
    var hand = end ? [68, 81] : [86, 108], low = [57, 99.3];
    d.bench(low, [97.1, 71.2]);
    d.line([low, [low[0], 136]], 4, d.steel);
    d.leg(hip, joint(hip, ankle, THIGH, SHIN, -1), ankle, [17, 137]);
    d.body(at(shoulder, NECK, -35), shoulder, hip);
    d.arm(shoulder, end ? [66, 59] : [86, 87], hand);
    d.weight(hand);
  },
    'Deite de bruços no banco inclinado, com os pés no chão e um halter em cada mão. Deixe os braços estendidos para baixo.',
    'Leve os cotovelos para trás, aproximando os halteres do tronco, sem tirar o peito do banco.',
    'Estenda os braços devagar até o início.');

  teach('remada-cavalinho', function (d, end) {
    var hip = [48, 78], shoulder = [81, 57], hand = end ? [75, 79] : [83, 101], pivot = [8, 134], ankle = [64, 135];
    var len = Math.hypot(hand[0] - pivot[0], hand[1] - pivot[1]);
    var plate = [round(hand[0] + (hand[0] - pivot[0]) * 9 / len), round(hand[1] + (hand[1] - pivot[1]) * 9 / len)];
    d.line([pivot, plate], 5, d.steel);
    d.dot(pivot, 4, d.steel);
    d.leg(hip, joint(hip, ankle, THIGH, SHIN, -1), ankle, [80, 136]);
    d.body(at(shoulder, NECK, -32.5), shoulder, hip);
    d.dot(plate, 9, d.ink);
    d.dot(plate, 3, d.paper);
    d.arm(shoulder, end ? [60, 63] : [82, 79], hand);
  },
    'Fique sobre a plataforma, com os joelhos um pouco dobrados. Incline o tronco com a coluna neutra e segure as pegadas com os braços estendidos.',
    'Leve os cotovelos para trás e aproxime as pegadas da parte baixa do peito.',
    'Estenda os braços sem mudar a inclinação do tronco.');

  teach('remada-maquina', function (d, end) {
    var hand = end ? [56, 68] : [89, 64];
    d.bench([28, 111], [74, 111]);
    d.line([[hand[0], hand[1] - 6], [104, 4]], 4, d.steel);
    d.dot([104, 4], 4, d.steel);
    d.line([[60, 66], [60, 92]], 7, d.steel);
    d.leg([46, 100], [78, 100], [78, 134], [92, 136]);
    d.body([46, 43], [46, 61], [46, 100]);
    grip(d, hand);
    d.arm([46, 61], end ? [34, 70] : [67, 63], hand);
  },
    'Ajuste o banco para as pegadas ficarem na altura do peito. Apoie o peito no suporte e segure com os braços estendidos.',
    'Leve os cotovelos para trás, aproximando as escápulas, sem tirar o peito do apoio.',
    'Estenda os braços devagar até o início.');

  teach('remada-invertida', function (d, end) {
    var ankle = [128, 131], bar = [44, 62], dir = 180 + (end ? 30.6 : 16);
    var shoulder = at(ankle, SHIN + THIGH + TORSO, dir), hip = at(ankle, SHIN + THIGH, dir);
    d.line([bar, [bar[0], 136]], 4, d.steel);
    d.leg(hip, at(ankle, SHIN, dir), ankle, [131, 120]);
    d.body(at(shoulder, NECK, dir), shoulder, hip);
    d.dot(bar, 6, d.steel);
    d.arm(shoulder, joint(shoulder, bar, UPPER, FORE, 1), bar);
  },
    'Deite sob uma barra na altura da cintura e segure-a com os braços estendidos. Apoie os calcanhares e alinhe o corpo.',
    'Puxe o peito em direção à barra, levando os cotovelos para trás.',
    'Desça devagar até estender os braços, sem deixar o quadril cair.');

  teach('pulldown-braco-estendido', function (d, end) {
    var hip = [54, 72], shoulder = at(hip, TORSO, -65), ankle = [56, 135], pulley = [138, 4];
    var hand = end ? [66, 80] : at(shoulder, 43, -22);
    d.line([[142, -2], [142, 136]], 4, d.steel);
    d.dot(pulley, 4, d.steel);
    d.line([hand, pulley], 2, d.steel);
    d.leg(hip, joint(hip, ankle, THIGH, SHIN, -1), ankle, [70, 136]);
    d.body(at(shoulder, NECK, -65), shoulder, hip);
    d.arm(shoulder, joint(shoulder, hand, UPPER, FORE, end ? -1 : 1), hand);
  },
    'De frente para a polia alta, incline um pouco o tronco à frente. Segure a barra com os braços estendidos na altura dos ombros.',
    'Leve a barra até as coxas em arco, mantendo os cotovelos quase retos.',
    'Deixe os braços subirem devagar até a altura dos ombros.');
}
