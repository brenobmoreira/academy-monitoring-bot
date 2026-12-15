// Tríceps e abdômen: dois quadros por movimento, desenhados só com as primitivas de
// exercise-guides.js. Coordenadas no viewBox 0 -6 150 156, piso em y = 140.
// Vista lateral: em pé, sentado ou ajoelhado olhando para a direita; deitado, em prancha ou
// de quatro com a cabeça à esquerda. Vista frontal: figura espelhada em torno de x = 75.
// Isométricos (pranchas e canoa): o primeiro quadro é a montagem e o segundo, a sustentação.
// Pendurado na barra, a figura usa escala 0,82 para caber entre a barra e o piso.
function registerTricepsCoreGuides(teach) {
  'use strict';
  // Os mesmos comprimentos de segmento das figuras já existentes.
  var NECK = 18, TORSO = 39, UPPER = 22, FORE = 22, THIGH = 32, SHIN = 33, RAD = Math.PI / 180;

  function round(n) { return Math.round(n * 10) / 10; }
  // Ponto a len unidades de p, no ângulo deg (0 = direita, 90 = para baixo).
  function at(p, len, deg) {
    return [round(p[0] + len * Math.cos(deg * RAD)), round(p[1] + len * Math.sin(deg * RAD))];
  }
  function heading(a, b) { return Math.atan2(b[1] - a[1], b[0] - a[0]) / RAD; }
  function gap(a, b) { return Math.hypot(b[0] - a[0], b[1] - a[1]); }
  // Articulação do meio de um membro de a até c, do lado mais perto do ponto hint.
  function bend(a, c, l1, l2, hint) {
    var n = gap(a, c) || 1, ux = (c[0] - a[0]) / n, uy = (c[1] - a[1]) / n;
    if (n >= l1 + l2) return at(a, l1, heading(a, c));
    var x = (l1 * l1 - l2 * l2 + n * n) / (2 * n), h = Math.sqrt(Math.max(l1 * l1 - x * x, 0));
    var p = [a[0] + ux * x - uy * h, a[1] + uy * x + ux * h];
    var q = [a[0] + ux * x + uy * h, a[1] + uy * x - ux * h];
    var j = gap(p, hint) <= gap(q, hint) ? p : q;
    return [round(j[0]), round(j[1])];
  }
  function arm(d, shoulder, hand, hint) { d.arm(shoulder, bend(shoulder, hand, UPPER, FORE, hint), hand); }
  function reach(d, shoulder, deg) { d.arm(shoulder, at(shoulder, UPPER, deg), at(shoulder, UPPER + FORE, deg)); }
  function leg(d, hip, ankle, toe, hint, moving) {
    d.leg(hip, bend(hip, ankle, THIGH, SHIN, hint), ankle, toe, moving);
  }
  function straightLeg(d, hip, deg, toeDeg, moving) {
    var ankle = at(hip, THIGH + SHIN, deg);
    d.leg(hip, at(hip, THIGH, deg), ankle, at(ankle, 9, toeDeg), moving);
  }
  // Braço que não faz o exercício: traço escuro com contorno.
  function rest(d, points) {
    d.line(points, 10, d.paper);
    d.line(points, 7, d.ink);
    d.dot(points[points.length - 1], 4, d.ink);
  }
  function grip(d, hand) { d.line([[hand[0], hand[1] - 6], [hand[0], hand[1] + 6]], 5, d.ink); }
  function side(s, x, y) { return [75 + s * x, y]; }
  function standFront(d, y) {
    [-1, 1].forEach(function (s) { d.leg(side(s, 6, y + 39), side(s, 14, y + 71), side(s, 15, 135), side(s, 25, 136)); });
  }
  // Acessório da polia na mão. deg aponta da mão para a polia; devolve onde o cabo se prende.
  function attach(d, kind, hand, deg) {
    if (kind === 'corda') {
      // As pontas da corda pendem entre a continuação do cabo e a vertical.
      var back = (deg + 180) * RAD, hang = Math.atan2(Math.sin(back) + 1, Math.cos(back)) / RAD;
      var top = at(hand, 6, deg), tail = at(hand, 9, hang);
      d.line([top, hand, tail], 3, d.ink);
      d.dot(tail, 2.5, d.ink);
      return top;
    }
    if (kind === 'v') {
      var hook = at(hand, 9, deg);
      d.line([hand, hook, at(hook, 9, deg + 140)], 4, d.steel);
      return hook;
    }
    if (kind === 'pegada') {
      grip(d, hand);
      return hand;
    }
    d.line([at(hand, 7, deg + 90), at(hand, 7, deg - 90)], 4, d.steel);
    return hand;
  }
  function cable(d, pulley, hook) {
    d.line([pulley, hook], 2, d.steel);
    d.dot(pulley, 4, d.steel);
  }

  // ---------- Tríceps ----------

  // Polia alta à frente, cotovelos colados ao tronco. Só o antebraço gira.
  function pushdown(kind, start, low) {
    return function (d, end) {
      var hip = [58, 71], shoulder = at(hip, TORSO, -82), elbow = at(shoulder, UPPER, 93);
      var hand = at(elbow, FORE, end ? low : start), pulley = [120, 4];
      d.line([[128, -2], [128, 136]], 4, d.steel);
      leg(d, hip, [60, 135], [76, 136], [80, 103]);
      d.body(at(shoulder, NECK, -82), shoulder, hip);
      var deg = heading(hand, pulley);
      // Mede o ponto de fixação antes de desenhar o cabo, para o cabo ficar atrás do acessório.
      var hook = kind === 'corda' ? at(hand, 6, deg) : kind === 'v' ? at(hand, 9, deg) : hand;
      cable(d, pulley, hook);
      attach(d, kind, hand, deg);
      d.arm(shoulder, elbow, hand);
    };
  }
  teach('triceps-pulley-corda', pushdown('corda', -10, 97),
    'De frente para a polia alta, segure a corda com as palmas voltadas uma para a outra. Cole os cotovelos ao lado do tronco.',
    'Estenda os cotovelos levando a corda para baixo e, no fim, afaste as pontas ao lado das coxas.',
    'Deixe a corda subir devagar até os antebraços passarem da horizontal, sem tirar os cotovelos do lugar.');
  teach('triceps-pulley-barra', pushdown('barra', -16, 84),
    'De frente para a polia alta, segure a barra reta com as palmas para baixo, na largura dos ombros. Cole os cotovelos ao lado do tronco.',
    'Empurre a barra para baixo até estender os cotovelos, com os punhos alinhados aos antebraços.',
    'Deixe a barra subir devagar até a altura do peito, sem afastar os cotovelos do corpo.');
  teach('triceps-pulley-barra-v', pushdown('v', -14, 84),
    'De frente para a polia alta, segure as pontas da barra V com as palmas para baixo e um pouco voltadas uma para a outra. Cole os cotovelos ao lado do tronco.',
    'Empurre a barra para baixo até estender os cotovelos, sem inclinar o tronco à frente.',
    'Suba devagar até a altura do peito, mantendo os cotovelos colados ao corpo.');
  teach('triceps-pulley-inverso', pushdown('barra', -4, 86),
    'De frente para a polia alta, segure a barra com as palmas para cima, na largura dos ombros. Cole os cotovelos ao lado do tronco.',
    'Estenda os cotovelos levando a barra para baixo, sem dobrar os punhos.',
    'Suba devagar até os antebraços passarem da horizontal, sem afastar os cotovelos.');
  teach('triceps-pulley-unilateral', pushdown('pegada', -12, 86),
    'De frente para a polia alta, segure a pegada com uma mão e cole esse cotovelo ao lado do tronco. Apoie a outra mão na cintura.',
    'Estenda o cotovelo levando a pegada para baixo, sem girar o tronco.',
    'Suba devagar até o antebraço passar da horizontal. Termine as repetições e troque de lado.');

  // Tríceps testa: deitado no banco reto, cabeça à esquerda. place = ângulo do antebraço no fim.
  function skull(place) {
    return function (d, end, row) {
      var shoulder = [58, 99], elbow = at(shoulder, UPPER, -98), hand = at(elbow, FORE, end ? place : -98);
      var pulley = [14, 104], cabled = row.equipment === 'polia';
      if (cabled) {
        d.line([[10, 60], [10, 136]], 4, d.steel);
        cable(d, pulley, hand);
      }
      d.bench([36, 110], [97, 110]);
      d.leg([97, 99], [128, 101], [127, 134], [141, 136]);
      d.body([40, 99], shoulder, [97, 99]);
      if (cabled) attach(d, 'barra', hand, heading(hand, pulley));
      d.arm(shoulder, elbow, hand);
      if (!cabled) d.weight(hand);
    };
  }
  teach('triceps-testa-barra-w', skull(172),
    'Deite no banco com os pés no chão. Segure a barra W nas curvas mais próximas do centro e estenda os braços acima dos ombros.',
    'Dobre só os cotovelos e desça a barra até perto da testa, sem mover os braços.',
    'Estenda os cotovelos até a barra voltar acima dos ombros, sem deixar os cotovelos abrirem.');
  teach('triceps-testa-barra-reta', skull(172),
    'Deite no banco com os pés no chão. Segure a barra reta com as palmas voltadas para os pés, mãos um pouco mais fechadas que os ombros, e estenda os braços.',
    'Dobre só os cotovelos e desça a barra até perto da testa, com os punhos firmes.',
    'Estenda os cotovelos até a posição inicial, sem mover os braços nem abrir os cotovelos.');
  teach('triceps-testa-halter', skull(150),
    'Deite no banco com os pés no chão. Segure um halter em cada mão, com as palmas voltadas uma para a outra, e estenda os braços acima dos ombros.',
    'Dobre os cotovelos e desça os halteres ao lado da cabeça, com os cotovelos apontando para cima.',
    'Estenda os cotovelos até os halteres voltarem acima dos ombros.');
  teach('triceps-testa-polia', skull(165),
    'Deite no banco com a cabeça voltada para a polia baixa e os pés no chão. Segure a barra com as palmas voltadas para os pés e estenda os braços.',
    'Dobre só os cotovelos e leve a barra em direção à testa, com o cabo sempre tenso.',
    'Estenda os cotovelos até a posição inicial, sem tirar os ombros do banco.');

  // Tríceps francês sentado. back = encosto baixo; free = a outra mão apoiada na coxa.
  // O braço passa ao lado da cabeça: desenhado antes do corpo, a cabeça cobre o antebraço
  // quando a carga desce atrás dela.
  function overhead(back, free) {
    return function (d, end, row) {
      var shoulder = [46, 61], elbow = at(shoulder, UPPER, -68), hand = at(elbow, FORE, end ? 150 : -84);
      d.bench([28, 111], [74, 111]);
      if (back) d.line([[34, 72], [34, 108]], 6, d.steel);
      d.leg([46, 100], [78, 100], [78, 134], [92, 136]);
      if (free) rest(d, [shoulder, [49, 83], [66, 96]]);
      var both = row.slug === 'triceps-frances-halter';
      if (both) d.arm(at(shoulder, 5, 180), at(elbow, 6, 180), at(hand, 5, 180));
      d.arm(shoulder, elbow, hand);
      d.body([46, 43], shoulder, [46, 100]);
      d.weight(both ? [hand[0] - 2.5, hand[1] + 3] : hand);
    };
  }
  teach('triceps-frances-halter', overhead(true, false),
    'Sente-se com as costas apoiadas e os pés no chão. Envolva o disco de cima do halter com as duas mãos e estenda os braços acima da cabeça.',
    'Dobre os cotovelos e desça o halter atrás da cabeça, com os cotovelos apontados para cima e perto da cabeça.',
    'Estenda os cotovelos e suba o halter sem arquear a lombar.');
  teach('triceps-frances-unilateral', overhead(false, true),
    'Sente-se com o tronco ereto e os pés no chão. Segure o halter com uma mão, estenda o braço acima da cabeça e apoie a outra mão na coxa.',
    'Dobre o cotovelo e desça o halter atrás da cabeça, sem deixar o cotovelo abrir para o lado.',
    'Estenda o cotovelo até o braço ficar reto acima da cabeça. Termine as repetições e troque de lado.');
  teach('triceps-frances-barra-w', overhead(true, false),
    'Sente-se com as costas apoiadas e os pés no chão. Segure a barra W nas curvas mais próximas do centro e estenda os braços acima da cabeça.',
    'Dobre os cotovelos e desça a barra atrás da cabeça, mantendo os cotovelos apontados para cima.',
    'Estenda os cotovelos e suba a barra sem arquear a lombar.');

  teach('triceps-frances-polia', function (d, end) {
    var hip = [60, 76], shoulder = at(hip, TORSO, -62), elbow = at(shoulder, UPPER, -72);
    var hand = at(elbow, FORE, end ? -68 : 158), pulley = [14, 62], deg = heading(hand, pulley);
    d.line([[10, 30], [10, 136]], 4, d.steel);
    cable(d, pulley, at(hand, 6, deg));
    leg(d, hip, [32, 131], [42, 137], [50, 104]);
    leg(d, hip, [86, 135], [100, 136], [84, 100]);
    d.arm(shoulder, elbow, hand);
    d.body(at(shoulder, NECK, -55), shoulder, hip);
    attach(d, 'corda', hand, deg);
  },
    'De costas para a polia, com um pé à frente, segure a corda atrás da cabeça. Incline o tronco à frente, com os cotovelos ao lado da cabeça.',
    'Estenda os cotovelos levando as mãos à frente e para cima, sem mover os braços.',
    'Dobre os cotovelos devagar até as mãos voltarem atrás da cabeça.');

  teach('triceps-coice-halter', function (d, end) {
    var hip = [52, 72], shoulder = [91, 64], elbow = at(shoulder, UPPER, 160);
    var hand = end ? at(elbow, FORE, 166) : [elbow[0], round(elbow[1] + FORE)];
    d.bench([14, 110], [108, 110]);
    d.line([[22, 110], [22, 136]], 4, d.steel);
    rest(d, [shoulder, [97, 85], [103, 106]]);
    d.leg(hip, [54, 104], [22, 105], [11, 104]);
    d.body(at(shoulder, NECK, -11.6), shoulder, hip);
    d.leg(hip, [42, 102], [38, 135], [52, 136]);
    d.arm(shoulder, elbow, hand);
    d.weight(hand);
  },
    'Apoie um joelho e a mão do mesmo lado no banco, com as costas retas. Segure o halter com a palma voltada para o corpo e o braço junto ao tronco.',
    'Estenda o cotovelo levando o halter para trás, sem mover o braço.',
    'Dobre o cotovelo devagar até o antebraço ficar vertical. Termine as repetições e troque de lado.');

  teach('triceps-coice-polia', function (d, end) {
    var hip = [48, 78], shoulder = [81, 57], elbow = at(shoulder, UPPER, 140), pulley = [128, 128];
    var hand = end ? at(elbow, FORE, 146) : [elbow[0], round(elbow[1] + FORE)];
    d.line([[134, 40], [134, 136]], 4, d.steel);
    cable(d, pulley, hand);
    rest(d, [shoulder, [83, 79], [76, 99]]);
    d.leg(hip, [72, 102], [66, 135], [82, 136]);
    d.body(at(shoulder, NECK, -32.5), shoulder, hip);
    grip(d, hand);
    d.arm(shoulder, elbow, hand);
  },
    'De frente para a polia baixa, segure a pegada com uma mão e incline o tronco à frente, com as costas retas e a outra mão na coxa. Leve o braço junto ao tronco.',
    'Estenda o cotovelo levando a mão para trás, até o braço ficar reto ao lado do corpo.',
    'Dobre o cotovelo devagar, sem deixar o braço descer. Termine as repetições e troque de lado.');

  teach('triceps-maquina', function (d, end) {
    var shoulder = [46, 61], elbow = at(shoulder, UPPER, 45), hand = at(elbow, FORE, end ? 42 : -100);
    d.bench([28, 111], [74, 111]);
    d.line([[34, 58], [34, 108]], 6, d.steel);
    d.line([[58, 86], [58, 136]], 4, d.steel);
    d.leg([46, 100], [78, 100], [78, 134], [92, 136]);
    d.body([46, 43], shoulder, [46, 100]);
    d.line([at(at(shoulder, 6, 45), 7, 135), at(at(shoulder, 24, 45), 7, 135)], 7, d.steel);
    grip(d, hand);
    d.arm(shoulder, elbow, hand);
  },
    'Ajuste o banco para apoiar os braços inteiros na almofada, com os cotovelos alinhados ao eixo da máquina. Segure as pegadas com as mãos perto dos ombros.',
    'Estenda os cotovelos empurrando as pegadas para baixo e à frente, sem tirar os braços da almofada.',
    'Volte devagar até as mãos chegarem perto dos ombros, sem deixar as placas baterem.');

  teach('mergulho-maquina', function (d, end) {
    var shoulder = [46, 61], hand = end ? [56, 103] : [60, 88], pivot = [97, 105.6];
    d.bench([28, 111], [74, 111]);
    d.line([[34, 52], [34, 108]], 6, d.steel);
    d.line([pivot, [97, 136]], 4, d.steel);
    d.line([hand, pivot], 4, d.steel);
    d.dot(pivot, 4, d.steel);
    d.leg([46, 100], [78, 100], [78, 134], [92, 136]);
    d.body([46, 43], shoulder, [46, 100]);
    grip(d, hand);
    arm(d, shoulder, hand, [20, 80]);
  },
    'Ajuste o banco e sente-se com as costas apoiadas. Segure as pegadas ao lado do tronco, com os cotovelos dobrados e apontados para trás.',
    'Empurre as pegadas para baixo até estender os cotovelos, sem tirar as costas do encosto.',
    'Deixe as pegadas subirem devagar até os cotovelos formarem um ângulo reto, sem encolher os ombros.');

  teach('mergulho-no-banco', function (d, end) {
    var hand = [41, 96], shoulder = end ? [47, 66] : [45, 53], hip = at(shoulder, TORSO, 88);
    d.line([[12, 100], [12, 136]], 4, d.steel);
    d.bench([8, 100], [40, 100]);
    leg(d, hip, [88, 135], [102, 136], [80, 90]);
    d.body(at(shoulder, NECK, -92), shoulder, hip);
    arm(d, shoulder, hand, [10, 70]);
  },
    'Sente-se na borda do banco e apoie as mãos ao lado do quadril, com os dedos para a frente. Leve o quadril à frente do banco, com os pés no chão e os joelhos dobrados.',
    'Dobre os cotovelos para trás e desça o quadril perto do banco, até os braços ficarem quase paralelos ao chão.',
    'Empurre o banco até estender os braços, sem encolher os ombros. Para dificultar, estenda as pernas.');

  teach('paralelas-triceps', function (d, end) {
    var hand = [70, 72], shoulder = end ? [73, 42] : [70, 29], lean = end ? 5 : 2;
    // Joelhos dobrados e pés para trás, longe do chão.
    var hip = at(shoulder, TORSO, 90 + lean), knee = at(hip, THIGH, end ? 100 : 96), ankle = at(knee, SHIN, 195);
    d.line([[40, 76], [104, 76]], 5, d.steel);
    d.line([[100, 76], [100, 136]], 4, d.steel);
    d.leg(hip, knee, ankle, at(ankle, 11, 110));
    d.body(at(shoulder, NECK, 270 + lean), shoulder, hip);
    arm(d, shoulder, hand, [40, 40]);
  },
    'Apoie as mãos nas barras e sustente o corpo com os braços estendidos. Mantenha o tronco reto, na vertical.',
    'Dobre os cotovelos para trás e desça até os braços ficarem quase paralelos ao chão.',
    'Empurre as barras até estender os braços, sem balançar as pernas.');

  // Supino fechado: os cotovelos descem junto ao tronco. No Smith a barra corre na vertical.
  function closeGrip(smith) {
    return function (d, end) {
      var shoulder = [42, 99];
      var hand = smith ? [58, end ? 87 : 58.5] : end ? [61, 88] : [48, 56];
      if (smith) d.line([[58, -2], [58, 138]], 3, d.steel);
      d.bench([20, 110], [81, 110]);
      d.leg([81, 99], [112, 101], [110, 134], [124, 136]);
      d.body([24, 99], shoulder, [81, 99]);
      arm(d, shoulder, hand, [70, 125]);
      d.weight(hand);
    };
  }
  teach('supino-pegada-fechada', closeGrip(false),
    'Deite no banco com os pés no chão. Segure a barra com as palmas voltadas para os pés, mãos na largura dos ombros ou um pouco mais fechadas.',
    'Desça a barra até a parte baixa do peito, com os cotovelos junto ao corpo.',
    'Empurre a barra até estender os braços, sem tirar os ombros do banco.');
  teach('supino-fechado-smith', closeGrip(true),
    'Deite com a barra do Smith acima da parte baixa do peito. Segure com as palmas voltadas para os pés, na largura dos ombros, e gire a barra para soltar as travas.',
    'Desça a barra até a parte baixa do peito, com os cotovelos junto ao corpo.',
    'Empurre até estender os braços. Ao terminar, gire a barra para travá-la.');

  teach('flexao-diamante', function (d, end) {
    var pivot = [133, 128], len = SHIN + THIGH + TORSO, dir = 180 + (end ? 7 : 19);
    var top = at(pivot, len, 199), hand = [round(top[0] + 12), 136];
    var shoulder = at(pivot, len, dir), hip = at(pivot, len - TORSO, dir);
    d.leg(hip, at(pivot, SHIN, dir), pivot, [137, 137]);
    d.body(at(shoulder, NECK, dir), shoulder, hip);
    arm(d, shoulder, hand, [shoulder[0] + 20, shoulder[1] - 20]);
  },
    'Apoie as mãos no chão sob o peito, com polegares e indicadores se tocando em forma de losango. Estenda as pernas e alinhe o corpo.',
    'Dobre os cotovelos junto ao corpo e desça o peito em direção às mãos.',
    'Empurre o chão até estender os braços, sem deixar o quadril cair. Para facilitar, apoie os joelhos.');

  // ---------- Abdômen ----------

  // Deitado de costas, cabeça à esquerda. lift = graus que o tronco sobe do chão; nod recolhe o queixo.
  function supine(d, hip, lift, nod) {
    var deg = 180 + lift, shoulder = at(hip, TORSO, deg);
    d.body(at(shoulder, NECK, deg + (nod || 0)), shoulder, hip);
    return shoulder;
  }
  // Joelhos dobrados e pés apoiados no chão.
  function feetDown(d, hip, moving) { leg(d, hip, [hip[0] + 30, 135], [hip[0] + 43, 136], [hip[0] + 15, 90], moving); }
  // Braços cruzados sobre o peito (antebraço visto de frente, por isso curto). deg: do ombro ao quadril.
  function fold(d, shoulder, deg, load) {
    var hand = at(at(shoulder, 8, deg), 11, deg - 90);
    d.arm(shoulder, at(at(shoulder, 17, deg), 7, deg - 90), hand);
    if (load) d.weight(hand);
  }
  // Mãos atrás da cabeça, cotovelos abertos para os lados: de perfil o braço aparece encurtado,
  // com o cotovelo logo à frente do rosto. Tudo segue a linha do pescoço.
  function nape(d, shoulder, head) {
    var deg = heading(shoulder, head);
    d.arm(shoulder, at(at(shoulder, 12, deg), 10, deg + 90), at(head, 7, deg - 120));
  }

  teach('abdominal-supra', function (d, end) {
    var hip = [70, 130];
    feetDown(d, hip);
    reach(d, supine(d, hip, end ? 28 : 0, end ? 14 : 0), end ? -12 : 3);
  },
    'Deite de costas com os joelhos dobrados e os pés apoiados. Estenda os braços ao lado do corpo.',
    'Contraia o abdômen e tire os ombros do chão, levando as mãos em direção aos joelhos. Mantenha a lombar apoiada.',
    'Desça devagar até os ombros tocarem o chão, sem soltar o abdômen.');

  teach('abdominal-com-peso', function (d, end) {
    var hip = [70, 130], lift = end ? 28 : 0;
    feetDown(d, hip);
    fold(d, supine(d, hip, lift, end ? 14 : 0), lift, true);
  },
    'Deite de costas com os joelhos dobrados e os pés apoiados. Segure a anilha junto ao peito com as duas mãos.',
    'Contraia o abdômen e tire os ombros do chão, mantendo a anilha encostada no peito.',
    'Desça devagar até os ombros tocarem o chão, sem afastar a anilha do peito.');

  teach('abdominal-completo', function (d, end) {
    var hip = [70, 130], lift = end ? 68 : 0;
    feetDown(d, hip);
    fold(d, supine(d, hip, lift, end ? 10 : 0), lift);
  },
    'Deite de costas com os joelhos dobrados e os pés apoiados. Cruze os braços sobre o peito.',
    'Contraia o abdômen e suba o tronco até ficar sentado, sem tirar os pés do chão.',
    'Desça devagar, apoiando primeiro a lombar e depois os ombros.');

  teach('abdominal-infra', function (d, end) {
    var hip = [70, 130], deg = end ? -78 : -8;
    straightLeg(d, hip, deg, deg - 75, true);
    reach(d, supine(d, hip, 0), 3);
  },
    'Deite de costas com as pernas estendidas e as mãos ao lado do quadril, palmas para baixo.',
    'Eleve as pernas estendidas até ficarem quase na vertical, sem tirar a lombar do chão.',
    'Desça as pernas devagar e pare antes de tocarem o chão ou de a lombar arquear.');

  teach('abdominal-reverso', function (d, end) {
    var shoulder = [31, 130], hip = end ? at(shoulder, TORSO, -14) : [70, 130];
    var knee = at(hip, THIGH, end ? -124 : -90), ankle = at(knee, SHIN, end ? -30 : 0);
    d.leg(hip, knee, ankle, at(ankle, 9, end ? -110 : -70), true);
    d.body([13, 130], shoulder, hip);
    d.arm(shoulder, [53, 132], [74, 134]);
  },
    'Deite de costas com os braços ao lado do corpo. Eleve as pernas com os joelhos dobrados, acima do quadril.',
    'Enrole o quadril em direção às costelas, tirando-o um pouco do chão e levando os joelhos ao peito.',
    'Desça o quadril devagar, sem embalo, até os joelhos voltarem acima do quadril.');

  teach('abdominal-bicicleta', function (d, end) {
    var hip = [70, 130], deg = end ? 212 : 204;
    if (end) straightLeg(d, hip, -22, -82, false);
    var shoulder = at(hip, TORSO, deg), head = at(shoulder, NECK, deg + 14);
    d.body(head, shoulder, hip);
    if (end) {
      var knee = at(hip, THIGH, -128), ankle = at(knee, SHIN, -18);
      d.leg(hip, knee, ankle, at(ankle, 9, -80), true);
    } else d.leg(hip, [70, 98], [103, 98], [108, 90.6], true);
    nape(d, shoulder, head);
  },
    'Deite de costas com as mãos atrás da cabeça. Tire os ombros do chão e eleve as pernas com os joelhos dobrados.',
    'Leve um joelho ao peito enquanto estende a outra perna, girando o tronco para aproximar o cotovelo oposto desse joelho.',
    'Troque de lado em ritmo controlado, sem puxar a cabeça com as mãos.');

  teach('abdominal-obliquo', function (d, end) {
    var hip = [70, 130], deg = end ? 210 : 180;
    feetDown(d, hip);
    var shoulder = at(hip, TORSO, deg), head = at(shoulder, NECK, deg + (end ? 14 : 0));
    d.body(head, shoulder, hip);
    if (end) {
      var knee = at(hip, THIGH, -116), ankle = at(knee, SHIN, -4);
      d.leg(hip, knee, ankle, at(ankle, 9, -70), true);
    }
    nape(d, shoulder, head);
  },
    'Deite de costas com os joelhos dobrados, os pés apoiados e as mãos atrás da cabeça.',
    'Tire os ombros do chão girando o tronco e leve um cotovelo em direção ao joelho oposto, que sobe ao seu encontro.',
    'Desça devagar e repita para o outro lado, sem puxar a cabeça com as mãos.');

  teach('abdominal-vela', function (d, end) {
    var hip = [70, 130];
    straightLeg(d, hip, -87, -170, false);
    reach(d, supine(d, hip, end ? 30 : 0, end ? 12 : 0), end ? -52 : -84);
  },
    'Deite de costas e eleve as pernas estendidas até a vertical. Estenda os braços em direção ao teto.',
    'Contraia o abdômen e tire os ombros do chão, levando as mãos em direção aos pés.',
    'Desça os ombros devagar, mantendo as pernas paradas na vertical.');

  teach('abdominal-tesoura', function (d, end) {
    var hip = [70, 130];
    straightLeg(d, hip, end ? -5 : -16, end ? -20 : -31, false);
    reach(d, supine(d, hip, 0), 3);
    straightLeg(d, hip, end ? -30 : -16, end ? -45 : -31, true);
  },
    'Deite de costas com as mãos ao lado do quadril. Estenda as pernas e tire-as um pouco do chão.',
    'Suba uma perna e desça a outra, alternando em movimentos curtos e rápidos.',
    'Mantenha a lombar no chão durante toda a série. Se ela arquear, eleve mais as pernas.');

  teach('abdominal-canoa', function (d, end) {
    var hip = [72, 130], deg = end ? -16 : 0;
    straightLeg(d, hip, deg, end ? deg : -75, true);
    reach(d, supine(d, hip, end ? 22 : 0, end ? 12 : 0), end ? -6 : 3);
  },
    'Deite de costas com as pernas estendidas e os braços ao lado do corpo. Pressione a lombar contra o chão.',
    'Tire os ombros e as pernas do chão, com os braços estendidos à frente, e sustente a posição sem tirar a lombar do chão.',
    'Respire sem soltar o abdômen. Se a lombar sair do chão, eleve mais as pernas ou dobre os joelhos.');

  // Remador e canivete partem da mesma posição deitada, braços acima da cabeça.
  function tuck(d, end, knees) {
    var hip = [79, 130];
    if (!end) {
      straightLeg(d, hip, -10, -80, true);
      reach(d, supine(d, hip, 0), 220);
      return;
    }
    var deg = knees ? 240 : 235, shoulder = at(hip, TORSO, deg);
    if (knees) {
      var knee = at(hip, THIGH, -62), ankle = at(knee, SHIN, 12);
      d.leg(hip, knee, ankle, at(ankle, 9, -40), true);
    } else straightLeg(d, hip, -58, -98, true);
    d.body(at(shoulder, NECK, deg + 10), shoulder, hip);
    reach(d, shoulder, knees ? -15 : -38);
  }
  teach('abdominal-remador', function (d, end) { tuck(d, end, true); },
    'Deite de costas com as pernas estendidas e os braços estendidos acima da cabeça.',
    'Suba o tronco e, ao mesmo tempo, dobre os joelhos em direção ao peito, levando os braços à frente ao lado das pernas.',
    'Estenda as pernas e desça o tronco devagar até voltar à posição deitada.');
  teach('abdominal-canivete', function (d, end) { tuck(d, end, false); },
    'Deite de costas com as pernas estendidas e os braços estendidos acima da cabeça.',
    'Suba o tronco e as pernas estendidas ao mesmo tempo, levando as mãos em direção às canelas e equilibrando-se no quadril.',
    'Desça tronco e pernas juntos e devagar. Se a lombar arquear, dobre os joelhos.');

  teach('abdominal-borboleta', function (d, end) {
    // Vista oblíqua para mostrar os dois joelhos abertos e os pés juntos.
    var hip = [79, 104], shoulder = end ? [91, 77] : [47, 90];
    d.leg(hip, [109, 90], [114, 113], [124, 116]);
    d.arm(end ? [96, 73] : [51, 84], end ? [112, 89] : [33, 73], end ? [119, 110] : [15, 62]);
    d.body(end ? [101, 63] : [32, 83], shoulder, hip);
    d.leg(hip, [84, 127], [111, 119], [122, 122]);
    d.arm(end ? [86, 81] : [43, 96], end ? [105, 93] : [23, 95], end ? [114, 114] : [6, 85]);
  },
    'Deite de costas, junte as solas dos pés e deixe os joelhos abertos. Estenda os braços acima da cabeça.',
    'Eleve o tronco e leve as mãos em direção aos pés, mantendo os joelhos abertos.',
    'Volte devagar até apoiar as costas no chão e leve os braços acima da cabeça.');

  teach('abdominal-declinado', function (d, end) {
    var hip = [84, 92], deg = end ? 235 : 160, shoulder = at(hip, TORSO, deg);
    var knee = at(hip, THIGH, -22), ankle = at(knee, SHIN, 78);
    d.line([[34, 123], [34, 136]], 4, d.steel);
    d.bench([30, 123], [88, 102]);
    d.line([[110, 136], [124, 110]], 4, d.steel);
    d.dot([125, 106], 6, d.steel);
    d.leg(hip, knee, ankle, at(ankle, 9, 10));
    d.body(at(shoulder, NECK, deg + (end ? 12 : 0)), shoulder, hip);
    fold(d, shoulder, deg - 180);
  },
    'Deite no banco declinado com os pés presos sob os apoios e os braços cruzados sobre o peito.',
    'Contraia o abdômen e suba o tronco, tirando primeiro a cabeça e os ombros do banco.',
    'Desça devagar, enrolando o tronco de volta até as costas apoiarem no banco.');

  teach('abdominal-na-bola', function (d, end) {
    // O tronco gira em torno da lombar, que fica apoiada na bola.
    var lumbar = [72, 92], deg = end ? 212 : 188;
    var hip = at(lumbar, 11, deg - 180), shoulder = at(lumbar, TORSO - 11, deg);
    var head = at(shoulder, NECK, deg + (end ? 14 : 0));
    d.dot([64, 120], 20, d.steel);
    leg(d, hip, [106, 135], [120, 136], [115, 90]);
    d.body(head, shoulder, hip);
    nape(d, shoulder, head);
  },
    'Sente-se na bola e caminhe com os pés à frente até a lombar ficar apoiada nela, com os joelhos dobrados. Coloque as mãos atrás da cabeça.',
    'Contraia o abdômen e suba o tronco, sem deixar a bola rolar.',
    'Desça devagar, acompanhando a curva da bola, sem puxar a cabeça.');

  teach('abdominal-crunch-polia', function (d, end) {
    var knee = [66, 133], hip = at(knee, THIGH, -92), deg = end ? 18 : -70, pulley = [128, 2];
    var shoulder = at(hip, TORSO, deg), head = at(shoulder, NECK, deg + (end ? 30 : 10));
    var hand = at(head, 7, deg + 135), rope = heading(hand, pulley);
    d.line([[134, -2], [134, 136]], 4, d.steel);
    cable(d, pulley, at(hand, 6, rope));
    d.leg(hip, knee, [33, 133], [24, 135]);
    d.body(head, shoulder, hip);
    attach(d, 'corda', hand, rope);
    arm(d, shoulder, hand, at(shoulder, 25, deg + 100));
  },
    'Ajoelhe-se de frente para a polia alta e segure as pontas da corda ao lado da cabeça. Mantenha o quadril parado acima dos joelhos.',
    'Contraia o abdômen e enrole o tronco para baixo, levando os cotovelos em direção às coxas.',
    'Volte devagar, desenrolando o tronco, sem deixar o quadril ir para trás.');

  teach('abdominal-maquina', function (d, end) {
    var hip = [46, 100], deg = end ? -42 : -94, shoulder = at(hip, TORSO, deg);
    // Ponto preso ao tronco: along sobe pelo tronco, ahead vai para a frente do peito.
    function pt(along, ahead) { return at(at(hip, along, deg), ahead, deg + 90); }
    d.bench([28, 111], [74, 111]);
    d.line([pt(8, 11), pt(26, 12)], 4, d.steel);
    d.leg(hip, [78, 100], [78, 134], [92, 136]);
    d.dot([85, 126], 5, d.steel);
    d.body(at(shoulder, NECK, deg), shoulder, hip);
    d.line([pt(24, 12), pt(37, 12)], 7, d.steel);
    var hand = pt(35, 17);
    grip(d, hand);
    arm(d, shoulder, hand, pt(18, 22));
  },
    'Ajuste o assento, prenda os pés sob os apoios e segure as pegadas, com o peito encostado na almofada.',
    'Contraia o abdômen e enrole o tronco à frente, aproximando as costelas do quadril.',
    'Volte devagar até o tronco ficar ereto, sem deixar as placas baterem.');

  // Pranchas: ombro, quadril e tornozelo em linha a partir do apoio no chão, cabeça à esquerda.
  function plankLine(shoulder, ankleY) {
    var len = TORSO + THIGH + SHIN, deg = Math.asin((ankleY - shoulder[1]) / len) / RAD;
    return { deg: deg, hip: at(shoulder, TORSO, deg), knee: at(shoulder, TORSO + THIGH, deg), ankle: at(shoulder, len, deg) };
  }
  teach('abdominal-prancha', function (d, end) {
    var shoulder = [34, 111], elbow = [34, 133], hand = [12, 133], deg;
    if (end) {
      var p = plankLine(shoulder, 131);
      deg = p.deg;
      d.leg(p.hip, p.knee, p.ankle, [p.ankle[0] + 3, 137]);
      d.body(at(shoulder, NECK, 180 + deg), shoulder, p.hip);
    } else {
      // Montagem: joelhos no chão, quadril alinhado entre ombros e joelhos.
      var hip = at(shoulder, TORSO, 15), knee = at(hip, THIGH, 19.9), ankle = at(knee, SHIN, -3);
      d.leg(hip, knee, ankle, at(ankle, 9, 15));
      d.body(at(shoulder, NECK, 195), shoulder, hip);
    }
    d.arm(shoulder, elbow, hand);
  },
    'Apoie os antebraços e os joelhos no chão, com os cotovelos logo abaixo dos ombros.',
    'Estenda as pernas, apoie a ponta dos pés e alinhe cabeça, quadril e calcanhares. Contraia o abdômen e sustente, respirando normalmente.',
    'Não deixe o quadril cair nem subir. Ao terminar o tempo, apoie os joelhos antes de relaxar.');

  // Prancha alta: braços estendidos, mãos sob os ombros. knee = perna de perto levada ao peito.
  function highPlank(d, knee) {
    var shoulder = [34, 92], p = plankLine(shoulder, 131);
    d.leg(p.hip, p.knee, p.ankle, [p.ankle[0] + 4, 137]);
    d.body(at(shoulder, NECK, 180 + p.deg), shoulder, p.hip);
    if (knee) {
      var k = at(p.hip, THIGH, 150), ankle = at(k, SHIN, 5);
      d.leg(p.hip, k, ankle, at(ankle, 9, 50), true);
    }
    d.arm(shoulder, [34, 114], [34, 136]);
  }
  teach('prancha-alta', function (d, end) {
    if (end) return highPlank(d, false);
    // Montagem de quatro apoios: mãos sob os ombros, joelhos sob o quadril.
    var shoulder = [34, 92], hip = at(shoulder, TORSO, 13.5), knee = [hip[0], round(hip[1] + THIGH)];
    var ankle = at(knee, SHIN, -2);
    d.leg(hip, knee, ankle, at(ankle, 9, 12));
    d.body(at(shoulder, NECK, 193.5), shoulder, hip);
    d.arm(shoulder, [34, 114], [34, 136]);
  },
    'Apoie as mãos e os joelhos no chão, com as mãos logo abaixo dos ombros e os braços estendidos.',
    'Estenda as pernas, apoie a ponta dos pés e alinhe cabeça, quadril e calcanhares. Sustente com o abdômen firme.',
    'Não deixe o quadril cair nem os ombros passarem à frente das mãos. Ao terminar, apoie os joelhos.');
  teach('escalador', function (d, end) { highPlank(d, end); },
    'Apoie as mãos no chão sob os ombros e estenda as pernas, com o corpo em linha reta.',
    'Leve um joelho em direção ao peito sem levantar o quadril.',
    'Volte a perna e troque de lado em ritmo constante, com as mãos firmes no chão.');

  // Prancha lateral vista de frente: ombros e quadris empilhados, antebraço de baixo apontando
  // para quem olha (por isso curto). Na montagem o quadril ainda toca o chão.
  teach('prancha-lateral', function (d, end) {
    var low = [33, 111], deg = end ? 14 : 33;
    var spine = at(low, 12, deg - 90), hip = at(spine, TORSO, deg), top = at(low, 24, deg - 90);
    var hipLow = at(hip, 6, deg + 90), hipTop = at(hip, 6, deg - 90);
    var legDeg = end ? deg : Math.asin((131 - hipLow[1]) / (THIGH + SHIN)) / RAD;
    var ankleLow = at(hipLow, THIGH + SHIN, legDeg), ankleTop = at(ankleLow, 10, legDeg - 90);
    leg(d, hipTop, ankleTop, at(ankleTop, 6, legDeg + 50), at(hipTop, 30, legDeg - 90));
    d.leg(hipLow, at(hipLow, THIGH, legDeg), ankleLow, at(ankleLow, 6, legDeg + 50));
    d.body(at(spine, NECK, deg + 180), spine, hip, true);
    var hand = at(hipTop, 3, deg - 90);
    rest(d, [top, bend(top, hand, UPPER, FORE, at(top, 30, deg - 60)), hand]);
    d.arm(low, [33, 133], [27, 135]);
  },
    'Deite de lado e apoie o antebraço no chão, com o cotovelo logo abaixo do ombro. Estenda as pernas, uma sobre a outra.',
    'Eleve o quadril até alinhar ombros, quadril e pés, com a outra mão no quadril. Sustente, respirando normalmente.',
    'Mantenha o quadril alto sem girar o tronco. Ao terminar, desça devagar e troque de lado.');

  // Pendurado na barra fixa, vista lateral. A escala k deixa os pés acima do piso.
  function hanging(knees) {
    return function (d, end) {
      var k = 0.82, hand = [66, 1], shoulder = [63, round(1 + 43 * k)], hip = at(shoulder, TORSO * k, 93);
      var knee, ankle, toe;
      if (!end) {
        knee = at(hip, THIGH * k, 92);
        ankle = at(knee, SHIN * k, 94);
        toe = at(ankle, 8, 65);
      } else if (knees) {
        knee = at(hip, THIGH * k, -18);
        ankle = at(knee, SHIN * k, 82);
        toe = at(ankle, 8, 30);
      } else {
        knee = at(hip, THIGH * k, -6);
        ankle = at(knee, SHIN * k, -6);
        toe = at(ankle, 8, -80);
      }
      d.line([[16, 1], [66, 1]], 5, d.steel);
      d.line([[16, 1], [16, 136]], 4, d.steel);
      d.leg(hip, knee, ankle, toe, true);
      d.body(at(shoulder, NECK * k, -70), shoulder, hip);
      d.dot(hand, 4.5, d.steel);
      d.arm(shoulder, bend(shoulder, hand, UPPER * k, FORE * k, [86, 18]), hand);
    };
  }
  teach('elevacao-de-pernas-na-barra', hanging(false),
    'Pendure-se na barra com as mãos na largura dos ombros e as palmas para a frente. Deixe as pernas estendidas e o corpo parado.',
    'Eleve as pernas estendidas até a altura do quadril, sem balançar o tronco.',
    'Desça as pernas devagar até a vertical, sem embalo para a próxima repetição.');
  teach('elevacao-de-joelhos-na-barra', hanging(true),
    'Pendure-se na barra com as mãos na largura dos ombros e as palmas para a frente, com o corpo parado.',
    'Dobre os joelhos e eleve-os acima da altura do quadril, enrolando levemente a pelve.',
    'Desça as pernas devagar até a vertical, sem balançar.');

  teach('elevacao-de-pernas-no-apoio', function (d, end) {
    var shoulder = [62, 23], elbow = [62, 45], hand = [84, 45], hip = [62, 62];
    var knee = at(hip, THIGH, end ? -8 : 93), ankle = at(knee, SHIN, end ? 95 : 100);
    d.line([[50, 16], [50, 84]], 8, d.steel);
    d.line([[50, 84], [50, 136]], 4, d.steel);
    d.line([[50, 51], [90, 51]], 6, d.steel);
    d.leg(hip, knee, ankle, at(ankle, 9, end ? 40 : 50), true);
    d.body(at(shoulder, NECK, -90), shoulder, hip);
    grip(d, hand);
    d.arm(shoulder, elbow, hand);
  },
    'Apoie as costas no encosto e os antebraços nas almofadas, segurando as pegadas. Deixe as pernas soltas.',
    'Eleve os joelhos dobrados até passarem da altura do quadril, sem tirar as costas do encosto.',
    'Desça as pernas devagar, sem balançar para a próxima repetição.');

  teach('abdominal-roda', function (d, end) {
    var knee = [104, 133], hand = [end ? 12 : 58, 131], shoulder, hip;
    if (end) {
      // Quadril quase estendido: joelho e ombro ficam a uma distância fixa.
      var reachLen = Math.sqrt(THIGH * THIGH + TORSO * TORSO + 2 * THIGH * TORSO * Math.cos(20 * RAD));
      shoulder = bend(knee, hand, reachLen, 43, [60, 60]);
      hip = bend(knee, shoulder, THIGH, TORSO, [80, 80]);
    } else {
      hip = at(knee, THIGH, -100);
      shoulder = bend(hip, hand, TORSO, 43, [70, 60]);
    }
    d.dot(hand, 8, d.steel);
    d.dot(hand, 2.5, d.paper);
    d.leg(hip, knee, [137, 131], [144, 136]);
    d.body(at(shoulder, NECK, heading(hip, shoulder) - 15), shoulder, hip);
    arm(d, shoulder, hand, [hip[0], shoulder[1]]);
  },
    'Ajoelhe-se e segure as pegadas da roda logo abaixo dos ombros, com os braços estendidos.',
    'Role a roda à frente, estendendo o quadril e levando os braços adiante, só até onde a lombar não arquear.',
    'Contraia o abdômen e traga a roda de volta para baixo dos ombros, sem dobrar os braços.');

  teach('dead-bug', function (d, end) {
    var hip = [79, 130], shoulder = [40, 130];
    function table(moving) { d.leg(hip, [79, 98], [112, 98], [116, 90.2], moving); }
    if (end) straightLeg(d, hip, -24, -84, true);
    else table(false);
    reach(d, shoulder, -90);
    d.body([22, 130], shoulder, hip);
    table(false);
    reach(d, shoulder, end ? 222 : -90);
  },
    'Deite de costas com os braços estendidos para o teto e os joelhos dobrados acima do quadril. Pressione a lombar contra o chão.',
    'Estenda devagar um braço para trás e a perna oposta à frente, até perto do chão.',
    'Volte ao início sem tirar a lombar do chão e alterne os lados.');

  teach('giro-russo', function (d, end) {
    var hip = [64, 128], shoulder = at(hip, TORSO, 230);
    leg(d, hip, [102, 135], [116, 136], [90, 90]);
    d.body(at(shoulder, NECK, 244), shoulder, hip);
    if (end) arm(d, shoulder, [66, 121], [56, 96]);
    else arm(d, shoulder, [73, 88], [55, 112]);
  },
    'Sente-se com os joelhos dobrados e os pés no chão. Incline o tronco para trás com a coluna reta e junte as mãos à frente do peito.',
    'Gire o tronco e leve as mãos para o lado do quadril, sem mexer os joelhos.',
    'Volte ao centro e gire para o outro lado. Tire os pés do chão só se mantiver a coluna reta.');

  teach('lenhador-polia', function (d, end) {
    var y = 32, pulley = [14, 4], hand = end ? [94, 64] : [46, 10];
    d.line([[8, -2], [8, 136]], 4, d.steel);
    cable(d, pulley, hand);
    [-1, 1].forEach(function (s) { d.leg(side(s, 6, y + 39), side(s, 16, y + 70), side(s, 20, 135), side(s, 30, 136)); });
    // Ombros mais próximos: o tronco está girado para o lado da pegada.
    d.body([end ? 78 : 72, y - NECK], [75, y], [75, y + TORSO], true);
    [-1, 1].forEach(function (s) {
      var shoulder = side(s, 7, y), mid = [(shoulder[0] + hand[0]) / 2, (shoulder[1] + hand[1]) / 2];
      arm(d, shoulder, hand, end ? [mid[0] + 14, mid[1] - 10] : [mid[0] + (s < 0 ? -12 : 2), mid[1] + (s < 0 ? 8 : 16)]);
    });
    grip(d, hand);
  },
    'De lado para a polia alta, com os pés afastados, segure a pegada com as duas mãos acima do ombro mais próximo dela.',
    'Puxe a pegada em diagonal até o lado oposto do quadril, girando o tronco e o pé de trás, com os braços quase estendidos.',
    'Volte devagar pela mesma diagonal. Termine as repetições e troque de lado.');

  teach('flexao-lateral-halter', function (d, end) {
    var hip = [75, 71], deg = end ? -74 : -90;
    function pt(along, across) { return at(at(hip, along, deg), across, deg + 90); }
    var shoulder = pt(TORSO, 0), right = pt(TORSO, 13), left = pt(TORSO, -13);
    var hand = [round(right[0] + 2), round(right[1] + 43)];
    standFront(d, 32);
    d.body(at(shoulder, NECK, deg), shoulder, hip, true);
    var waist = pt(9, -11);
    rest(d, [left, bend(left, waist, UPPER, 20, pt(22, -34)), waist]);
    arm(d, right, hand, [right[0] + 10, right[1] + 20]);
    d.weight(hand);
  },
    'Fique em pé com os pés na largura do quadril e um halter em uma mão, com a palma voltada para o corpo. Apoie a outra mão na cintura.',
    'Incline o tronco para o lado do halter, deslizando-o pela coxa, sem girar o tronco nem levar o quadril para o lado.',
    'Volte à posição ereta contraindo o lado oposto do abdômen. Termine as repetições e troque de lado.');
}
