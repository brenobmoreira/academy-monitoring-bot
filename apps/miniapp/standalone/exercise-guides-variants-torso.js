// Quadros estáticos para o catálogo standalone. Piso em y = 140.
function registerVariantsTorsoGuides(teach) {
  'use strict';
  var copper = 'var(--guide-copper, #bd7446)';

  function shift(p, x, y) { return [p[0] + x, p[1] + y]; }
  function mid(a, b) { return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }

  // A alça fica na linha das mãos. A base toca o piso com a pega em y = 120.
  function bell(d, p) {
    d.line([shift(p, -6, 10), shift(p, -9, 2), shift(p, -7, 0),
      shift(p, 7, 0), shift(p, 9, 2), shift(p, 6, 10)], 3, d.ink);
    d.dot(shift(p, 0, 12), 8, d.ink);
    d.dot(shift(p, 0, 12), 5, copper);
    d.line([shift(p, -4, 18), shift(p, 4, 18)], 4, d.ink);
  }

  function verticalDumbbell(d, p) {
    d.line([p, shift(p, 0, 16)], 4, d.ink);
    [0, 16].forEach(function (y) {
      d.line([shift(p, -7, y), shift(p, 7, y)], 6, d.ink);
      d.line([shift(p, -6, y), shift(p, 6, y)], 2, copper);
    });
  }

  // Vista frontal para mostrar a largura da base e as mãos por dentro ou
  // por fora dos joelhos. O tronco se encurta em projeção ao inclinar.
  function deadlift(wide, pair) {
    return function (d, end, row) {
      var hip = [75, end ? (wide ? 78 : 71) : 100];
      var shoulder = [75, end ? hip[1] - 39 : 77];
      var grip = [75, shoulder[1] + 43];
      var stance = wide ? 35 : (pair ? 10 : 17);
      var hands = pair ? 29 : 5;
      [-1, 1].forEach(function (s) {
        var ankle = [75 + s * stance, 135];
        var knee = [75 + s * (end ? (stance + 6) / 2 : stance + 2), end ? 106 : 104];
        var toe = shift(ankle, s * (wide ? 13 : pair ? 6 : 9), 1);
        d.leg(shift(hip, s * 6, 0), knee, ankle, toe);
        if (pair) {
          var x = 75 + s * hands;
          d.line([[x - 5, 132], [x + 5, 132]], 12, d.steel);
        }
      });
      d.body(shift(shoulder, 0, end ? -18 : -15), shoulder, hip, true);
      [-1, 1].forEach(function (s) {
        var start = shift(shoulder, s * 13, 0), hand = shift(grip, s * hands, 0);
        d.arm(start, mid(start, hand), hand);
        if (pair) d.weight(hand);
      });
      if (!pair) {
        if (row.equipment === 'halter') verticalDumbbell(d, grip);
        else bell(d, grip);
      }
    };
  }

  teach('levantamento-terra-halter', deadlift(false, true),
    'Coloque os halteres em apoios baixos e firmes, um de cada lado dos pés. Dobre quadris e joelhos para pegá-los com a coluna neutra.',
    'Empurre o chão e estenda quadris e joelhos juntos. Mantenha os braços estendidos e os halteres junto às pernas.',
    'Leve o quadril para trás e dobre os joelhos até os dois halteres pousarem nos apoios.');

  teach('levantamento-terra-kettlebell', deadlift(false, false),
    'Afaste os pés na largura dos ombros, com o kettlebell entre eles. Recue o quadril e dobre os joelhos para pegar a alça com as duas mãos.',
    'Com a coluna neutra, pressione o chão e fique em pé. Deixe o peso subir junto ao corpo, sem balançar.',
    'Recue o quadril e flexione os joelhos para apoiar o kettlebell de volta entre os pés.');

  teach('levantamento-terra-sumo-halter', deadlift(true, false),
    'Abra bem a base e vire os pés um pouco para fora. Dobre quadris e joelhos e segure com as duas mãos o disco superior de um halter fixo em pé.',
    'Mantenha os joelhos na direção dos pés e estenda as pernas e o quadril. O halter sobe entre as coxas.',
    'Desça com a coluna neutra até apoiar a base do halter no chão. Mantenha os dedos longe do disco de baixo.');

  teach('levantamento-terra-sumo-kettlebell', deadlift(true, false),
    'Com os pés bem afastados e voltados um pouco para fora, recue o quadril e dobre os joelhos. Pegue a alça entre as pernas com as duas mãos.',
    'Firme o abdômen e empurre o chão, alinhando os joelhos aos pés. Termine em pé, sem inclinar o tronco para trás.',
    'Dobre os quadris e os joelhos com controle e pouse o kettlebell no centro da base.');

  // A barra guiada mantém a mesma coordenada horizontal nos dois quadros.
  function romanian(d, end, row) {
    var smith = row.equipment === 'smith', single = row.slug === 'stiff-unilateral-barra';
    var hip = end ? [62, 77] : [83, 71];
    var shoulder = end ? [96, 57] : [84, 32];
    var hand = [94, end ? 101 : 75];
    if (smith) {
      d.line([[94, 10], [94, 137]], 4, d.steel);
      d.line([[84, 11], [104, 11]], 5, d.steel);
      d.line([[75, 137], [113, 137]], 5, d.steel);
      d.line([[89, 114], [99, 114]], 5, copper);
    }
    if (single) {
      d.leg(hip, end ? [34, 92] : [74, 102], end ? [10, 111] : [58, 129],
        end ? [15, 124] : [70, 133]);
    } else {
      d.leg(shift(hip, -6, -2), [76, 101], [72, 133], [85, 134]);
    }
    d.body(end ? [112, 49] : [85, 14], shoulder, hip);
    d.leg(hip, end ? [83, 102] : [86, 103], [82, 135], [98, 136]);
    if (smith) d.line([shift(hand, 0, -9), shift(hand, 0, 9)], 9, d.ink);
    d.arm(shoulder, mid(shoulder, hand), hand);
    if (smith || single) d.weight(hand);
    else bell(d, hand);
  }

  teach('terra-romeno-smith', romanian,
    'Ajuste as travas de segurança e teste o trajeto sem carga extra. Em pé, destrave a barra junto às coxas e flexione um pouco os joelhos.',
    'Leve o quadril para trás enquanto a barra desce pelos trilhos, perto das pernas. Pare antes de perder a posição neutra da coluna.',
    'Pressione os pés no chão e estenda o quadril. Ao terminar a série, confirme que a barra ficou presa nos dois ganchos.');

  teach('terra-romeno-kettlebell', romanian,
    'Comece em pé, com os pés na largura do quadril e os joelhos levemente dobrados. Segure a alça com as duas mãos à frente das coxas.',
    'Empurre o quadril para trás, sem aumentar a dobra dos joelhos. Deixe o peso descer perto das pernas até sentir alongar atrás das coxas.',
    'Mantenha a coluna neutra e traga o quadril para a frente até ficar em pé, sem lançar o kettlebell.');

  teach('stiff-unilateral-barra', romanian,
    'Pratique primeiro sem peso. Com uma barra leve nas duas mãos, apoie-se em um pé, flexione um pouco o joelho e levante o outro pé.',
    'Incline o tronco a partir do quadril e leve a perna livre para trás. Mantenha a bacia nivelada e a barra perto da perna de apoio.',
    'Pare antes de perder o equilíbrio. Estenda o quadril enquanto baixa a perna livre e troque de lado ao fim da série.');

  // Ombros fixos na borda do banco ou no piso. Os dois pés permanecem apoiados.
  function hips(onBench, loaded) {
    return function (d, end) {
      var shoulder = onBench ? [37, 98] : [37, 128];
      var head = onBench ? (end ? [20, 92] : [25, 84]) : [19, 128];
      var hip = onBench ? (end ? [76, 100] : [67, 123]) : (end ? [73, 114] : [76, 128]);
      var knee = end ? (onBench ? [108, 102] : [103, 102]) : [95, 105];
      if (onBench) {
        d.bench([8, 109], [35, 109]);
        d.line([[11, 110], [11, 136], [38, 136]], 4, d.steel);
      }
      d.leg(shift(hip, -4, -2), shift(knee, -10, -2), [97, 134], [111, 135]);
      d.body(head, shoulder, hip);
      d.leg(hip, knee, [108, 135], [124, 136]);
      if (loaded) {
        var hand = shift(hip, 0, -12);
        d.arm(shoulder, shift(mid(shoulder, hand), -3, -9), hand);
        d.weight(hand);
      } else {
        d.arm(shoulder, end ? [58, 94] : [58, 102], end ? [42, 85] : [46, 88]);
      }
    };
  }

  teach('elevacao-pelvica-halter', hips(true, true),
    'Apoie a parte alta das costas na borda de um banco firme. Plante os pés e segure o halter deitado sobre a dobra do quadril com as duas mãos.',
    'Pressione os dois pés no chão e eleve o quadril até alinhar ombros, quadril e joelhos. Mantenha o halter estável.',
    'Baixe o quadril devagar, mantendo as costas em contato com o banco e o queixo levemente recolhido.');

  teach('elevacao-pelvica-peso-corporal', hips(true, false),
    'Encoste a região das escápulas na borda de um banco estável. Cruze os braços sobre o peito e apoie os dois pés no chão.',
    'Eleve o quadril com os dois pés firmes. No alto, mantenha as canelas quase verticais e o tronco alinhado às coxas.',
    'Baixe o quadril devagar. Mantenha as escápulas na borda do banco e o pescoço livre.');

  teach('ponte-de-gluteo-barra', hips(false, true),
    'Deite de costas no chão, dobre os joelhos e firme os pés. Com ajuda se preciso, posicione a barra acolchoada na dobra do quadril.',
    'Segure a barra com as duas mãos e eleve o quadril até alinhá-lo aos ombros e joelhos. Mantenha a cabeça e os ombros no chão.',
    'Baixe o quadril até tocar o chão com suavidade, sem deixar a barra rolar sobre o abdômen.');

  teach('ponte-de-gluteo-halter', hips(false, true),
    'Deite no chão com os joelhos dobrados e os pés na largura do quadril. Firme um halter deitado sobre o quadril com as duas mãos.',
    'Aperte os glúteos e eleve o quadril, mantendo os ombros apoiados. Pare quando o tronco estiver alinhado às coxas.',
    'Mantenha o halter no lugar e retorne ao chão devagar, sem arquear a lombar.');

  // A barra passa sobre o peito. Na descida, os dois cotovelos chegam
  // ao piso com os punhos diretamente acima deles.
  function floorPress(d, end, row) {
    var bar = row.equipment === 'barra', center = end ? [62, 113] : [48, 84];
    var far = shift(center, -15, 0), near = shift(center, 15, 0);
    if (bar) {
      d.line([[10, 137], [30, 137]], 5, d.steel);
      d.line([[23, 136], [23, 68]], 4, d.steel);
      d.line([[23, 91], [33, 91], [33, 87]], 4, d.steel);
    }
    d.leg([82, 126], [99, 101], [109, 134], [121, 135]);
    d.arm([39, 128], shift(far, end ? 0 : 3, 22), far);
    d.body([30, 128], [48, 128], [87, 128]);
    d.leg([87, 128], [110, 105], [124, 135], [139, 136]);
    d.arm([57, 128], shift(near, end ? 0 : -3, 22), near);
    if (bar) {
      d.line([shift(center, -40, 0), shift(center, 40, 0)], 4, d.ink);
      [-1, 1].forEach(function (s) {
        var plate = shift(center, 33 * s, 0);
        d.line([shift(plate, 0, -10), shift(plate, 0, 10)], 8, d.ink);
        d.line([shift(plate, 0, -9), shift(plate, 0, 9)], 3, copper);
      });
    } else {
      d.weight(far);
      d.weight(near);
    }
  }

  teach('supino-chao-barra', floorPress,
    'Use um suporte com travas ajustadas e peça ajuda para tirar e devolver a barra. Deite no chão, firme os pés e segure a barra acima do peito.',
    'Desça devagar com os punhos sobre os cotovelos. Faça uma pausa quando a parte de trás dos braços tocar o chão.',
    'Empurre a barra para cima sem pegar impulso no piso. Mantenha os ombros e o quadril apoiados.');

  teach('supino-chao-halter', floorPress,
    'Deite de costas no chão com os joelhos dobrados. Segure um halter em cada mão acima do peito, com os punhos retos.',
    'Dobre os cotovelos um pouco afastados do tronco até os braços tocarem de leve no chão. Mantenha os antebraços verticais.',
    'Após uma breve pausa, empurre os dois halteres para cima sem bater um no outro.');

  function pulley(d, p) {
    d.line([shift(p, -5, 7), shift(p, 5, 7)], 4, d.steel);
    d.line([shift(p, 0, 7), shift(p, 0, -11)], 4, d.steel);
    d.dot(p, 6, d.ink);
    d.dot(p, 3.5, copper);
    d.dot(p, 1.5, d.paper);
  }

  function cable(d, anchor, hand) {
    var dx = anchor[0] - hand[0], dy = anchor[1] - hand[1], length = Math.hypot(dx, dy);
    var x = dx / length, y = dy / length;
    var eye = shift(hand, 9 * x, 9 * y), a = shift(hand, -5 * y, 5 * x), b = shift(hand, 5 * y, -5 * x);
    d.line([eye, anchor], 2, d.ink);
    d.line([a, eye, b], 2, copper);
    d.line([a, b], 3, d.ink);
    pulley(d, anchor);
  }

  // Vista oblíqua entre as polias baixas. O cabo distante passa atrás
  // do banco. No crucifixo, as mãos descrevem um arco mais amplo.
  function cableBench(mode) {
    return function (d, end) {
      var incline = mode === 'incline', fly = mode === 'decline';
      var hip = fly ? [92, 87] : [91, 99];
      var shoulder = fly ? [54, 98] : incline ? [57, 76] : [52, 99];
      var head = fly ? [37, 103] : incline ? [41, 66] : [34, 99];
      var top = fly ? [28, 118] : incline ? [27, 71] : [24, 110];
      var seat = fly ? [95, 99] : [87, 110];
      function reach(s) {
        var start = shift(shoulder, s * 10, s * 3), hand, elbow;
        if (fly) {
          hand = end ? shift(shoulder, 2 + s * 43, -6 + s * 7) : shift(shoulder, -6 + s * 6, -42 + s * 2);
          elbow = end ? shift(shoulder, 1 + s * 27, s * 5) : shift(shoulder, -3 + s * 12, -21 + s * 3);
        } else {
          hand = end ? shift(shoulder, s * 9, -43 + s * 3) : shift(shoulder, 5 + s * 22, -16 + s * 5);
          elbow = shift(hand, end ? 2 * s : 0, 21);
        }
        d.arm(start, elbow, hand);
        cable(d, [s < 0 ? 9 : 141, 130], hand);
      }
      reach(-1);
      d.line([[28, 137], [103, 137]], 5, d.steel);
      d.line([[37, 136], shift(top, 10, incline ? 6 : fly ? -3 : 0), [73, 136]], 4, d.steel);
      d.bench(top, seat);
      d.line([seat, fly ? [121, 91] : [102, 110]], 7, d.steel);
      if (fly) {
        d.line([[119, 92], [128, 108]], 4, d.steel);
        d.leg([88, 85], [113, 78], [111, 111], [124, 115]);
      } else {
        d.leg([87, 97], [111, 95], [108, 134], [122, 135]);
      }
      d.body(head, shoulder, hip);
      if (fly) {
        d.leg(hip, [122, 80], [120, 113], [134, 117]);
        d.dot([128, 108], 6, d.ink);
        d.dot([128, 108], 2, copper);
      } else {
        d.leg(hip, [122, 100], [125, 135], [139, 136]);
      }
      reach(1);
    };
  }

  teach('supino-reto-polia', cableBench('flat'),
    'Centralize o banco reto entre duas polias baixas. Deite com os pés firmes no chão e uma alça de cada lado do peito.',
    'Empurre as alças para cima e aproxime as mãos sobre o peito, mantendo os ombros no banco.',
    'Dobre os cotovelos e deixe as mãos se afastarem devagar. Pare antes de sentir os ombros puxados para trás.');

  teach('supino-inclinado-polia', cableBench('incline'),
    'Trave o encosto inclinado entre duas polias baixas. Deite com os pés no chão e segure as alças ao lado da parte alta do peito.',
    'Empurre as alças para cima, aproximando as mãos acima dos ombros. Mantenha as costas no encosto.',
    'Volte com controle, mantendo cada punho sobre o cotovelo e o quadril no assento.');

  teach('crucifixo-declinado-polia', cableBench('decline'),
    'Prenda as pernas nos rolos do banco declinado entre duas polias baixas. Peça ajuda para receber as alças e comece com as mãos acima do peito.',
    'Abra os braços em arco, com uma pequena dobra fixa nos cotovelos. Pare na linha do tronco ou antes, se necessário.',
    'Feche o arco sobre a parte baixa do peito sem esticar mais os cotovelos. Peça ajuda para devolver as alças antes de se levantar.');

  // A cabeça à direita orienta o perfil para o chão. As colunas do banco
  // ficam fora da trajetória da barra, vista de ponta sob o estofado.
  teach('remada-apoiada-barra', function (d, end) {
    var shoulder = [99, 68], hand = end ? [85, 86] : [99, 112];
    d.line([[21, 137], [47, 137]], 5, d.steel);
    d.line([[105, 137], [132, 137]], 5, d.steel);
    d.line([[34, 137], [34, 80], [115, 80], [119, 137]], 5, d.steel);
    d.line([[23, 80], [110, 80]], 8, d.ink);
    d.leg([60, 68], [35, 68], [9, 68], [10, 82]);
    d.body([117, 68], shoulder, [60, 68]);
    d.arm(shoulder, end ? [78, 65] : [99, 90], hand);
    d.weight(hand);
  },
    'Use um banco plano elevado próprio para remada, com espaço para a barra passar por baixo. Deite de bruços e pegue a barra com os braços estendidos.',
    'Leve os cotovelos para cima e puxe a barra em direção à parte de baixo do peito. Mantenha o peito e o quadril apoiados.',
    'Baixe a barra sem bater no banco, até estender os braços. Mantenha o pescoço alinhado ao tronco.');

  function bentRow(d) {
    d.leg([45, 76], [67, 101], [57, 134], [72, 135]);
    d.body([99, 46], [83, 56], [50, 78]);
    d.leg([50, 78], [74, 103], [68, 135], [84, 136]);
  }

  teach('remada-curvada-polia', function (d, end) {
    var hand = end ? [74, 78] : [102, 96];
    bentRow(d);
    d.arm([83, 56], end ? [62, 60] : [92, 76], hand);
    cable(d, [140, 130], hand);
  },
    'De frente para a polia baixa, segure o puxador com as duas mãos e recue até esticar o cabo. Dobre um pouco os joelhos e incline o tronco a partir do quadril.',
    'Leve os cotovelos para trás e aproxime o puxador do abdômen sem levantar o tronco.',
    'Estenda os braços devagar na direção da polia, mantendo a coluna neutra e o cabo sob tensão.');

  teach('remada-unilateral-kettlebell', function (d, end) {
    var shoulder = [93, 62], hand = end ? [79, 80] : [93, 106];
    d.bench([18, 109], [124, 109]);
    d.line([[28, 109], [28, 137], [40, 137]], 4, d.steel);
    d.leg([54, 70], [51, 100], [24, 101], [13, 106]);
    d.arm([98, 61], [106, 81], [114, 102]);
    d.body([111, 59], shoulder, [54, 70]);
    d.leg([54, 70], [64, 102], [56, 135], [72, 136]);
    d.arm(shoulder, end ? [72, 60] : [93, 84], hand);
    bell(d, hand);
  },
    'Apoie uma mão e o joelho do mesmo lado no banco. Firme o outro pé no chão e segure o kettlebell com o braço livre estendido ao lado do banco.',
    'Conduza o cotovelo em direção ao quadril, trazendo o kettlebell junto às costelas sem girar o peito.',
    'Abaixe o peso devagar até o braço ficar estendido. Mantenha os apoios firmes e depois troque de lado.');

  teach('remada-curvada-supinada-halter', function (d, end) {
    var far = end ? [64, 77] : [78, 96], near = end ? [84, 81] : [95, 103];
    d.arm([76, 53], end ? [55, 53] : [76, 75], far);
    bentRow(d);
    d.weight(far);
    d.arm([90, 59], end ? [69, 64] : [92, 81], near);
    d.weight(near);
  },
    'Segure dois halteres com as palmas para a frente. Flexione um pouco os joelhos, leve o quadril para trás e incline o tronco com a coluna neutra.',
    'Mantenha as palmas voltadas para cima e os punhos retos. Leve os cotovelos para trás e aproxime os halteres da cintura.',
    'Desça os dois halteres até os braços ficarem estendidos, sem balançar o tronco nem girar os punhos.');
}
