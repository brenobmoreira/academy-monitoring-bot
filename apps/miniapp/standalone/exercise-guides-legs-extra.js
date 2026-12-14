// Standalone only. Additional lower-body, glute, adductor, calf, and ballistic/olympic
// demonstrations for exercise-guides.js: original two-frame diagrams.
// Side views face right (toes toward +x) and overlay the far limbs; front/rear views center on x = 75.
// Lengths follow the standing figure there: thigh and shin 33, trunk 39, neck 18, arm 22 + 21.
function registerLegsExtraGuides(teach) {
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
    if (dist === 0) return [round(a[0]), round(a[1] + l1)];
    if (dist >= l1 + l2) return [round(a[0] + dx * l1 / dist), round(a[1] + dy * l1 / dist)];
    var along = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
    var off = side * Math.sqrt(Math.max(0, l1 * l1 - along * along));
    return [round(a[0] + (dx * along + dy * off) / dist), round(a[1] + (dy * along - dx * off) / dist)];
  }
  function rig(d, scale) {
    var k = scale || 1, f = { trunk: 39 * k };
    f.shoulder = function (hip, deg) { return at(hip, f.trunk, deg); };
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
  function front(d, head, shoulder, hip) {
    d.body(head, shoulder, hip);
    d.line([[shoulder[0] - 12, shoulder[1]], [shoulder[0] + 12, shoulder[1]]], 14, d.ink);
  }
  function kettlebell(d, p) {
    d.line([[p[0] - 4, p[1] - 4], [p[0] + 4, p[1] - 4]], 3, d.ink);
    d.dot([p[0], p[1] + 3], 7, d.ink);
    d.dot([p[0], p[1] + 3], 2.5, d.paper);
  }

  teach('agachamento-pendulo', function (d, end) {
    // Pivoted pendulum arm anchored behind the athlete; back pad swings along an arc.
    var f = rig(d), pivot = [22, 16];
    var hip = end ? [72, 102] : [60, 72], shoulder = f.shoulder(hip, end ? -112 : -118);
    var padMid = [round((hip[0] + shoulder[0]) / 2 - 10), round((hip[1] + shoulder[1]) / 2 + 2)];
    d.line([[22, 16], [22, 138]], 4, d.steel);
    d.line([pivot, padMid], 4, d.steel);
    d.dot(pivot, 5, d.steel);
    d.line([[76, 136], [118, 122]], 6, d.steel);
    d.line([[hip[0] - 9, hip[1] + 4], [shoulder[0] - 10, shoulder[1] + 1]], 8, d.steel);
    f.spine(hip, shoulder, 18);
    f.leg(hip, [90, 126], [103, 121], true);
    d.arm(shoulder, at(shoulder, 18, 70), at(shoulder, 11, -25));
    d.dot(at(shoulder, 8, -30), 5, d.steel);
  },
  'Apoie as costas no encosto e os ombros sob as almofadas, com os pés firmes na plataforma inclinada.',
  'Destrave o aparelho e desça dobrando quadris e joelhos no arco do pêndulo, mantendo as costas apoiadas.',
  'Empurre a plataforma com o pé inteiro e suba com controle, sem travar os joelhos.');

  teach('agachamento-com-salto', function (d, end) {
    var f = rig(d, 0.88);
    if (end) {
      var hip = [70, 56], shoulder = f.shoulder(hip, -90);
      f.spine(hip, shoulder);
      d.leg(hip, [71, 85], [70, 113], [78, 121], true);
      f.arm(shoulder, [84, 32], -1);
    } else {
      var hip0 = [52, 98], shoulder0 = f.shoulder(hip0, -56);
      f.spine(hip0, shoulder0);
      f.leg(hip0, [74, 134], [87, 136], true);
      f.arm(shoulder0, [42, 96], -1);
    }
  },
  'Fique em pé com os pés na largura dos ombros e agache com controle, levando os braços para trás.',
  'Empurre o chão com firmeza para saltar na vertical, estendendo quadris, joelhos e tornozelos.',
  'Aterrisse suavemente com a frente dos pés e amorteça flexionando joelhos e quadril.');

  teach('agachamento-sissy', function (d, end) {
    var f = rig(d), postX = 114;
    d.line([[postX, 10], [postX, 138]], 5, d.steel);
    if (end) {
      // Heels lifted, knees driven forward, hips kept extended in line with trunk.
      var toe = [90, 136], ankle = [79, 128], knee = [100, 104];
      var hip = at(knee, 33, -142), shoulder = at(hip, 39, -142);
      f.spine(hip, shoulder, 18);
      d.leg(hip, knee, ankle, toe, true);
      f.arm(shoulder, [postX - 2, 74], 1);
    } else {
      var hip0 = [72, 70], shoulder0 = f.shoulder(hip0, -90);
      f.spine(hip0, shoulder0);
      f.leg(hip0, [74, 133], [88, 136], true);
      f.arm(shoulder0, [postX - 2, 46], -1);
    }
  },
  'Fique em pé ao lado de um apoio firme, segure-o com uma mão e mantenha os pés na largura do quadril.',
  'Eleve os calcanhares, projete os joelhos à frente e incline o tronco para trás mantendo o quadril alinhado, só até onde houver controle e conforto.',
  'Empurre pela frente dos pés e volte à posição inicial devagar; se for iniciante, aprenda com orientação e amplitude reduzida.');

  teach('agachamento-pistol', function (d, end) {
    var f = rig(d), hip = end ? [48, 108] : [60, 72];
    var shoulder = f.shoulder(hip, end ? -52 : -88);
    var freeAnkle = end ? [112, 114] : [102, 118];
    var freeKnee = end ? [80, 111] : [82, 95];
    d.leg(hip, freeKnee, freeAnkle, [freeAnkle[0] + 6, freeAnkle[1] - 11], false);
    f.spine(hip, shoulder);
    f.leg(hip, [62, 134], [76, 136], true);
    f.arm(shoulder, [shoulder[0] + 40, shoulder[1] + 4], -1);
  },
  'Fique em pé sobre uma perna, estenda a outra à frente sem tocar o chão e leve os braços para equilibrar.',
  'Flexione quadril e joelho da perna de apoio e desça devagar até onde mantiver o calcanhar firme e o controle.',
  'Empurre o chão com o pé de apoio para subir; domine primeiro versões assistidas em apoio ou com acompanhamento.');

  teach('agachamento-isometrico', function (d, end) {
    var f = rig(d), wallX = 26;
    d.line([[wallX, 2], [wallX, 138]], 6, d.steel);
    var hip = end ? [36, 100] : [36, 76];
    var shoulder = f.shoulder(hip, -90);
    f.spine(hip, shoulder);
    f.leg(hip, [69, 134], [83, 136], true);
    f.arm(shoulder, end ? [68, 72] : [42, 98], -1);
  },
  'Apoie as costas na parede e dê um passo à frente com os pés na largura dos ombros.',
  'Deslize o tronco para baixo até as coxas ficarem próximas da horizontal, mantendo costas e lombar apoiadas.',
  'Sustente a posição respirando de forma contínua pelo tempo previsto e suba devagar ao encerrar.');

  teach('leg-press-unilateral', function (d, end) {
    var hip = [58, 105];
    d.line([[11, 81], [50, 116], [78, 116]], 7, d.steel);
    d.body([20, 67], [32, 78], hip);
    // Resting leg parked down off the sled.
    d.leg(hip, [84, 109], [86, 134], [99, 136], false);
    d.arm([32, 78], [33, 99], [48, 112]);
    var knee = end ? [78, 75] : [49, 73];
    var ankle = end ? [105, 55] : [82, 77];
    d.leg(hip, knee, ankle, [ankle[0] - 10, ankle[1] - 12], true);
    var x = ankle[0] + 6, y0 = ankle[1] - 6;
    d.line([[x - 22, y0 - 22], [x + 15, y0 + 15]], 6, d.steel);
  },
  'Apoie costas e quadril no encosto, posicione apenas um pé na plataforma e deixe a outra perna apoiada fora do trajeto.',
  'Empurre a plataforma com o pé de apoio na direção do joelho, sem travar a articulação nem girar o quadril.',
  'Flexione o joelho devagar para retornar, parando antes que o quadril saia do encosto.');

  teach('cadeira-extensora-unilateral', function (d, end) {
    var hip = [46, 100];
    d.bench([28, 111], [74, 111]);
    d.line([[34, 60], [34, 108]], 6, d.steel);
    d.body([46, 43], [46, 61], hip);
    // Resting leg remains bent down.
    d.leg(hip, [80, 100], [80, 134], [94, 136], false);
    var ankle = end ? [113, 100] : [82, 134];
    d.leg(hip, [80, 100], ankle, end ? [115, 87] : [96, 136], true);
    d.arm([46, 61], [45, 82], [53, 103]);
    d.dot(end ? [105, 91] : [91, 127], 7, d.steel);
  },
  'Sente-se com as costas no encosto, alinhe o joelho ao eixo e posicione uma perna sob o rolo, deixando a outra relaxada.',
  'Estenda apenas o joelho da perna ativa com controle, mantendo o quadril firme no assento.',
  'Volte devagar à posição inicial, sem deixar as placas baterem, e repita do outro lado.');

  teach('thruster', function (d, end) {
    // Slightly smaller scale so the overhead bar fits cleanly inside the frame.
    var f = rig(d, 0.84);
    var hip = end ? [68, 78] : [52, 106];
    var shoulder = f.shoulder(hip, end ? -90 : -72);
    f.spine(hip, shoulder);
    f.leg(hip, [70, 134], [83, 136], true);
    if (end) {
      var barTop = [shoulder[0], round(shoulder[1] - 35)];
      f.arm(shoulder, barTop, -1);
      d.weight(barTop);
    } else {
      var barRack = [shoulder[0] + 7, shoulder[1] - 3];
      d.arm(shoulder, [shoulder[0] + 18, shoulder[1] + 4], barRack);
      d.weight(barRack);
    }
  },
  'Apoie a barra na frente dos ombros com os cotovelos altos e agache mantendo os pés inteiros no chão.',
  'Suba do agachamento estendendo quadris e joelhos e use a continuidade do movimento para empurrar a barra acima da cabeça.',
  'Desça a barra com controle de volta aos ombros antes de iniciar a próxima repetição, sem arquear a lombar.');

  teach('wall-ball', function (d, end) {
    var f = rig(d, 0.88), wallX = 138;
    d.line([[wallX, -2], [wallX, 138]], 5, d.steel);
    if (end) {
      var hip = [64, 74], shoulder = f.shoulder(hip, -88);
      f.spine(hip, shoulder);
      f.leg(hip, [66, 134], [79, 136], true);
      f.arm(shoulder, [92, 16], -1);
      d.dot([118, 12], 10, d.steel);
      d.dot([118, 12], 4, d.paper);
    } else {
      var hip0 = [50, 104], shoulder0 = f.shoulder(hip0, -68);
      f.spine(hip0, shoulder0);
      f.leg(hip0, [66, 134], [79, 136], true);
      var hold = [shoulder0[0] + 16, shoulder0[1] + 8];
      f.arm(shoulder0, hold, -1);
      d.dot([hold[0] + 6, hold[1]], 10, d.steel);
      d.dot([hold[0] + 6, hold[1]], 4, d.paper);
    }
  },
  'Fique de frente para a parede a cerca de um braço de distância, segurando a bola na altura do peito.',
  'Agache com o tronco firme e, ao subir, estenda pernas e braços para lançar a bola em direção ao alvo na parede.',
  'Receba a bola com as mãos à frente do peito e acompanhe a descida já amortecendo no próximo agachamento.');

  teach('empurrar-treno', function (d, end) {
    var shift = end ? 12 : 0;
    var f = rig(d, 0.92), sledX = 94 + shift;
    // Sled base and push poles.
    d.line([[sledX - 4, 136], [sledX + 30, 136]], 6, d.steel);
    d.line([[sledX + 2, 136], [sledX + 2, 76]], 5, d.steel);
    d.line([[sledX + 22, 136], [sledX + 22, 86]], 5, d.steel);
    var hip = [46 + shift, 88], shoulder = f.shoulder(hip, -26);
    var backAnkle = end ? [20 + shift, 132] : [26 + shift, 134];
    var frontAnkle = end ? [64 + shift, 134] : [56 + shift, 134];
    f.leg(hip, backAnkle, [backAnkle[0] + 10, 136], false);
    f.spine(hip, shoulder, 10);
    f.leg(hip, frontAnkle, [frontAnkle[0] + 12, 136], true);
    f.arm(shoulder, [sledX + 1, 86], -1);
  },
  'Segure as hastes do trenó, incline o tronco à frente com a coluna neutra e firme os braços.',
  'Empurre o chão alternando passadas fortes, mantendo o quadril estável e o tronco alinhado.',
  'Mantenha passos curtos e contínuos até completar a distância, freando com controle ao parar.');

  teach('levantamento-terra-hexagonal', function (d, end) {
    var f = rig(d), hip = end ? [68, 70] : [52, 96];
    var shoulder = f.shoulder(hip, end ? -90 : -62);
    var hand = end ? [68, 74] : [70, 118];
    // Hex bar frame spanning around the athlete.
    d.line([[hand[0] - 24, hand[1] + 2], [hand[0] + 24, hand[1] + 2]], 4, d.steel);
    f.spine(hip, shoulder);
    f.leg(hip, [68, 134], [82, 136], true);
    d.arm(shoulder, joint(shoulder, hand, 23, 22, -1), hand);
    d.dot(hand, 16, d.steel);
    d.weight(hand);
  },
  'Posicione-se no centro da barra hexagonal, flexione joelhos e quadril e segure as alças laterais com a coluna neutra.',
  'Empurre o chão com os pés inteiros e estenda joelhos e quadril juntos até ficar em pé, mantendo os braços estendidos.',
  'Leve o quadril para trás e dobre os joelhos para devolver a barra ao chão com controle.');

  teach('burpee', function (d, end) {
    if (end) {
      var f = rig(d, 0.84), hip = [72, 60], shoulder = f.shoulder(hip, -90);
      f.spine(hip, shoulder);
      d.leg(hip, [72, 88], [72, 115], [80, 123], true);
      f.arm(shoulder, [76, 3], -1);
    } else {
      // High plank on the floor.
      var shoulder0 = [104, 98], hip0 = [68, 112];
      d.body([121, 92], shoulder0, hip0);
      d.leg(hip0, [44, 123], [22, 133], [22, 136], true);
      d.arm(shoulder0, [104, 117], [104, 135]);
    }
  },
  'A partir da posição em pé, agache, apoie as mãos no chão e leve os pés para trás até a prancha alta.',
  'Mantenha o tronco firme na prancha, traga os pés de volta perto das mãos e suba para ficar em pé.',
  'Se houver preparo e controle, finalize com um pequeno salto vertical e aterrisse suavemente antes de repetir.');

  teach('flexora-em-pe', function (d, end) {
    var f = rig(d), hip = [66, 70], shoulder = f.shoulder(hip, -74);
    // Front support pad and frame.
    d.line([[110, 24], [110, 138]], 5, d.steel);
    d.line([[92, 56], [110, 56]], 6, d.steel);
    d.line([[82, 86], [98, 86]], 8, d.steel);
    // Standing leg.
    f.leg(hip, [70, 134], [84, 136], false);
    f.spine(hip, shoulder);
    var knee = [74, 102];
    var ankle = end ? [41, 100] : [64, 132];
    d.leg(hip, knee, ankle, end ? [36, 112] : [77, 135], true);
    d.dot(end ? [44, 91] : [55, 126], 6, d.steel);
    f.arm(shoulder, [106, 54], -1);
  },
  'Apoie o tronco e as coxas nos encostos da máquina, alinhe o joelho ao eixo e posicione o rolo atrás do tornozelo.',
  'Dobre o joelho da perna ativa levando o calcanhar em direção ao glúteo, sem arquear a lombar.',
  'Estenda a perna devagar até o início e repita do outro lado.');

  teach('flexora-na-bola', function (d, end) {
    var shoulder = [32, 130];
    var hip = end ? at(shoulder, 39, -24) : at(shoulder, 39, -16);
    var ballX = end ? 98 : 122;
    d.dot([ballX, 117], 21, d.steel);
    d.dot([ballX, 117], 15, d.paper);
    d.body([14, 130], shoulder, hip);
    var ankle = [ballX, 95];
    // The knee rises above the hip and heel as the ball rolls toward the body.
    var knee = end ? joint(hip, ankle, 33, 33, 1) : [round((hip[0] + ankle[0]) / 2), 107];
    d.leg(hip, knee, ankle, [ankle[0] + 9, ankle[1] - 8], true);
    d.arm(shoulder, [52, 134], [70, 135]);
  },
  'Deite de costas com os braços apoiados no chão e coloque os calcanhares sobre a bola suíça, com as pernas estendidas.',
  'Eleve o quadril e dobre os joelhos para puxar a bola em direção aos glúteos, mantendo o quadril alto.',
  'Estenda os joelhos devagar para empurrar a bola de volta, sem deixar o quadril cair.');

  teach('stiff-unilateral', function (d, end) {
    var f = rig(d), hip = end ? [74, 72] : [68, 70];
    var shoulder = f.shoulder(hip, end ? -6 : -90);
    // Trailing leg extends behind in line with the torso.
    var trailAnkle = end ? at(hip, 58, 176) : [54, 130];
    var trailKnee = end ? at(hip, 29, 176) : [60, 102];
    d.leg(hip, trailKnee, trailAnkle, end ? [trailAnkle[0] - 4, trailAnkle[1] + 11] : [66, 134], false);
    f.spine(hip, shoulder);
    f.leg(hip, [72, 134], [86, 136], true);
    var hand = end ? [shoulder[0], shoulder[1] + 41] : [78, 74];
    f.arm(shoulder, hand);
    d.weight(hand);
  },
  'Fique em pé sobre uma perna, com o joelho levemente flexionado, segurando o halter à frente da coxa.',
  'Leve o quadril para trás e incline o tronco com a coluna neutra enquanto a perna livre se estende atrás em linha com o corpo.',
  'Empurre o chão com o pé de apoio e estenda o quadril para voltar em pé, mantendo o quadril nivelado.');

  teach('flexao-nordica', function (d, end) {
    var f = rig(d), knee = [54, 134], ankle = [21, 134];
    // Ankle anchor roller behind the feet.
    d.line([[10, 138], [68, 138]], 4, d.steel);
    d.dot([20, 126], 6, d.steel);
    var tilt = end ? -36 : -90;
    var hip = at(knee, 33, tilt), shoulder = at(hip, 39, tilt);
    f.spine(hip, shoulder);
    d.leg(hip, knee, ankle, [14, 136], true);
    var hand = end ? [shoulder[0] + 24, shoulder[1] + 26] : [shoulder[0] + 14, shoulder[1] + 16];
    f.arm(shoulder, hand, -1);
  },
  'Ajoelhe-se sobre um apoio macio com os tornozelos bem firmes no suporte e mantenha tronco e quadril alinhados.',
  'Incline o corpo para a frente o mais devagar que conseguir, segurando a descida com a parte de trás das coxas e mantendo as mãos prontas à frente.',
  'Apoie as mãos no chão ao perder o controle e use leve ajuda dos braços para voltar; progrida aos poucos e prefira aprendizado acompanhado.');

  teach('swing-kettlebell', function (d, end) {
    var f = rig(d), hip = end ? [68, 70] : [44, 82];
    var shoulder = f.shoulder(hip, end ? -90 : -24);
    f.spine(hip, shoulder);
    f.leg(hip, [68, 134], [82, 136], true);
    var hand = end ? [110, 38] : [64, 108];
    f.arm(shoulder, hand, -1);
    kettlebell(d, end ? [118, 38] : [58, 114]);
  },
  'Com os pés um pouco além da largura dos ombros, leve o quadril para trás e segure o kettlebell entre as pernas com a coluna neutra.',
  'Estenda o quadril com firmeza para impulsionar o kettlebell até a altura do peito, mantendo os braços estendidos.',
  'Deixe o kettlebell descer guiado pelos braços e absorva o movimento levando o quadril para trás, sem hiperextender a lombar.');

  teach('power-clean', function (d, end) {
    var f = rig(d);
    if (end) {
      // Front-rack catch in a controlled quarter squat.
      var hip = [58, 86], shoulder = f.shoulder(hip, -76);
      var bar = [shoulder[0] + 8, shoulder[1] - 2];
      f.spine(hip, shoulder);
      f.leg(hip, [70, 134], [84, 136], true);
      d.arm(shoulder, [shoulder[0] + 22, shoulder[1] + 3], bar);
      d.dot(bar, 14, d.steel);
      d.weight(bar);
    } else {
      // Pull setup from floor height.
      var shoulder0 = [80, 77], hip0 = at(shoulder0, 39, 149), hand0 = [76, 123];
      f.spine(hip0, shoulder0);
      f.leg(hip0, [68, 134], [82, 136], true);
      d.arm(shoulder0, joint(shoulder0, hand0, 24, 23, -1), hand0);
      d.dot(hand0, 14, d.steel);
      d.weight(hand0);
    }
  },
  'Com carga leve ou apenas a barra, posicione-a sobre o meio dos pés, coluna neutra e braços estendidos; aprenda este levantamento com acompanhamento técnico.',
  'Estenda pernas e quadril de forma coordenada mantendo a barra perto do corpo e receba-a na frente dos ombros com os cotovelos altos em leve flexão de joelhos.',
  'Fique em pé com controle para finalizar e abaixe a barra com segurança até o início, evitando cargas acima do seu domínio técnico.');

  teach('arranco', function (d, end) {
    // Smaller scale so the overhead receiving position fits inside the frame.
    var f = rig(d, 0.84);
    if (end) {
      var hip = [60, 92], shoulder = f.shoulder(hip, -76);
      var barTop = [shoulder[0] - 2, round(shoulder[1] - 35)];
      f.spine(hip, shoulder);
      f.leg(hip, [70, 134], [83, 136], true);
      f.arm(shoulder, barTop, -1);
      d.dot(barTop, 12, d.steel);
      d.weight(barTop);
    } else {
      var shoulder0 = [82, 86], hip0 = at(shoulder0, 33, 152), hand0 = [76, 124];
      f.spine(hip0, shoulder0);
      f.leg(hip0, [68, 134], [81, 136], true);
      d.arm(shoulder0, joint(shoulder0, hand0, 20, 19, -1), hand0);
      d.dot(hand0, 13, d.steel);
      d.weight(hand0);
    }
  },
  'Por ser um levantamento olímpico técnico, pratique com acompanhamento e carga leve: segure a barra com pegada ampla, coluna neutra e olhar à frente.',
  'Estenda pernas e quadril mantendo a barra próxima ao corpo e receba-a diretamente acima da cabeça com os braços firmes e joelhos levemente dobrados.',
  'Estabilize o tronco antes de ficar em pé e retorne a barra ao chão com controle, sem forçar carga sem domínio completo.');

  teach('cadeira-flexora-unilateral', function (d, end) {
    var hip = [46, 100];
    d.bench([28, 111], [74, 111]);
    d.line([[34, 60], [34, 108]], 6, d.steel);
    d.body([46, 43], [46, 61], hip);
    // Resting leg stays bent out of the way.
    d.leg(hip, [80, 100], [82, 134], [96, 136], false);
    var ankle = end ? [78, 134] : [113, 100];
    d.leg(hip, [80, 100], ankle, end ? [92, 136] : [115, 87], true);
    d.arm([46, 61], [45, 82], [53, 103]);
    d.dot(end ? [69, 127] : [105, 109], 7, d.steel);
  },
  'Sente-se com as costas no encosto, alinhe o joelho ao eixo e apoie apenas uma perna sobre o rolo, deixando a outra relaxada.',
  'Dobre o joelho da perna ativa levando o rolo para baixo e para trás, sem tirar o quadril do assento.',
  'Deixe o rolo subir devagar até o início e repita o movimento com a outra perna.');

  teach('mesa-flexora-unilateral', function (d, end) {
    d.bench([24, 98], [92, 98]);
    d.body([16, 84], [34, 87], [70, 87]);
    d.arm([34, 87], [25, 106], [10, 116]);
    // Resting leg remains extended on the bench.
    d.leg([70, 87], [102, 89], [135, 89], [137, 101], false);
    var ankle = end ? [102, 52] : [135, 87];
    d.leg([70, 87], [102, 87], ankle, end ? [113, 50] : [137, 99], true);
    d.dot(end ? [110, 60] : [128, 79], 7, d.steel);
  },
  'Deite de bruços com os joelhos alinhados ao eixo e posicione apenas um tornozelo sob o rolo, mantendo a outra perna apoiada.',
  'Dobre o joelho da perna ativa aproximando o calcanhar do glúteo, sem levantar o quadril da mesa.',
  'Estenda a perna devagar até o início e repita do outro lado.');

  teach('levantamento-terra-sumo', function (d, end) {
    // Front view clearly shows wide sumo stance and hands gripping inside the knees.
    var y = end ? 32 : 56, hipY = y + 39, barY = end ? 78 : 114;
    front(d, [75, y - 18], [75, y], [75, hipY]);
    [-1, 1].forEach(function (side) {
      function x(dx) { return 75 + side * dx; }
      d.leg([x(7), hipY], end ? [x(22), hipY + 32] : [x(35), hipY + 9], [x(33), 134], [x(42), 136], true);
      d.arm([x(12), y], [x(11), round((y + barY) / 2)], [x(10), barY]);
    });
    d.line([[22, barY], [128, barY]], 4, d.steel);
    d.dot([22, barY], 14, d.steel);
    d.weight([22, barY]);
    d.dot([128, barY], 14, d.steel);
    d.weight([128, barY]);
  },
  'Afaste bem os pés com as pontas para fora, dobre joelhos e quadril e segure a barra por dentro dos joelhos com a coluna neutra.',
  'Empurre o chão afastando os joelhos na direção dos pés e estenda quadril e joelhos até ficar em pé.',
  'Leve o quadril para trás e desça a barra rente às pernas até o chão com controle.');

  teach('elevacao-pelvica-unilateral', function (d, end) {
    var f = rig(d), shoulder = [36, 96], hip = at(shoulder, 39, end ? 0 : 48);
    d.bench([6, 104], [32, 104]);
    d.body(at(shoulder, 18, end ? -160 : -130), shoulder, hip);
    // Elevated non-working leg bent in the air.
    var freeKnee = [hip[0] + 22, hip[1] - 24];
    d.leg(hip, freeKnee, [freeKnee[0] + 24, freeKnee[1] + 6], [freeKnee[0] + 28, freeKnee[1] - 5], false);
    f.leg(hip, [106, 134], [120, 136], true);
    f.arm(shoulder, [hip[0] - 4, hip[1] + 2], -1);
  },
  'Apoie a parte alta das costas na borda do banco, firme um pé no chão e mantenha a outra perna elevada sem tocar o solo.',
  'Empurre o chão pelo calcanhar de apoio e eleve o quadril até alinhar tronco e coxa, mantendo a pelve nivelada.',
  'Desça o quadril devagar com controle e repita o movimento com a outra perna.');

  teach('gluteo-maquina', function (d, end) {
    var f = rig(d), hip = [66, 78], shoulder = f.shoulder(hip, -46);
    // Machine frame with forearm pad in front and rear kickback pedal.
    d.line([[114, 48], [114, 138]], 5, d.steel);
    d.line([[98, 60], [118, 60]], 6, d.steel);
    f.leg(hip, [70, 134], [84, 136], false);
    f.spine(hip, shoulder, 12);
    var ankle = end ? at(hip, 60, 150) : [58, 124];
    var knee = end ? at(hip, 30, 150) : [84, 104];
    d.leg(hip, knee, ankle, end ? [ankle[0] - 4, ankle[1] + 12] : [70, 128], true);
    d.line([[ankle[0] - 5, ankle[1] - 10], [ankle[0] - 5, ankle[1] + 10]], 6, d.steel);
    f.arm(shoulder, [108, 56], -1);
  },
  'Apoie o tronco e as mãos nos suportes do aparelho, firme a perna de base e posicione o outro pé na plataforma móvel.',
  'Empurre a plataforma para trás estendendo o quadril e contraindo o glúteo, sem arquear a lombar.',
  'Retorne devagar controlando a carga até a posição inicial e troque de lado.');

  teach('ostra', function (d, end) {
    // Side-lying clamshell with miniband above the knees; feet stay stacked together.
    var shoulder = [36, 118], hip = [74, 120], ankle = [76, 134], toe = [88, 136];
    d.body([18, 118], shoulder, hip);
    d.arm(shoulder, [22, 128], [14, 126]);
    // Bottom leg rests on the floor.
    d.leg(hip, [106, 129], ankle, toe, false);
    // Top leg opens upward like a clamshell.
    var topKnee = end ? [100, 96] : [106, 125];
    d.leg(hip, topKnee, ankle, toe, true);
    d.line(end ? [[98, 102], [102, 126]] : [[98, 121], [100, 131]], 3, d.steel);
  },
  'Deite de lado com o elástico acima dos joelhos, pernas dobradas e pés juntos.',
  'Abra o joelho de cima mantendo os pés encostados, sem deixar o quadril girar para trás.',
  'Desça o joelho devagar resistindo ao elástico e repita do outro lado.');

  teach('abducao-quatro-apoios', function (d, end) {
    // Three-quarter view. The far hand and knee remain on the ground.
    d.line([[34, 83], [32, 103], [32, 122], [24, 122]], 7, d.steel);
    d.line([[74, 84], [73, 120], [104, 121], [115, 121]], 10, d.steel);
    d.body([22, 82], [42, 87], [80, 92]);
    d.arm([46, 91], [46, 112], [45, 135]);
    d.line([[45, 135], [34, 135]], 6, d.ink);
    if (end) {
      d.line([[86, 119], [99, 101]], 2, d.steel);
      d.line([[91, 103], [99, 101], [99, 109]], 2, d.steel);
      d.leg([81, 94], [105, 76], [130, 91], [139, 95], true);
    } else {
      d.leg([81, 94], [83, 132], [114, 134], [125, 134], true);
    }
  },
  'Apoie mãos e joelhos no chão, com as mãos sob os ombros, joelhos sob o quadril e coluna neutra.',
  'Com o joelho dobrado, eleve uma perna para o lado até onde controlar sem inclinar o tronco.',
  'Retorne o joelho devagar em direção ao chão e repita do outro lado.');

  teach('prancha-copenhagen', function (d, end) {
    d.bench([100, 102], [136, 102]);
    var t = Number(end);
    var shoulder = [36, 106 - 4 * t];
    var hip = [70 + 2 * t, 126 - 26 * t];
    d.body([18, 108 - 6 * t], shoulder, hip);
    d.arm(shoulder, [34, 134], [52, 134]);
    // Bottom leg hovers under the bench in the hold, rests on the floor in setup.
    d.leg(hip, [94 - 2 * t, 133 - 15 * t], [122 - 6 * t, 134 - 14 * t], [124 - 6 * t, 124 - 14 * t], false);
    // Top adductor leg presses down onto the bench.
    d.leg(hip, [96, 112 - 14 * t], [120, 96], [122, 86], true);
  },
  'Deite de lado com o antebraço apoiado sob o ombro e a perna de cima apoiada sobre um banco firme.',
  'Eleve o quadril até alinhar ombros, quadril e perna de cima, suspendendo a perna de baixo sem girar o tronco.',
  'Sustente com controle pelo tempo previsto e desça devagar; se necessário, apoie o joelho no banco para reduzir a alavanca.');

  teach('panturrilha-leg-press', function (d, end) {
    var hip = [54, 105];
    d.line([[11, 81], [48, 116], [76, 116]], 7, d.steel);
    d.body([20, 67], [32, 78], hip);
    d.arm([32, 78], [33, 99], [46, 112]);
    // Knees remain nearly straight; only ankle plantarflexion moves the sled.
    var knee = [80, 82], ankle = end ? [107, 61] : [103, 64];
    var toe = end ? [112, 48] : [96, 52];
    d.leg(hip, knee, ankle, toe, true);
    var px = toe[0] + 6, py = toe[1] - 2;
    d.line([[px - 14, py - 18], [px + 14, py + 18]], 6, d.steel);
  },
  'Sente-se no leg press, estenda quase totalmente as pernas sem travar os joelhos e apoie apenas a frente dos pés na borda inferior da plataforma.',
  'Empurre a plataforma estendendo os tornozelos ao máximo, mantendo os joelhos estáveis.',
  'Flexione os tornozelos devagar até alongar a panturrilha, sem quicar nem perder o apoio dos pés.');

  teach('panturrilha-unilateral-halter', function (d, end) {
    var f = rig(d, 0.88), rise = end ? 9 : 0;
    // Raised step block and balance rail.
    d.line([[60, 128], [94, 128]], 6, d.steel);
    d.line([[64, 128], [64, 138]], 4, d.steel);
    d.line([[90, 128], [90, 138]], 4, d.steel);
    d.line([[112, 16], [112, 138]], 4, d.steel);
    var hip = [68, 70 - rise], shoulder = f.shoulder(hip, -90);
    // Free leg bent behind.
    d.leg(hip, [66, 98 - rise], [48, 114 - rise], [42, 122 - rise], false);
    f.spine(hip, shoulder);
    var ankle = [68, 126 - rise], toe = [82, 124];
    f.leg(hip, ankle, toe, true);
    f.hang(shoulder);
  },
  'Apoie a frente de um pé em um degrau firme, deixe a outra perna suspensa, segure o halter de um lado e apoie a outra mão para equilíbrio.',
  'Eleve o calcanhar ao máximo sem dobrar o joelho nem girar o tornozelo.',
  'Desça o calcanhar devagar até alongar a panturrilha, sem quicar, e repita do outro lado.');

  teach('panturrilha-burrinho', function (d, end) {
    var f = rig(d), rise = end ? 9 : 0;
    // Foot block on the left, forearm pad on the right, and hip pad above the pelvis.
    d.line([[38, 129], [66, 129]], 6, d.steel);
    d.line([[112, 72], [112, 138]], 5, d.steel);
    d.line([[96, 72], [122, 72]], 6, d.steel);
    var hip = [46, 68 - rise], shoulder = f.shoulder(hip, 0);
    // Machine lever pad resting on the pelvis.
    d.line([[36, hip[1] - 11], [56, hip[1] - 11]], 7, d.steel);
    d.line([[20, hip[1] - 11], [36, hip[1] - 11]], 4, d.steel);
    f.spine(hip, shoulder, 10);
    var ankle = [46, 127 - rise], toe = [60, 125];
    f.leg(hip, ankle, toe, true);
    d.arm(shoulder, [98, 70], [116, 70]);
  },
  'Apoie a frente dos pés no degrau, incline o tronco à frente com os antebraços no suporte e posicione a almofada sobre o quadril.',
  'Eleve os calcanhares ao máximo mantendo os joelhos estendidos e o tronco estável.',
  'Baixe os calcanhares com controle até sentir o alongamento, sem quicar.');

  teach('panturrilha-no-hack', function (d, end) {
    var f = rig(d), shift = end ? 7 : 0;
    // Hack sled moves slightly up the 60-degree rail purely by ankle extension.
    var hip = [round(64 - shift * 0.5), round(72 - shift * 0.87)];
    var shoulder = f.shoulder(hip, -120);
    d.line([[71, 125], [20, 37]], 3, d.steel);
    d.line([[78, 135], [112, 129]], 5, d.steel);
    d.line([[hip[0] - 8.7, hip[1] + 5], [shoulder[0] - 11.7, shoulder[1]]], 8, d.steel);
    f.spine(hip, shoulder, 20);
    var ankle = [round(84 - shift * 0.5), round(130 - shift * 0.87)];
    var toe = [97, 127];
    f.leg(hip, ankle, toe, true);
    d.arm(shoulder, at(shoulder, 18, 75), at(shoulder, 12, -25));
    d.dot(at(shoulder, 9, -30), 5, d.steel);
  },
  'Apoie as costas e os ombros no hack, estenda as pernas sem travar os joelhos e firme apenas a frente dos pés na borda inferior da plataforma.',
  'Eleve os calcanhares empurrando o carrinho para cima apenas pelo movimento dos tornozelos.',
  'Desça os calcanhares devagar com controle, sem quicar nem dobrar os joelhos.');
}
