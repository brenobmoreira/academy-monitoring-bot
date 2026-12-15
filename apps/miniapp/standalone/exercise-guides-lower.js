// Standalone only. Leg and glute demonstrations for exercise-guides.js: original two-frame diagrams.
// Side views face right (toes toward +x) and overlay the far limbs; front views mirror around x = 75.
// Lengths follow the standing figure there: thigh and shin 33, trunk 39, neck 18, arm 22 + 21.
function registerLowerGuides(teach) {
  'use strict';
  var RAD = Math.PI / 180;
  function round(n) { return Math.round(n * 10) / 10; }
  function at(p, length, deg) {
    return [round(p[0] + length * Math.cos(deg * RAD)), round(p[1] + length * Math.sin(deg * RAD))];
  }
  function heading(a, b) { return Math.atan2(b[1] - a[1], b[0] - a[0]) / RAD; }
  // Middle joint of a two-segment limb from a to b. side 1 puts a knee in front of a figure that
  // faces right; side -1 sends an elbow back.
  function joint(a, b, l1, l2, side) {
    var dx = b[0] - a[0], dy = b[1] - a[1], dist = Math.sqrt(dx * dx + dy * dy);
    if (dist >= l1 + l2) return [round(a[0] + dx * l1 / dist), round(a[1] + dy * l1 / dist)];
    var along = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
    var off = side * Math.sqrt(Math.max(0, l1 * l1 - along * along));
    return [round(a[0] + (dx * along + dy * off) / dist), round(a[1] + (dy * along - dx * off) / dist)];
  }
  function rig(d, scale) {
    var k = scale || 1, f = { trunk: 39 * k };
    f.shoulder = function (hip, deg) { return at(hip, f.trunk, deg); };
    // The head continues the hip-to-shoulder line, turned by nod degrees.
    f.spine = function (hip, shoulder, nod) {
      d.body(at(shoulder, 18 * k, heading(hip, shoulder) + (nod || 0)), shoulder, hip);
    };
    f.leg = function (hip, ankle, toe, moving) {
      var knee = joint(hip, ankle, 33 * k, 33 * k, 1);
      d.leg(hip, knee, ankle, toe, moving);
      return knee;
    };
    f.arm = function (shoulder, hand, side) {
      d.arm(shoulder, joint(shoulder, hand, 22 * k, 21 * k, side || -1), hand);
    };
    f.hang = function (shoulder) {
      var hand = [shoulder[0] + 2, round(shoulder[1] + 41 * k)];
      f.arm(shoulder, hand);
      d.weight(hand);
    };
    return f;
  }
  // A bar resting on the upper back, for any trunk angle: (s, -c) points away from the chest.
  function backBar(shoulder, deg) {
    var c = Math.cos(deg * RAD), s = Math.sin(deg * RAD);
    return [round(shoulder[0] + 6 * s - 3 * c), round(shoulder[1] - 6 * c - 3 * s)];
  }
  function carryBar(d, shoulder, deg) {
    var c = Math.cos(deg * RAD), s = Math.sin(deg * RAD), bar = backBar(shoulder, deg);
    d.arm(shoulder, [round(shoulder[0] - 18 * c + 9 * s), round(shoulder[1] - 18 * s - 9 * c)], bar);
    d.weight(bar);
  }
  function rail(d, x) { d.line([[x, -2], [x, 138]], 3, d.steel); }
  // Front view trunk with the shoulder girdle drawn across.
  function front(d, head, shoulder, hip) {
    d.body(head, shoulder, hip, true);
  }
  // Split stance: the back leg goes behind the trunk, the front leg does the work.
  function split(d, row, hip, ahead, behind, behindToe, deg) {
    var f = rig(d), shoulder = f.shoulder(hip, deg);
    if (row.equipment === 'smith') rail(d, backBar(shoulder, deg)[0]);
    f.leg(hip, behind, behindToe, false);
    f.spine(hip, shoulder);
    f.leg(hip, ahead, [ahead[0] + 14, 136], true);
    if (row.equipment === 'halter') f.hang(shoulder);
    else carryBar(d, shoulder, deg);
  }

  teach('ponte-de-gluteo', function (d, end) {
    var f = rig(d), shoulder = [35, 130], hip = end ? at(shoulder, 39, -22) : [74, 130];
    d.body([17, 130], shoulder, hip);
    f.leg(hip, [104, 134], [118, 136], true);
    f.arm(shoulder, [77, 135], 1);
  },
  'Deite de costas, com os joelhos dobrados e os pés apoiados no chão, na largura do quadril.',
  'Empurre o chão com os calcanhares e eleve o quadril até alinhar ombros, quadril e joelhos.',
  'Desça o quadril devagar até o chão, sem arquear a lombar.');

  function thrust(d, end, row) {
    var f = rig(d), smith = row.equipment === 'smith';
    var shoulder = [smith ? (end ? 32 : 40) : 36, 96];
    // Under a vertical rail the bench supports a slightly different point
    // on the back at each end of the movement. Feet and bar axis stay fixed.
    var hip = smith ? [71, end ? 96 : 119.7] : at(shoulder, 39, end ? 0 : 52);
    var load = [hip[0] + 1, hip[1] - 12];
    if (smith) {
      rail(d, load[0]);
      d.line([[62,5],[82,5]], 5, d.steel);
      d.line([[62,136],[82,136]], 5, d.steel);
      d.line([[72,load[1]-10],[72,load[1]+10]], 6, d.ink);
    }
    d.bench([6, 104], [smith ? 38 : 32, 104]);
    d.body(at(shoulder, 18, end ? -160 : smith ? -142 : -130), shoulder, hip);
    f.leg(hip, [106, 134], [120, 136], true);
    f.arm(shoulder, load);
    if (row.equipment === 'maquina') d.line([[hip[0] - 8, hip[1] - 11], [hip[0] + 8, hip[1] - 11]], 7, d.steel);
    else d.weight(load);
  }
  teach('elevacao-pelvica', thrust,
    'Apoie a parte alta das costas na borda do banco e a barra sobre o quadril, com os pés firmes no chão.',
    'Empurre pelos calcanhares e eleve o quadril até o tronco ficar alinhado às coxas, com o queixo recolhido.',
    'Desça o quadril com controle, sem tirar as costas do banco.');
  teach('elevacao-pelvica-smith', thrust,
    'Firme o banco e ajuste as travas do Smith. Apoie a parte alta das costas no banco e alinhe a barra acolchoada com a dobra do quadril.',
    'Com os pés firmes, destrave a barra e suba o quadril pelo trilho até alinhar o tronco às coxas, sem arquear a lombar.',
    'Desça devagar mantendo o banco no lugar. Ao terminar, encaixe a barra nos ganchos antes de sair.');
  teach('elevacao-pelvica-maquina', thrust,
    'Apoie a parte alta das costas no encosto e ajuste o apoio sobre o quadril, com os pés firmes à frente.',
    'Empurre pelos calcanhares e eleve o quadril até o tronco ficar alinhado às coxas.',
    'Desça o quadril com controle, sem tirar as costas do encosto.');

  teach('afundo afundo-barra afundo-smith', function (d, end, row) {
    split(d, row, [63, end ? 98 : 76], [92, 134], [30, 126], [42, 136], -88);
  },
  'Fique com um pé à frente e o outro atrás, apoiado na ponta, e o tronco ereto.',
  'Desça dobrando os dois joelhos até o de trás quase tocar o chão, com o joelho da frente na direção do pé.',
  'Empurre o chão com o pé da frente e suba sem tirar os pés do lugar.');

  teach('recuo', function (d, end, row) {
    if (end) split(d, row, [58, 98], [88, 134], [25, 126], [37, 136], -86);
    else split(d, row, [84, 70], [88, 134], [88, 134], [102, 136], -90);
  },
  'Fique em pé, com os pés na largura do quadril e um halter em cada mão.',
  'Dê um passo para trás e desça até o joelho de trás quase tocar o chão, com o tronco ereto.',
  'Empurre o chão com o pé da frente e volte a perna de trás para o início.');

  teach('passada', function (d, end, row) {
    if (end) split(d, row, [65, 98], [94, 134], [32, 126], [44, 136], -86);
    else split(d, row, [31, 70], [35, 134], [35, 134], [49, 136], -90);
  },
  'Fique em pé, com os pés na largura do quadril e um halter em cada mão.',
  'Dê um passo largo à frente e desça até o joelho de trás quase tocar o chão.',
  'Empurre com o pé da frente e traga a perna de trás para o próximo passo.');

  teach('agachamento-bulgaro agachamento-bulgaro-smith', function (d, end, row) {
    d.bench([4, 104], [30, 104]);
    split(d, row, [76, end ? 100 : 74], [100, 134], [36, 97], [22, 99], -80);
  },
  'Apoie o peito do pé de trás num banco à altura do joelho e firme o pé da frente bem à frente.',
  'Desça dobrando o joelho da frente até a coxa ficar quase paralela ao chão, com o tronco firme.',
  'Empurre o chão com o pé da frente e volte a subir.');

  teach('afundo-lateral', function (d, end) {
    if (end) {
      front(d, [52, 48], [50, 65], [48, 98]);
      d.leg([54, 98], [79, 116], [104, 134], [112, 136], false);
      d.leg([42, 98], [27, 104], [25, 134], [17, 136], true);
      d.arm([38, 65], [32, 82], [47, 78]);
      d.arm([62, 65], [68, 82], [53, 78]);
    } else {
      front(d, [95, 14], [95, 32], [95, 71]);
      d.leg([101, 71], [103, 103], [104, 134], [112, 136], false);
      d.leg([89, 71], [87, 103], [86, 134], [78, 136], true);
      d.arm([83, 32], [75, 50], [91, 46]);
      d.arm([107, 32], [115, 50], [99, 46]);
    }
  },
  'Fique em pé, com os pés na largura do quadril e as pontas para a frente.',
  'Dê um passo largo para o lado e leve o quadril para trás, dobrando esse joelho e mantendo a outra perna estendida.',
  'Empurre o chão com o pé que deu o passo e volte à posição inicial.');

  teach('subida-no-banco', function (d, end) {
    // Smaller figure, so the head still fits while standing on the box.
    var f = rig(d, 0.88), hip = end ? [86, 58] : [56, 80], shoulder = f.shoulder(hip, end ? -88 : -80);
    d.line([[74, 139], [74, 119], [126, 119], [126, 139]], 4, d.steel);
    f.leg(hip, end ? [87, 113] : [42, 134], end ? [99, 115] : [54, 136], false);
    f.spine(hip, shoulder);
    f.leg(hip, [87, 113], [99, 115], true);
    f.hang(shoulder);
  },
  'Fique de frente para um banco ou caixote firme e apoie nele o pé inteiro de uma perna.',
  'Empurre com o pé de cima e estenda quadril e joelho até ficar em pé sobre o banco.',
  'Desça devagar com a outra perna, controlando o movimento com a perna de cima.');

  teach('agachamento-frontal', function (d, end) {
    var f = rig(d), hip = end ? [52, 104] : [67, 70], shoulder = f.shoulder(hip, end ? -72 : -90);
    var bar = [shoulder[0] + 8, shoulder[1] - 3];
    f.spine(hip, shoulder);
    f.leg(hip, [70, 134], [84, 136], true);
    d.arm(shoulder, [shoulder[0] + 20, shoulder[1] + 5], bar);
    d.weight(bar);
  },
  'Apoie a barra na frente dos ombros, junto ao pescoço, com os cotovelos altos e apontados para a frente.',
  'Flexione quadris e joelhos e desça com o tronco o mais vertical possível.',
  'Empurre o chão com o pé inteiro e suba mantendo os cotovelos altos.');

  teach('agachamento-smith', function (d, end) {
    // The bar runs on a vertical rail, so the shoulders stay over the same x.
    var f = rig(d), hip = end ? [50, 103] : [68, 71], shoulder = end ? [68, 68.4] : [68, 32];
    var deg = heading(hip, shoulder);
    rail(d, 62);
    f.spine(hip, shoulder);
    f.leg(hip, [80, 134], [94, 136], true);
    carryBar(d, shoulder, deg);
  },
  'Apoie a barra do smith na parte alta das costas, com os pés um pouco à frente da barra.',
  'Destrave a barra e desça flexionando quadris e joelhos, com os joelhos na direção dos pés.',
  'Empurre o chão com os pés e estenda quadris e joelhos juntos.');

  teach('agachamento-hack', function (d, end) {
    // The sled slides along the rail at 60 degrees; the pad sits behind the trunk.
    var f = rig(d), hip = end ? [77, 96] : [62, 70], shoulder = f.shoulder(hip, -120);
    d.line([[71, 125], [20, 37]], 3, d.steel);
    d.line([[78, 135], [112, 129]], 5, d.steel);
    d.line([[hip[0] - 8.7, hip[1] + 5], [shoulder[0] - 11.7, shoulder[1]]], 8, d.steel);
    f.spine(hip, shoulder, 20);
    f.leg(hip, [88, 128], [101, 126], true);
    // Hands on the grips beside the shoulder pads, elbows down.
    d.arm(shoulder, at(shoulder, 18, 75), at(shoulder, 12, -25));
    d.dot(at(shoulder, 9, -30), 5, d.steel);
  },
  'Apoie as costas no encosto e os ombros sob as almofadas, com os pés na largura dos ombros.',
  'Destrave e desça dobrando os joelhos, sem tirar as costas e o quadril do encosto.',
  'Empurre a plataforma com o pé inteiro e suba sem travar os joelhos.');

  teach('agachamento-sumo', function (d, end) {
    var y = end ? 58 : 32, hip = y + 39;
    front(d, [75, y - 18], [75, y], [75, hip]);
    [-1, 1].forEach(function (side) {
      function x(dx) { return 75 + side * dx; }
      d.leg([x(6), hip], end ? [x(33), hip + 7] : [x(18), hip + 32], [x(29), 134], [x(37), 136], true);
      d.arm([x(12), y], [x(12), y + 21], [x(3), y + 42]);
    });
    d.weight([75, y + 50]);
  },
  'Afaste os pés além da largura dos ombros, com as pontas para fora, e segure o halter entre as pernas.',
  'Desça o quadril com o tronco ereto, levando os joelhos na direção das pontas dos pés.',
  'Empurre o chão e suba estendendo quadris e joelhos juntos.');

  teach('agachamento-com-halteres', function (d, end) {
    var f = rig(d), hip = end ? [46, 102] : [64, 70], shoulder = f.shoulder(hip, end ? -58 : -90);
    f.spine(hip, shoulder);
    f.leg(hip, [68, 134], [82, 136], true);
    f.hang(shoulder);
  },
  'Fique em pé com um halter em cada mão, ao lado do corpo, e os pés na largura dos ombros.',
  'Flexione quadris e joelhos juntos e desça com os braços estendidos e a coluna neutra.',
  'Empurre o chão com os pés e volte a ficar em pé.');

  teach('agachamento-no-banco', function (d, end) {
    var f = rig(d), hip = end ? [44, 98] : [70, 70], deg = end ? -55 : -90, shoulder = f.shoulder(hip, deg);
    d.bench([16, 108], [44, 108]);
    f.spine(hip, shoulder);
    f.leg(hip, [74, 134], [88, 136], true);
    carryBar(d, shoulder, deg);
  },
  'Posicione um banco atrás de você e apoie a barra na parte alta das costas.',
  'Leve o quadril para trás e desça até encostar de leve no banco, sem relaxar o tronco.',
  'Empurre o chão com os pés e suba estendendo quadris e joelhos juntos.');

  // Seated hip machine seen from the front: the pads sit outside (abductor) or inside the knees.
  function seatedHips(d, open, inside) {
    d.line([[75, 44], [75, 100]], 30, d.steel);
    d.line([[50, 104], [100, 104]], 7, d.steel);
    front(d, [75, 38], [75, 56], [75, 96]);
    [-1, 1].forEach(function (side) {
      function x(dx) { return 75 + side * dx; }
      var knee = [x(open ? 28 : 8), open ? 112 : 110];
      d.leg([x(6), 96], knee, [x(open ? 32 : 10), 134], [x(open ? 39 : 17), 136], true);
      d.dot([knee[0] + side * (inside ? -9 : 9), knee[1] - 1], 6, d.steel);
      d.line([[x(30), 82], [x(30), 94]], 4, d.steel);
      d.arm([x(12), 56], [x(24), 72], [x(30), 88]);
    });
  }
  teach('cadeira-abdutora', function (d, end) { seatedHips(d, end, false); },
    'Sente-se com as costas no encosto e as almofadas por fora dos joelhos.',
    'Afaste as pernas o máximo que controlar, sem tirar o quadril do assento.',
    'Aproxime as pernas devagar, sem deixar as placas baterem.');
  teach('cadeira-adutora', function (d, end) { seatedHips(d, !end, true); },
    'Sente-se com as costas no encosto, as pernas afastadas e as almofadas por dentro dos joelhos.',
    'Aproxime as pernas até as almofadas quase se tocarem, sem tirar o quadril do assento.',
    'Afaste as pernas devagar até o início, dentro de uma amplitude confortável.');

  teach('stiff-barra stiff-halter stiff-smith', function (d, end, row) {
    // The load hangs straight below the shoulders, over the middle of the foot, in both frames.
    var f = rig(d), hip = end ? [37, 80] : [67, 70], shoulder = f.shoulder(hip, end ? -15 : -90);
    var hand = [76, end ? 112 : 73];
    if (row.equipment === 'smith') rail(d, 76);
    f.spine(hip, shoulder);
    f.leg(hip, [68, 134], [82, 136], true);
    f.arm(shoulder, hand);
    d.weight(hand);
  },
  'Em pé, segure a carga à frente das coxas, com os pés na largura do quadril e os joelhos levemente flexionados.',
  'Sem mudar a flexão dos joelhos, leve o quadril para trás e desça a carga rente às pernas, com a coluna neutra.',
  'Quando sentir alongar atrás das coxas, estenda o quadril e volte a ficar em pé.');

  teach('levantamento-terra', function (d, end) {
    // A full-size plate keeps the bar at its real height, so the start has hips above the knees.
    var f = rig(d), shoulder = end ? [67, 31] : [80, 77];
    var hip = end ? [67, 70] : at(shoulder, 39, 149), hand = end ? [77, 77] : [76, 123];
    f.spine(hip, shoulder);
    f.leg(hip, [68, 134], [82, 136], true);
    d.arm(shoulder, joint(shoulder, hand, 24, 23, -1), hand);
    d.dot(hand, 16, d.steel);
    d.weight(hand);
  },
  'Com a barra sobre o meio dos pés, segure-a por fora dos joelhos, com a coluna neutra e o quadril acima dos joelhos.',
  'Empurre o chão e estenda joelhos e quadril juntos, com a barra subindo rente às pernas.',
  'Leve o quadril para trás e desça a barra pelo mesmo caminho até o chão.');

  teach('bom-dia', function (d, end) {
    var f = rig(d), hip = end ? [40, 78] : [66, 70], deg = end ? -10 : -90, shoulder = f.shoulder(hip, deg);
    f.spine(hip, shoulder);
    f.leg(hip, [70, 134], [84, 136], true);
    carryBar(d, shoulder, deg);
  },
  'Apoie a barra na parte alta das costas, com os pés na largura do quadril e os joelhos levemente flexionados.',
  'Leve o quadril para trás e incline o tronco com a coluna neutra até sentir alongar atrás das coxas.',
  'Estenda o quadril e volte a ficar em pé, sem mudar a flexão dos joelhos.');

  teach('gluteo-coice-polia', function (d, end) {
    var f = rig(d), hip = [74, 72], shoulder = f.shoulder(hip, -72);
    var ankle = end ? at(hip, 64, 125) : [84, 128];
    d.line([[128, 2], [128, 138]], 6, d.steel);
    d.line([[116, 58], [128, 58]], 4, d.steel);
    d.dot([122, 132], 4, d.steel);
    d.line([[122, 132], ankle], 2, d.steel);
    f.leg(hip, [80, 134], [94, 136], false);
    f.spine(hip, shoulder);
    f.leg(hip, ankle, end ? [ankle[0] + 8, ankle[1] + 10] : [ankle[0] + 13, ankle[1] + 3], true);
    f.arm(shoulder, [116, 58]);
  },
  'Prenda a caneleira no tornozelo, segure o apoio e incline um pouco o tronco à frente.',
  'Leve a perna para trás, com o joelho quase estendido, até contrair o glúteo sem arquear a lombar.',
  'Volte a perna devagar, mantendo o cabo tensionado.');

  teach('gluteo-quatro-apoios', function (d, end) {
    var hip = [58, 99], shoulder = [97, 93];
    var knee = end ? at(hip, 33, 171) : [59, 131], ankle = end ? at(knee, 33, -90) : [26, 131];
    d.leg(hip, [58, 132], [25, 133], [13, 135], false);
    d.body(at(shoulder, 18, -15), shoulder, hip);
    d.arm(shoulder, [96, 114], [97, 135]);
    d.leg(hip, knee, ankle, end ? [ankle[0] - 12, ankle[1]] : [14, 133], true);
  },
  'Apoie mãos e joelhos no chão, com as mãos sob os ombros e os joelhos sob o quadril.',
  'Eleve uma perna com o joelho dobrado e a sola para cima, até a coxa alinhar com o tronco.',
  'Desça a perna devagar, sem girar o quadril nem arquear a lombar.');

  teach('panturrilha-sentado', function (d, end) {
    // The ball of the foot stays on the block; lifting the heel raises the knee and the pad.
    var f = rig(d), hip = [45, 94], shoulder = f.shoulder(hip, -90), toe = [92, 124];
    var ankle = end ? at(toe, 14, -145) : [78, 127];
    d.bench([18, 104], [52, 104]);
    d.line([[86, 130], [108, 130]], 6, d.steel);
    f.spine(hip, shoulder);
    var knee = f.leg(hip, ankle, toe, true);
    d.line([[knee[0] - 14, knee[1] - 9], [knee[0] + 4, knee[1] - 9]], 7, d.steel);
    f.arm(shoulder, [knee[0] - 8, knee[1] - 14]);
  },
  'Sente-se com a frente dos pés na plataforma e a almofada firme sobre as coxas, perto dos joelhos.',
  'Eleve os calcanhares o máximo que conseguir, sem tirar a frente dos pés do apoio.',
  'Baixe os calcanhares devagar até alongar a panturrilha, sem quicar.');

  teach('panturrilha-smith', function (d, end) {
    var f = rig(d), rise = end ? 8 : 0, hip = [70, 70 - rise], shoulder = f.shoulder(hip, -90);
    rail(d, 64);
    f.spine(hip, shoulder);
    f.leg(hip, [72 + rise / 4, 134 - rise], [86, 136], true);
    carryBar(d, shoulder, -90);
  },
  'Apoie a barra do smith na parte alta das costas, com os pés sob a barra e a frente dos pés bem apoiada.',
  'Eleve os calcanhares sem dobrar os joelhos, empurrando a barra para cima.',
  'Baixe os calcanhares com controle, sem quicar.');

  teach('caminhada-lateral-elastico', function (d, end) {
    var c = end ? 88 : 75;
    front(d, [c, 31], [c, 49], [c, 85]);
    d.leg([c - 6, 85], end ? [70, 109] : [64, 109], [63, 134], [55, 136], false);
    d.leg([c + 6, 85], end ? [104, 109] : [86, 109], end ? [113, 134] : [87, 134], end ? [121, 136] : [95, 136], true);
    d.line(end ? [[70, 124], [105, 124]] : [[68, 124], [82, 124]], 3, d.steel);
    [-1, 1].forEach(function (side) {
      d.arm([c + side * 12, 49], [c + side * 25, 64], [c + side * 10, 80]);
    });
  },
  'Prenda o elástico em volta das pernas e fique em semiagachamento, com os pés na largura do quadril.',
  'Dê um passo para o lado mantendo o elástico esticado e os joelhos na direção dos pés.',
  'Traga a outra perna sem juntar os pés e repita para o mesmo lado.');

  // Standing beside a low pulley, seen from the front. The cuff is on the leg that moves.
  function cableHip(d, end, abduct) {
    d.line([[140, 2], [140, 138]], 6, d.steel);
    d.line([[124, 50], [140, 50]], 4, d.steel);
    d.dot([135, 132], 4, d.steel);
    front(d, [70, 14], [70, 32], [70, 71]);
    var ankle, toe, knee;
    if (abduct) {
      d.leg([76, 71], [78, 103], [79, 134], [87, 136], false);
      ankle = end ? at([64, 71], 64, 120) : [70, 128];
      knee = end ? [48, 98.7] : [67, 101];
      toe = end ? [ankle[0] - 7, ankle[1] + 3] : [63, 130];
      d.line([[135, 132], ankle], 2, d.steel);
      d.leg([64, 71], knee, ankle, toe, true);
    } else {
      d.leg([64, 71], [62, 103], [61, 134], [53, 136], false);
      ankle = end ? [64, 128] : at([76, 71], 64, 60);
      knee = end ? [71, 101] : [92, 98.7];
      toe = end ? [57, 130] : [ankle[0] + 7, ankle[1] + 3];
      d.line([[135, 132], ankle], 2, d.steel);
      d.leg([76, 71], knee, ankle, toe, true);
    }
    d.arm([82, 32], [103, 42], [124, 50]);
    d.arm([58, 32], [45, 47], [60, 64]);
  }
  teach('abducao-polia', function (d, end) { cableHip(d, end, true); },
    'De lado para a polia baixa, prenda a caneleira no tornozelo mais distante e segure o apoio.',
    'Afaste a perna para o lado, com o joelho estendido e o tronco ereto.',
    'Volte a perna devagar, sem deixar a carga bater.');
  teach('aducao-polia', function (d, end) { cableHip(d, end, false); },
    'De lado para a polia baixa, prenda a caneleira no tornozelo mais próximo e segure o apoio.',
    'Leve a perna para dentro, cruzando à frente da perna de apoio, com o tronco ereto.',
    'Volte a perna devagar até o lado da polia.');

  teach('pull-through-polia', function (d, end) {
    // Facing away from the pulley: the rope runs from behind, between the legs, to the hands.
    var f = rig(d), hip = end ? [66, 70] : [40, 80], shoulder = f.shoulder(hip, end ? -90 : -18);
    var hand = end ? [74, 72] : [66, 108];
    d.line([[8, 96], [8, 138]], 6, d.steel);
    d.dot([14, 132], 4, d.steel);
    d.line([[14, 132], hand], 2, d.steel);
    f.spine(hip, shoulder);
    f.leg(hip, [70, 134], [84, 136], true);
    f.arm(shoulder, hand);
  },
  'De costas para a polia baixa, segure a corda entre as pernas e leve o quadril para trás, com a coluna neutra.',
  'Estenda o quadril até ficar em pé, contraindo os glúteos, sem puxar com os braços.',
  'Leve o quadril para trás devagar, deixando a corda voltar entre as pernas.');

  teach('elevacao-de-tibial', function (d, end) {
    var f = rig(d), hip = [30, 74], shoulder = f.shoulder(hip, -95), ankle = [56, 134];
    d.line([[14, -2], [14, 138]], 6, d.steel);
    f.spine(hip, shoulder);
    f.leg(hip, ankle, end ? at(ankle, 14, -40) : [70, 136], true);
    f.arm(shoulder, [shoulder[0] + 4, shoulder[1] + 40]);
  },
  'Apoie as costas na parede e afaste os calcanhares dela, com as pernas estendidas.',
  'Eleve a ponta dos pés o máximo que conseguir, mantendo os calcanhares no chão.',
  'Baixe a ponta dos pés devagar, sem deixá-los bater no chão.');
}
