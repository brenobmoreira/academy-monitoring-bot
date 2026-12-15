// Standalone two-frame guides. Front views show stance width, profiles face right.
function registerVariantsLegsGuides(teach) {
  'use strict';
  var copper = 'var(--guide-copper, #bd7446)';
  function add(p, dx, dy) { return [p[0] + dx, p[1] + dy]; }

  // Project the same shaft through the grips, guide sleeves and plate centres.
  // In profile the nearer end is on the left. Draw back loads before the torso.
  function shaft(d, center, side, smith, seated) {
    var span = side ? 34 : 51, rail = span - 9;
    function at(x) { return add(center, x, side ? -x / 5 : 0); }
    d.line([at(-span - 8), at(span + 8)], 4, d.ink);
    d.line([at(-span - 8), at(span + 8)], 1.4, d.steel);
    [-1, 1].forEach(function (s) {
      var plate = at(s * span);
      if (side) {
        d.weight(plate);
      } else {
        d.line([add(plate, 0, -10), add(plate, 0, 10)], 9, d.ink);
        d.line([add(plate, s, -9), add(plate, s, 9)], 3, copper);
        d.line([add(plate, 6 * s, -4), add(plate, 6 * s, 4)], 3, d.ink);
      }
      if (smith) {
        var sleeve = at(s * rail), x = sleeve[0];
        var stop = (side ? 74 : 76) + sleeve[1] - center[1];
        d.line([[x, 8], [x, 137]], 3, d.steel);
        d.line([[x - 8, 137], [x + 8, 137]], 4, d.steel);
        d.line([[x - 4, stop], [x + 4, stop]], 5, d.ink);
        d.dot([x, stop], 1.7, copper);
        d.line([add(sleeve, 0, -5), add(sleeve, 0, 5)], 6, d.ink);
        d.dot(sleeve, 2, copper);
      }
    });
    if (seated) {
      d.line([at(-17), at(17)], 9, d.ink);
      d.line([at(-15), at(15)], 4, copper);
    }
    return at;
  }

  function bell(d, grip, hanging) {
    var y = hanging ? 0 : -6;
    var handle = [add(grip, -6, 8), add(grip, -8, y + 2), add(grip, -5, y),
      add(grip, 5, y), add(grip, 8, y + 2), add(grip, 6, 8)];
    d.line(handle, 5, d.paper);
    d.line(handle, 3, d.ink);
    var ball = add(grip, 0, hanging ? 15 : 11);
    d.dot(ball, 10, d.paper);
    d.dot(ball, 9, d.ink);
    d.dot(ball, 6.5, copper);
    d.dot(add(ball, 1, 1), 4.5, d.ink);
    d.line([add(ball, -4, 8), add(ball, 4, 8)], 2.5, d.ink);
  }

  function squat(d, end, row) {
    var wide = row.slug.startsWith('agachamento-sumo-');
    var smith = row.equipment === 'smith';
    var hip = [75, end ? 101 : wide ? 74 : 71];
    var shoulder = add(hip, 0, end ? -36 : -39);
    var bar = add(shoulder, 0, -3), handAt;
    if (wide && (smith || row.equipment === 'barra')) handAt = shaft(d, bar, false, smith);
    d.body(add(shoulder, 0, -18), shoulder, hip, true);
    [-1, 1].forEach(function (s) {
      var ankle = [75 + s * (wide ? 33 : 15), 135];
      var knee = [75 + s * (wide ? (end ? 36 : 20) : (end ? 19 : 11)), end ? 104 : 103];
      d.leg(add(hip, 7 * s, 0), knee, ankle, add(ankle, s * (wide ? 13 : 9), 1));
    });
    if (smith && !wide) handAt = shaft(d, bar, false, true);
    var grip = add(shoulder, 0, wide ? 41 : 7);
    if (!handAt && row.equipment !== 'halter') bell(d, grip, wide);
    [-1, 1].forEach(function (s) {
      var joint = add(shoulder, 13 * s, 0);
      if (handAt && wide) {
        d.arm(joint, add(shoulder, 22 * s, 16), handAt(s * 29));
      } else if (handAt) {
        // Raised elbows point towards the viewer in a front rack.
        d.arm(joint, add(shoulder, 7 * s, 6), handAt(s * 21));
      } else if (row.equipment === 'halter') {
        var hand = add(shoulder, s * 18, -3);
        d.arm(joint, add(shoulder, s * 22, 13), hand);
        d.weight(hand);
      } else if (wide) {
        d.arm(joint, add(shoulder, 9 * s, 21), add(grip, 4 * s, 0));
      } else {
        d.arm(joint, add(shoulder, 17 * s, 21), add(grip, 7 * s, 0));
      }
    });
  }

  teach('agachamento-frontal-halter', squat,
    'Apoie um halter na frente de cada ombro, com as palmas voltadas uma para a outra e os cotovelos à frente.',
    'Dobre quadris e joelhos sem deixar os halteres tombarem. Mantenha os calcanhares apoiados.',
    'Pressione o chão com os dois pés e suba mantendo o peito erguido e os punhos firmes.');
  teach('agachamento-frontal-smith', squat,
    'Ajuste as travas de segurança e teste o percurso sem anilhas. Apoie a barra na frente dos ombros, com os cotovelos altos.',
    'Segure e destrave a barra. Agache com os pés inteiros no chão e pare antes que os cotovelos caiam.',
    'Estenda quadris e joelhos juntos. Ao terminar, confirme o encaixe dos dois ganchos antes de soltar a barra.');
  teach('agachamento-goblet-kettlebell', squat,
    'Segure o kettlebell pelas laterais da alça, junto ao peito. Deixe os cotovelos apontados para baixo.',
    'Agache entre os pés, levando os joelhos na direção das pontas dos pés sem afastar a carga do peito.',
    'Empurre o chão e suba com o tronco firme, sem lançar o kettlebell à frente.');
  teach('agachamento-sumo-barra', squat,
    'Ajuste as barras de segurança do suporte. Apoie a barra no alto das costas, abaixo do pescoço, e abra a base além dos ombros.',
    'Vire as pontas dos pés um pouco para fora. Desça o quadril deixando os joelhos acompanharem os pés, sem forçar a abertura.',
    'Suba com os pés inteiros apoiados e a barra nivelada. Ao terminar, recoloque-a nos dois apoios.');
  teach('agachamento-sumo-smith', squat,
    'Regule as travas de segurança. Apoie a barra no alto das costas e afaste os pés além dos ombros, com as pontas para fora.',
    'Destrave a barra e desça entre os pés. Limite a descida à amplitude em que os joelhos acompanham os pés.',
    'Empurre o chão e fique em pé sem juntar os joelhos. Trave a barra dos dois lados ao concluir a série.');
  teach('agachamento-sumo-kettlebell', squat,
    'Abra os pés além da largura dos ombros e vire as pontas levemente para fora. Segure a alça com as duas mãos entre as coxas.',
    'Desça o quadril com os joelhos na direção dos pés. Mantenha os braços estendidos e o kettlebell suspenso entre as pernas.',
    'Estenda os quadris e os joelhos com controle, sem balançar a carga nem puxá-la com os braços.');

  function profile(d, row, hip, shoulder, small) {
    var smith = row.equipment === 'smith', handAt;
    if (smith || row.equipment === 'barra') handAt = shaft(d, add(shoulder, -5, -2), true, smith);
    if (handAt) d.arm(add(shoulder, 4, 0), add(shoulder, 6, 13), handAt(17));
    d.body(add(shoulder, 4, small ? -15 : -17), shoulder, hip);
    if (handAt) {
      d.arm(add(shoulder, -4, 0), add(shoulder, -18, 14), handAt(-17));
    } else {
      d.arm(shoulder, add(shoulder, 10, small ? 15 : 19), add(shoulder, 24, 4));
    }
  }

  // A step forward preserves the rear toes, a step back preserves the front
  // sole. In a static split squat both points of contact stay fixed.
  function lunge(d, end, row) {
    var walk = row.slug.startsWith('passada-'), fixed = row.slug === 'afundo-peso-corporal';
    var hip, shoulder, front, knee;
    if (!end && !fixed) {
      hip = [walk ? 52 : 91, 71];
      shoulder = add(hip, 0, -39);
      d.leg(add(hip, -3, 0), add(hip, -4, 32), add(hip, -5, 64), add(hip, 9, 65));
      front = add(hip, 5, 64);
      knee = add(hip, 7, 32);
    } else {
      hip = [walk ? 75 : 70, end ? 100 : 76];
      shoulder = end ? add(hip, 12, -37) : [75, 37];
      if (row.equipment === 'smith') shoulder = [91, 67];
      var rear = [walk ? 51 : 36, 124];
      d.leg(hip, end ? [walk ? 82 : 68, 131] : [64, 108], rear, add(rear, 10, 12));
      front = [walk ? 101 : 96, 135];
      knee = end ? add(hip, 32, 3) : [88, 103];
    }
    profile(d, row, hip, shoulder);
    d.leg(hip, knee, front, add(front, 15, 1));
    // The bottom positions look alike at picker scale. Show the direction of the moving foot.
    if (!fixed && end) {
      var tip = walk ? 135 : 11, step = walk ? 1 : -1;
      d.line([[tip - step * 24, 113], [tip, 113]], 3, copper);
      d.line([[tip - step * 7, 106], [tip, 113], [tip - step * 7, 120]], 3, copper);
    }
  }

  function platform(d, left, right, top) {
    d.line([[left, 137], [left, top + 4], [right, top + 4], [right, 137]], 5, d.steel);
    d.line([[left - 3, top + 3], [right + 3, top + 3]], 6, d.ink);
    d.line([[left, top + 2], [right, top + 2]], 2, copper);
    d.line([[left - 3, 137], [right + 3, 137]], 4, d.steel);
  }

  function bulgarian(d, end, row) {
    var hip = end ? [72, 98] : [81, 72];
    platform(d, 14, 38, 101);
    d.leg(hip, end ? [56, 125] : [68, 102], [37, 97], [22, 98]);
    profile(d, row, hip, end ? [88, 62] : [86, 33]);
    d.leg(hip, end ? [104, 103] : [94, 102], [97, 135], [112, 136]);
  }

  teach('agachamento-bulgaro-barra', bulgarian,
    'Primeiro, domine o movimento sem carga. Com supervisão e suportes de segurança, apoie a barra no alto das costas e o peito do pé de trás num banco firme.',
    'Flexione a perna da frente, mantendo o pé inteiro no chão. Desça o joelho de trás sem girar a bacia.',
    'Empurre o chão com a perna da frente. Recupere o equilíbrio com os dois pés no chão antes de trocar de lado.');
  teach('agachamento-bulgaro-peso-corporal', bulgarian,
    'De costas para um banco baixo e estável, apoie nele o peito de um pé. Deixe espaço entre as pernas para se equilibrar.',
    'Dobre o joelho da frente na direção do pé e desça o quadril até onde conseguir manter a pelve nivelada.',
    'Faça força com o pé da frente para subir. Use o pé de trás para se equilibrar e depois troque de lado.');
  teach('afundo-peso-corporal', lunge,
    'Coloque um pé à frente e o outro atrás, separados na largura do quadril. Eleve o calcanhar de trás.',
    'Sem dar outro passo, dobre os dois joelhos e aproxime o de trás do chão, mantendo o calcanhar da frente apoiado.',
    'Suba sem deslocar os pés. Complete as repetições nessa posição antes de inverter a base.');
  teach('passada-barra', lunge,
    'Domine a passada sem carga antes de usar a barra. Com supervisão e o caminho livre, firme uma barra leve no alto das costas, abaixo do pescoço.',
    'Avance um pé e apoie a sola inteira. Dobre os joelhos com controle, mantendo a barra nivelada.',
    'Empurre o chão com o pé da frente. Ao se equilibrar, passe a perna de trás à frente para continuar andando.');
  teach('passada-peso-corporal', lunge,
    'Escolha um trajeto livre e fique em pé, com os pés separados na largura do quadril.',
    'Dê um passo à frente e desça o joelho de trás em direção ao chão. Mantenha o joelho da frente alinhado ao pé.',
    'Suba pela perna da frente e avance com a outra, alternando as pernas a cada passo sem cruzar os pés.');
  teach('recuo-barra', lunge,
    'Pratique primeiro sem carga. Com supervisão, firme a barra no alto das costas, abaixo do pescoço, e confira o espaço atrás de você.',
    'Dê um passo para trás, com o calcanhar de trás elevado. Dobre os joelhos sem deixar a barra inclinar para os lados.',
    'Pressione o chão com o pé que ficou à frente e traga o outro de volta ao lado dele. Estabilize-se antes de repetir.');
  teach('recuo-smith', lunge,
    'Ajuste as travas de segurança e ensaie sem anilhas. Apoie a barra no alto das costas e posicione os pés ligeiramente à frente dela.',
    'Destrave a barra, dê um passo para trás e dobre os joelhos. Pare antes de perder o apoio do calcanhar da frente.',
    'Suba pela perna da frente e volte à base inicial. Ao terminar, confira se os dois ganchos estão presos antes de sair.');
  teach('recuo-peso-corporal', lunge,
    'Em pé, deixe os pés na largura do quadril e espaço livre para dar um passo para trás.',
    'Recue uma perna e pouse na parte da frente do pé. Flexione os dois joelhos sem tirar o pé da frente do lugar.',
    'Empurre o chão com a perna da frente e traga o pé de trás de volta à posição inicial.');

  teach('afundo-lateral-halter', function (d, end) {
    var hip = end ? [51, 93] : [91, 71], shoulder = add(hip, 0, end ? -35 : -39);
    d.body(add(shoulder, 0, -18), shoulder, hip, true);
    d.leg(add(hip, 7, 0), end ? [80, 114] : [101, 103], [103, 135], [113, 136]);
    d.leg(add(hip, -7, 0), end ? [24, 103] : [81, 103], end ? [25, 135] : [79, 135], end ? [15, 136] : [69, 136]);
    var grip = add(shoulder, 0, 10);
    d.line([add(grip, -10, 0), add(grip, 10, 0)], 3, d.ink);
    [-1, 1].forEach(function (s) {
      var x = 10 * s;
      d.line([add(grip, x, -4), add(grip, x, 4)], 5, d.ink);
      d.line([add(grip, x, -3), add(grip, x, 3)], 2, copper);
      d.arm(add(shoulder, 13 * s, 0), add(shoulder, 17 * s, 20), add(grip, s * 5, 0));
    });
  },
  'Segure um halter na horizontal com as duas mãos junto ao peito. Comece com os pés na largura do quadril.',
  'Dê um passo para o lado. Leve o quadril para trás e dobre o joelho desse lado, mantendo a outra perna alongada e os dois pés apoiados.',
  'Empurre o chão com o pé que se afastou e volte ao centro sem balançar o halter. Repita para o outro lado.');

  function stepUp(d, end, row) {
    var hip = end ? [89, 62] : [56, 81];
    platform(d, 76, 121, 121);
    d.leg(add(hip, -3, 0), end ? [84, 89] : [54, 108], end ? [83, 117] : [48, 135], end ? [95, 118] : [60, 136]);
    profile(d, row, hip, end ? [90, 29] : [65, 49], true);
    d.leg(add(hip, 3, 0), end ? [94, 89] : [84, 90], [94, 117], [107, 118]);
  }
  teach('subida-no-banco-barra', stepUp,
    'Só use a barra com supervisão e após dominar a subida sem carga. Escolha um banco baixo, fixo e antiderrapante. Firme a barra leve no alto das costas.',
    'Apoie um pé inteiro no banco e suba com essa perna, sem saltar com a de baixo. Junte os pés em cima com a barra nivelada.',
    'Desça primeiro com o pé que subiu por último. Controle a volta com a perna de cima e pare se perder estabilidade.');
  teach('subida-no-banco-peso-corporal', stepUp,
    'De frente para um banco baixo e estável, coloque um pé inteiro sobre ele, inclusive o calcanhar.',
    'Empurre o banco com esse pé e estenda o quadril e o joelho, sem tomar impulso do chão. Apoie o outro pé ao lado.',
    'Leve o último pé de volta ao chão devagar, mantendo o joelho de cima na direção do pé. Alterne a perna que inicia.');

  // The toes stay on the floor while the heels roll up. Seated loads follow
  // the thighs, while the pelvis and the bench stay at the same height.
  function calf(d, end, row) {
    var seated = row.slug.startsWith('panturrilha-sentado-'), bar = row.equipment === 'barra';
    var rise = end ? 9 : 0, shift = end ? 3 : 0;
    var hip = seated ? [54, 101] : [70 + shift, 73 - rise];
    var shoulder = add(hip, seated ? 6 : 0, -39);
    if (seated) {
      d.line([[28, 112], [28, 136]], 4, d.steel);
      d.line([[22, 137], [68, 137]], 4, d.steel);
      d.bench([23, 112], [62, 112]);
    }
    d.body(add(shoulder, 1, -17), shoulder, hip, true);
    [1, -1].forEach(function (s) {
      var x = (seated ? 86 : 70) + 11 * s;
      var knee = [x + (seated ? 0 : shift), (seated ? 102 : 104) - rise];
      d.leg(add(hip, s * (seated ? 10 : 7), 0), knee, [x + shift, 135 - rise], [x + 15, 136.5]);
    });
    var load = [76, 91 - rise * .8];
    if (bar) shaft(d, load, false, false, true);
    [-1, 1].forEach(function (s) {
      var joint = add(shoulder, 12 * s, 0);
      var hand = seated ? add(load, 11 * s, bar ? -2 : 0) : add(shoulder, 23 * s, 41);
      var elbow = seated ? add(joint, -2 + rise * .4, 19 - rise * .3) : add(joint, 6 * s, 21);
      d.arm(joint, elbow, hand);
      if (!bar) d.weight(hand);
    });
  }
  teach('panturrilha-em-pe-halter', calf,
    'Fique em pé em piso plano, com um halter em cada mão ao lado do corpo e o peso distribuído entre os dois pés.',
    'Eleve os dois calcanhares juntos, mantendo a frente dos pés apoiada e os joelhos estáveis. Evite virar os tornozelos para fora.',
    'Faça uma breve pausa no alto e desça até encostar os calcanhares no chão, sem usar impulso.');
  teach('panturrilha-sentado-halter', calf,
    'Sente-se num banco firme com os pés no chão e as canelas verticais. Segure um halter sobre cada coxa, logo antes do joelho.',
    'Pressione a frente dos pés contra o chão e levante os calcanhares juntos. Mantenha o quadril no banco e os halteres firmes.',
    'Abaixe os calcanhares devagar até o chão, sem deixar os halteres rolarem para os joelhos.');
  teach('panturrilha-sentado-barra', calf,
    'Sente-se com os pés apoiados e peça ajuda para posicionar a barra acolchoada sobre as coxas, perto dos joelhos e fora das rótulas.',
    'Segure a barra com as duas mãos. Eleve os calcanhares sem tirar a frente dos pés do chão nem levantar o quadril do banco.',
    'Desça os calcanhares com controle. Mantenha a barra estável e peça ajuda para retirá-la ao final.');
}
