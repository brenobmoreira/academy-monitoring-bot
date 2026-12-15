function registerVariantsArmsGuides(teach) {
  'use strict';
  var sides = [-1, 1], copper = 'var(--guide-copper, #bd7446)';

  function move(p, dx, dy) { return [p[0] + dx, p[1] + dy]; }
  function front(s, x, y) { return [75 + s * x, y]; }

  function stance(d, y, width) {
    sides.forEach(function (s) {
      d.leg(front(s, 6, y), front(s, width - 2, Math.round((y + 135) / 2)),
        front(s, width, 135), front(s, width + 11, 136));
    });
  }

  function seated(d, back) {
    if (back) d.line([[75, 68], [75, 100]], 29, d.steel);
    d.line([[49, 136], [49, 111]], 4, d.steel);
    d.bench([49, 111], [101, 111]);
    sides.forEach(function (s) {
      d.leg(front(s, 6, 100), front(s, 16, 102), front(s, 17, 135), front(s, 28, 136));
    });
    d.body([75, 43], [75, 61], [75, 100], true);
  }

  // Os dois trechos inclinados da barra W passam pelos centros das mãos em x = ±12.
  function bar(d, center, span, curved) {
    function at(x, y) { return move(center, x, y); }
    var points = [at(-span - 7, 0)];
    if (curved) points.push(at(-21, 0), at(-17, 4), at(-7, -4), center, at(7, -4), at(17, 4), at(21, 0));
    points.push(at(span + 7, 0));
    d.line(points, 5, d.paper);
    d.line(points, 3.5, d.ink);
    sides.forEach(function (s) {
      var x = s * span;
      d.line([at(x, -7), at(x, 7)], 7, d.ink);
      d.line([at(x, -6), at(x, 6)], 2.5, copper);
    });
  }

  function lowPulley(d, s, top) {
    var wheel = front(s, 62, 129);
    d.line([front(s, 68, top || 19), front(s, 68, 137), front(s, 54, 137)], 4, d.steel);
    d.dot(wheel, 6, d.ink);
    d.dot(wheel, 3.5, copper);
    return wheel;
  }

  // A alça aponta para a roldana. O cabo termina no vértice, fora do punho.
  function handle(d, hand, wheel) {
    var angle = Math.atan2(wheel[1] - hand[1], wheel[0] - hand[0]);
    var x = Math.round(6 * Math.cos(angle)), y = Math.round(6 * Math.sin(angle));
    var a = move(hand, -y, x), b = move(hand, y, -x), tip = move(hand, x, y);
    d.line([tip, wheel], 2, d.steel);
    d.line([a, tip, b], 2, copper);
    d.line([a, b], 3, d.ink);
  }

  teach('desenvolvimento-em-pe-barra', function (d, end) {
    var y = end ? 9 : 43;
    stance(d, 81, 12);
    d.body([75, 28], [75, 46], [75, 81], true);
    sides.forEach(function (s) {
      d.arm(front(s, 13, 46), end ? front(s, 17, 27) : front(s, 20, 61), front(s, 20, y));
    });
    bar(d, [75, y], 45);
  },
    'Em pé, segure a barra na frente dos ombros, com as mãos um pouco além da largura deles e os punhos sobre os cotovelos.',
    'Firme o abdômen e empurre a barra rente ao rosto até ficar acima dos ombros. Mantenha as pernas firmes, sem dar impulso.',
    'Recue um pouco o queixo para a barra passar e desça até o alto do peito, sem inclinar o tronco para trás.');

  teach('desenvolvimento-em-pe-halter', function (d, end) {
    stance(d, 78, 15);
    d.body([75, 24], [75, 42], [75, 78], true);
    sides.forEach(function (s) {
      var hand = end ? front(s, 17, 4) : front(s, 27, 36);
      d.arm(front(s, 13, 42), end ? front(s, 15, 23) : front(s, 27, 55), hand);
      d.weight(hand);
    });
  },
    'Apoie os pés na largura do quadril. Segure um halter junto a cada ombro, com os cotovelos um pouco à frente do tronco.',
    'Empurre os dois halteres para cima até alinhá-los sobre os ombros, sem bater um no outro nem arquear as costas.',
    'Baixe os halteres juntos, mantendo os antebraços verticais e os joelhos parados.');

  teach('desenvolvimento-polia', function (d, end) {
    seated(d, true);
    sides.forEach(function (s) {
      var hand = end ? front(s, 18, 19) : front(s, 29, 54);
      d.arm(front(s, 13, 61), end ? front(s, 16, 40) : front(s, 29, 75), hand);
      handle(d, hand, lowPulley(d, s));
    });
  },
    'Sente-se entre duas polias baixas, com as costas no encosto e os pés no chão. Traga a alça de cada lado até o ombro do mesmo lado.',
    'Estenda os braços para cima, aproximando as alças sobre os ombros sem tirar as costas do encosto.',
    'Dobre os cotovelos e deixe as alças voltarem juntas à altura dos ombros, sem soltar a tensão dos cabos.');

  // Vista oblíqua. Os pés ficam fixos e a profundidade da flexão distingue as duas saídas.
  function legDrive(squat) {
    return function (d, end) {
      var hip = end ? [75, 79] : squat ? [60, 106] : [68, 87];
      var shoulder = end ? [75, 43] : squat ? [73, 73] : [69, 51];
      var width = squat ? 18 : 13;
      sides.forEach(function (s) {
        var knee = end ? front(s, width - 2, 107) : [squat ? 82 + 13 * s : 82 + 10 * s, 110 + 2 * s];
        d.leg(move(hip, 6 * s, 0), knee, front(s, width, 135), front(s, width + 12, 136));
      });
      d.body(move(shoulder, end ? 0 : squat ? 6 : 2, -18), shoulder, hip, true);
      sides.forEach(function (s) {
        var hand = end ? front(s, width, 5) : move(shoulder, 6 + 18 * s, -4);
        var elbow = end ? front(s, (13 + width) / 2, 24) : move(hand, 3, 18);
        d.arm(move(shoulder, 13 * s, 0), elbow, hand);
        d.weight(hand);
      });
    };
  }

  teach('push-press-halter', legDrive(false),
    'Em pé, leve os halteres aos ombros. Com o tronco ereto, dobre um pouco os joelhos e mantenha os calcanhares apoiados.',
    'Estenda as pernas com vigor e aproveite o impulso para empurrar os halteres acima da cabeça. Termine em pé, com os braços estendidos.',
    'Traga os halteres de volta aos ombros com controle. Amorteça a chegada dobrando levemente os joelhos.');

  teach('thruster-halter', legDrive(true),
    'Com um halter em cada ombro, agache até onde mantiver os pés inteiros no chão e os joelhos na direção dos pés.',
    'Empurre o chão e estenda quadris e joelhos. Sem pausar na subida, use o impulso para levar os halteres acima da cabeça.',
    'Baixe os halteres até os ombros antes de iniciar o próximo agachamento. Mantenha o peito erguido na descida.');

  teach('elevacao-lateral-sentado-halter', function (d, end) {
    seated(d, false);
    sides.forEach(function (s) {
      var hand = end ? front(s, 55, 64) : front(s, 28, 101);
      d.arm(front(s, 13, 61), end ? front(s, 34, 60) : front(s, 23, 80), hand);
      d.weight(hand);
    });
  },
    'Sente-se na ponta do banco com os pés firmes e um halter ao lado de cada coxa. Deixe os cotovelos ligeiramente dobrados.',
    'Abra os braços para os lados e um pouco à frente até a linha dos ombros, sem embalar o tronco.',
    'Abaixe os halteres em arco até os lados do banco, conservando a mesma dobra nos cotovelos.');

  teach('elevacao-em-y-polia', function (d, end) {
    stance(d, 74, 14);
    d.body([75, 18], [75, 36], [75, 74], true);
    sides.forEach(function (s) {
      var hand = end ? front(s, 43, 5) : front(s, 8, 78);
      d.arm(front(s, 13, 36), end ? front(s, 29, 22) : front(s, 13, 57), hand);
      handle(d, hand, lowPulley(d, -s));
    });
  },
    'De frente para duas polias baixas, pegue cada alça com a mão oposta. Recue até tensionar os cabos cruzados à frente das coxas.',
    'Com os polegares para cima, eleve os braços na diagonal, para a frente e para fora, formando um Y em uma altura confortável.',
    'Volte pelo mesmo arco até as coxas, sem balançar o tronco nem deixar as placas baterem.');

  teach('crucifixo-invertido-elastico', function (d, end) {
    var width = end ? 54 : 19, y = end ? 35 : 48;
    stance(d, 72, 14);
    d.body([75, 15], [75, 33], [75, 72], true);
    sides.forEach(function (s) {
      d.arm(front(s, 13, 33), end ? front(s, 34, 32) : front(s, 18, 40), front(s, width, y));
    });
    d.line([front(-1, width + 4, y + 7), front(-1, width, y), front(1, width, y), front(1, width + 4, y + 7)], 3, copper);
  },
    'Segure um elástico leve com as duas mãos à frente do peito. Deixe a faixa esticada e os cotovelos levemente dobrados.',
    'Afaste as mãos na horizontal até aproximar a faixa do peito, sem encolher os ombros nem levar os braços para trás do tronco.',
    'Aproxime as mãos devagar, resistindo à volta do elástico e mantendo os braços na altura do peito.');

  function spider(curved) {
    return function (d, end) {
      var center = end ? [98, 66] : [84, 103];
      d.line([[32, 137], [97, 137]], 4, d.steel);
      d.line([[47, 136], [72, 85]], 4, d.steel);
      d.bench([49, 108], [86, 71]);
      sides.forEach(function (s) {
        d.leg([54 + 6 * s, 89], [39 + 9 * s, 110], [23 + 10 * s, 135], [36 + 10 * s, 136]);
      });
      d.body([94, 48], [81, 60], [54, 89]);
      sides.forEach(function (s) {
        d.arm([81 + 11 * s, 60], [82 + 12 * s, 82], move(center, 12 * s, 0));
      });
      bar(d, center, 34, curved);
    };
  }

  teach('rosca-spider-barra', spider(false),
    'Deite de bruços no banco inclinado, com o peito apoiado e os pés firmes no chão. Segure a barra reta com as palmas para a frente e os braços pendentes.',
    'Dobre os cotovelos e traga a barra em direção aos ombros. Mantenha os cotovelos abaixo dos ombros e os punhos retos.',
    'Deixe a barra descer devagar até os braços ficarem quase estendidos, sem levantar o peito do banco.');

  teach('rosca-spider-barra-w', spider(true),
    'Apoie o peito no banco inclinado e plante os pés no chão. Com os braços soltos para baixo, segure as curvas da barra W com as palmas um pouco voltadas uma para a outra.',
    'Suba a barra W dobrando os cotovelos, sem deslocá-los para trás. Deixe as mãos acompanharem o ângulo da barra.',
    'Estenda os cotovelos com controle até a barra voltar para baixo dos ombros, sem forçar os punhos.');

  function curlStance(d) {
    d.leg([54, 71], [49, 103], [47, 135], [61, 136]);
    d.leg([66, 71], [71, 103], [73, 135], [87, 136]);
    d.body([63, 14], [60, 32], [60, 71], true);
  }

  teach('rosca-drag-halter', function (d, end) {
    curlStance(d);
    sides.forEach(function (s) {
      var hand = [68 + 13 * s, end ? 43 : 75];
      d.arm([60 + 12 * s, 32], [end ? 48 + 12 * s : 61 + 12 * s, end ? 51 : 54], hand);
      d.weight(hand);
    });
  },
    'Fique em pé com os halteres à frente das coxas, as palmas para a frente e os ombros relaxados.',
    'Dobre os cotovelos e leve-os para trás, deixando os halteres subirem rente ao tronco até onde os punhos continuarem retos.',
    'Abaixe os halteres junto ao corpo e deixe os cotovelos voltarem aos lados do tronco, sem embalo.');

  function curl21(cable) {
    return function (d, end) {
      var center = end ? [73, 36] : [68, 75];
      curlStance(d);
      // As três marcas indicam a base, a altura dos cotovelos e o fim da rosca.
      var arc = [[84, 86], [96, 78], [104, 67], [107, 54], [104, 41], [97, 31], [87, 24]];
      d.line(arc, 1.5, d.steel);
      [0, 3, 6].forEach(function (i) { d.dot(arc[i], i === 3 ? 3 : 2, copper); });
      if (cable) {
        d.line([center, lowPulley(d, 1)], 2, d.steel);
        d.line([move(center, -18, 0), move(center, 18, 0)], 4, d.ink);
        d.dot(center, 3, copper);
      }
      sides.forEach(function (s) {
        var hand = move(center, 12 * s, 0);
        d.arm([60 + 12 * s, 32], [61 + 12 * s, 54], hand);
        if (!cable) d.weight(hand);
      });
    };
  }

  teach('rosca-21-halter', curl21(false),
    'Em pé, segure os halteres com as palmas para a frente e os cotovelos junto às costelas. Comece com os braços quase estendidos.',
    'Faça 7 roscas das coxas até os antebraços ficarem horizontais. Depois faça 7 desse ponto até perto dos ombros, voltando só até o meio.',
    'Termine com 7 roscas completas das coxas aos ombros, descendo os dois halteres devagar a cada repetição.');

  teach('rosca-21-polia', curl21(true),
    'De frente para a polia baixa, segure a barra curta com as palmas para cima. Recue até o cabo ficar tenso com a barra junto às coxas.',
    'Puxe a barra 7 vezes das coxas à altura dos cotovelos. Faça mais 7 dessa altura até perto dos ombros, sem avançar os cotovelos.',
    'Complete a série com 7 repetições de baixo até o alto. Controle a volta até as coxas sem deixar as placas se encostarem.');

  teach('rosca-concentrada-polia', function (d, end) {
    var hand = end ? [89, 76] : [86, 111];
    d.bench([14, 111], [52, 111]);
    d.leg([35, 100], [46, 102], [40, 135], [52, 136]);
    d.leg([46, 100], [78, 100], [85, 135], [99, 136]);
    d.body([80, 59], [67, 71], [40, 100]);
    d.arm([57, 69], [40, 78], [48, 96]);
    d.arm([74, 72], [74, 93], hand);
    handle(d, hand, lowPulley(d, 1));
  },
    'Sente-se de frente para a polia baixa, com os pés afastados. Incline o tronco e apoie a parte de trás do braço na face interna da coxa.',
    'Com a palma para cima, puxe a alça em direção ao ombro. Mantenha o braço apoiado e a mão livre na outra coxa.',
    'Deixe o cabo estender o cotovelo devagar, sem perder o apoio. Ao terminar a série, troque de braço.');

  // No detalhe, o polegar fica sob a mão pronada. Só a mão gira além do apoio.
  function wristDetail(d, end, cable) {
    var wrist = [110, 26], hand = [126, end ? 17 : 35];
    d.line([[83, 1], [146, 1], [146, 52], [83, 52], [83, 1]], 1.5, d.steel);
    d.line([[90, 35], [108, 35]], 5, d.steel);
    d.line([[91, 26], wrist], 10, d.steel);
    d.line([wrist, hand], 8, d.ink);
    d.line([[111, 29], [119, end ? 26 : 36]], 3.5, d.steel);
    if (cable) handle(d, hand, [141, 47]);
    else d.weight(hand);
    d.line([[137, 29], [137, 13]], 2, d.steel);
    d.line([[133, 18], [137, 13], [141, 18]], 2, d.steel);
  }

  function reverseWrist(cable) {
    return function (d, end) {
      var wrist = [81, 91], hand = [91, end ? 85 : 97];
      d.bench([14, 111], [61, 111]);
      d.leg([38, 100], [72, 100], [72, 135], [86, 136]);
      d.body([68, 54], [56, 68], [38, 100]);
      d.arm([56, 68], [59, 91], wrist);
      d.line([wrist, hand], 5, d.ink);
      if (cable) handle(d, hand, lowPulley(d, 1, 62));
      else d.weight(hand);
      wristDetail(d, end, cable);
    };
  }

  teach('rosca-punho-inversa-halter', reverseWrist(false),
    'Sentado, segure um halter leve com a palma para baixo. Apoie o antebraço na coxa e deixe o punho livre além do joelho.',
    'Eleve o dorso da mão em direção ao antebraço, movendo só o punho em uma amplitude confortável.',
    'Abaixe o halter devagar, sem tirar o antebraço da coxa nem abrir a mão. Repita com a outra mão.');

  teach('rosca-punho-inversa-polia', reverseWrist(true),
    'Sente-se diante da polia baixa e segure uma alça com a palma para baixo. Descanse o antebraço na coxa, com a mão além do joelho.',
    'Puxe a alça para cima levantando o dorso da mão. Deixe o cotovelo parado e o antebraço apoiado.',
    'Ceda à tração do cabo aos poucos, sem forçar a descida do punho. Troque de lado ao fim da série.');

  teach('triceps-frances-barra-reta', function (d, end) {
    var center = end ? [54, 49] : [73, 19];
    d.line([[65, 74], [65, 109]], 6, d.steel);
    d.bench([57, 111], [105, 111]);
    d.leg([72, 100], [94, 97], [92, 135], [105, 136]);
    d.leg([81, 100], [112, 100], [115, 135], [129, 136]);
    // A barra passa por trás da cabeça. Os cotovelos ficam no mesmo lugar nos dois quadros.
    bar(d, center, 42);
    d.arm([68, 61], [66, 40], move(center, -10, 0));
    d.body([82, 43], [78, 61], [78, 100]);
    d.arm([82, 61], [80, 40], move(center, 10, 0));
  },
    'Sente-se com as costas apoiadas e os pés no chão. Segure uma barra reta leve na largura dos ombros, com as palmas para a frente e os braços acima da cabeça.',
    'Dobre os cotovelos para baixar a barra atrás da cabeça. Pare onde for confortável, mantendo os cotovelos voltados para cima.',
    'Estenda os cotovelos e leve a barra de volta ao alto, mantendo os punhos retos e as costas no encosto.');

  teach('triceps-testa-unilateral-halter', function (d, end) {
    var hand = end ? [26, 80] : [44, 56];
    d.bench([18, 111], [96, 111]);
    d.line([[29, 111], [29, 136]], 4, d.steel);
    d.leg([87, 98], [111, 95], [106, 135], [119, 136]);
    d.leg([91, 100], [123, 100], [124, 135], [138, 136]);
    d.body([34, 99], [52, 99], [91, 100]);
    d.arm([56, 96], [76, 94], [65, 86]);
    d.arm([52, 99], [48, 77], hand);
    d.weight(hand);
  },
    'Deite de costas no banco com os pés apoiados. Segure um halter leve acima do ombro, com a palma para dentro e a mão livre sobre o peito.',
    'Mantendo o braço apontado para cima, dobre o cotovelo e desça o halter ao lado da testa, sem tocar a cabeça.',
    'Estenda o cotovelo até o halter voltar acima do ombro. Complete as repetições antes de trocar de braço.');

  teach('flexao-lateral-polia', function (d, end) {
    var hand = end ? [62, 67] : [51, 75];
    stance(d, 72, 16);
    d.body(end ? [96, 19] : [75, 15], end ? [89, 36] : [75, 33], [75, 72], true);
    d.arm(end ? [101, 41] : [88, 33], end ? [109, 61] : [101, 50], [87, 69]);
    d.arm(end ? [77, 31] : [62, 33], end ? [70, 49] : [57, 54], hand);
    handle(d, hand, lowPulley(d, -1));
  },
    'Fique de lado para a polia baixa, com os pés afastados. Segure a alça com a mão mais próxima da polia e apoie a outra na cintura.',
    'Com o braço da alça estendido, incline um pouco o tronco para o lado oposto à polia. Mantenha o quadril parado e o peito para a frente.',
    'Volte devagar à vertical, sem deixar o cabo puxar o ombro para baixo. Vire-se para trabalhar o outro lado.');

  teach('giro-russo-halter', function (d, end) {
    var center = end ? [43, 106] : [77, 94];
    d.line([[20, 139], [137, 139]], 3, d.steel);
    d.leg([61, 130], [79, 104], [103, 135], [116, 136]);
    d.body(end ? [42, 78] : [50, 77], end ? [51, 94] : [55, 93], [67, 130], true);
    d.leg([72, 130], [98, 109], [118, 135], [132, 136]);
    d.arm(end ? [39, 97] : [48, 90], end ? [27, 111] : [59, 107], move(center, -5, 0));
    d.arm(end ? [63, 91] : [66, 96], end ? [68, 111] : [85, 108], move(center, 5, 0));
    d.weight(center);
  },
    'Sente-se no chão, dobre os joelhos e apoie os pés. Incline o tronco um pouco para trás, com a coluna neutra e um halter leve nas duas mãos junto ao peito.',
    'Gire o peito e os ombros juntos para um lado, levando o halter com o tronco. Mantenha o quadril apoiado e os joelhos parados.',
    'Passe pelo centro e gire para o outro lado com controle, sem tentar encostar o halter no chão.');
}
