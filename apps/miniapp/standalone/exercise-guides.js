// Standalone only. stage-shape embeds the same public dictionary used by SQLite.
(function (root, rows) {
  'use strict';
  var C = root.ShapeCore;
  var byName = new Map();
  var movements = new Map();
  var catalogSlugs = new Set(rows.map(function (row) { return row.slug; }));
  function key(name) { return C.fold(name).replace(/(\d)°$/, '$1'); }
  rows.forEach(function (row) {
    [row.name].concat(row.aliases).forEach(function (name) {
      var k = key(name);
      if (!byName.has(k)) byName.set(k, row);
      else if (byName.get(k) !== row) byName.set(k, null);
    });
  });
  // Exact names and aliases always win. The spelling fallback uses only canonical
  // titles, excluding ambiguous spellings and never a ranked search result.
  var titles = new Map();
  rows.forEach(function (row) {
    byName.set(key(row.name), row);
    var title = C.exerciseSpelling(row.name);
    titles.set(title, titles.has(title) ? null : row);
  });
  function find(item) {
    var k = key(item.name);
    var row = byName.has(k) ? byName.get(k) : titles.get(C.exerciseSpelling(k));
    if (!row || (item.equipment && row.equipment !== item.equipment)) return null;
    if (item.group && C.fold(item.group) !== C.fold(row.group)) {
      var body = root.ShapeBody;
      if (!body || !body.keysOf(item.group).some(function (k) { return body.keysOf(row.group).includes(k); })) return null;
    }
    return row;
  }

  function teach(slugs, pose, setup, action, back) {
    slugs.trim().split(/\s+/).forEach(function (slug) {
      if (!catalogSlugs.has(slug)) throw new Error('Exercício ausente do catálogo: ' + slug);
      if (movements.has(slug)) throw new Error('Guia duplicado: ' + slug);
      movements.set(slug, { pose: pose, steps: [setup, action, back] });
    });
  }

  teach('supino-reto-barra supino-reto-halter supino-reto-halter-pegada-neutra', 'bench',
    'Apoie os pés no chão e as costas no banco. Comece com a carga acima do peito.',
    'Desça a carga em direção ao peito, com os punhos alinhados aos cotovelos.',
    'Empurre para cima sem tirar os ombros do banco.');
  teach('supino-inclinado-barra supino-inclinado-halter supino-inclinado-halter-pegada-neutra', 'incline',
    'Apoie as costas no banco inclinado e os pés no chão. Segure a carga acima dos ombros.',
    'Desça em direção à parte alta do peito, com os antebraços verticais.',
    'Empurre para cima mantendo o tronco apoiado.');
  teach('remada-curvada-barra remada-curvada-supinada remada-curvada-halter', 'row',
    'Leve o quadril para trás e incline o tronco com a coluna neutra. Deixe os braços para baixo.',
    'Leve os cotovelos para trás, aproximando a carga do abdômen.',
    'Estenda os braços sem mudar a inclinação do tronco.');
  teach('levantamento-terra-romeno terra-romeno-halter', 'hinge',
    'Em pé, segure a carga junto às coxas. Flexione um pouco os joelhos.',
    'Leve o quadril para trás. Deslize a carga perto das pernas enquanto mantém a coluna neutra.',
    'Quando sentir alongar atrás das coxas, estenda o quadril e volte a ficar em pé.');
  teach('rosca-direta-halter rosca-direta-barra rosca-direta-barra-w rosca-martelo-halter rosca-inversa-halter rosca-inversa-barra', 'curl',
    'Fique em pé com os braços ao lado do tronco e os punhos alinhados aos antebraços.',
    'Dobre os cotovelos e aproxime a carga dos ombros sem balançar o corpo.',
    'Abaixe devagar, mantendo os cotovelos junto ao corpo.');
  teach('agachamento-livre agachamento-peso-corporal agachamento-goblet', 'squat',
    'Apoie os pés inteiros no chão. Ajuste a distância entre eles para uma base estável.',
    'Flexione quadris e joelhos juntos. Desça até onde mantiver o controle, com os joelhos na direção dos pés.',
    'Empurre o chão com os pés e estenda quadris e joelhos juntos.');
  teach('desenvolvimento-halter desenvolvimento-barra', 'press',
    'Sente-se com os pés apoiados. Posicione a carga à altura dos ombros.',
    'Empurre a carga acima da cabeça, sem arquear a lombar.',
    'Desça devagar até a posição inicial.');
  teach('elevacao-lateral-halter', 'raise',
    'Em pé, segure um halter de cada lado com os cotovelos ligeiramente flexionados.',
    'Abra os braços até a altura dos ombros, sem encolhê-los.',
    'Desça sem embalo, mantendo a mesma flexão nos cotovelos.');
  teach('puxada-alta-pronada puxada-supinada', 'pull',
    'Sente-se com as coxas sob o apoio. Segure a barra com os braços estendidos.',
    'Traga os cotovelos para baixo e a barra em direção ao alto do peito.',
    'Deixe os braços subirem devagar sem balançar o tronco.');
  teach('remada-baixa-triangulo', 'seatedRow',
    'Apoie os pés e mantenha os joelhos levemente dobrados. Segure o triângulo com as palmas uma de frente para a outra.',
    'Leve o triângulo em direção ao abdômen, com os cotovelos próximos ao corpo.',
    'Estenda os braços devagar, sem arredondar as costas.');
  teach('remada-baixa-pegada-aberta', 'seatedRow',
    'Com os pés apoiados e os joelhos levemente dobrados, segure a barra longa por cima, com as mãos além da largura dos ombros.',
    'Puxe a barra até a parte alta do abdômen, com os cotovelos mais afastados do tronco.',
    'Volte com controle, sem embalar o tronco para a frente.');
  teach('cadeira-extensora', 'extend',
    'Alinhe os joelhos ao eixo da máquina. Ajuste o rolo na frente das pernas, acima dos tornozelos.',
    'Estenda os joelhos com controle, mantendo o quadril no assento.',
    'Volte devagar, sem deixar as placas baterem.');
  teach('cadeira-flexora', 'flex',
    'Alinhe os joelhos ao eixo da máquina. Apoie o rolo atrás das pernas, acima dos calcanhares.',
    'Dobre os joelhos para levar o rolo para baixo, mantendo o quadril apoiado.',
    'Deixe o rolo subir devagar até o início.');
  teach('mesa-flexora', 'prone',
    'Deite de bruços com os joelhos alinhados ao eixo e o rolo acima dos calcanhares.',
    'Dobre os joelhos, aproximando os calcanhares dos glúteos sem levantar o quadril.',
    'Estenda as pernas devagar, mantendo o tronco apoiado.');
  teach('leg-press-45 leg-press-horizontal', 'legPress',
    'Apoie as costas e o quadril no encosto e os pés inteiros na plataforma.',
    'Empurre a plataforma na direção dos pés, sem travar os joelhos.',
    'Dobre os joelhos na direção dos pés. Pare antes que o quadril saia do banco.');
  teach('panturrilha-em-pe panturrilha-peso-corporal', 'calf',
    'Fique em pé com a frente dos pés bem apoiada e o tronco estável.',
    'Eleve os calcanhares sem dobrar os joelhos nem girar os pés.',
    'Baixe os calcanhares com controle, sem quicar.');

  /* GUIDE_MODULES */

  // Project a silhouette along a pair of joints. The first coordinate is a fraction
  // of the segment, the second a perpendicular distance in viewBox units. This
  // keeps the width of a foreshortened thigh independent of its projected length.
  function round(x) { return Math.round(x * 10) / 10; }
  function axis(a, b) {
    var dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
    return function (t, side) {
      return [round(a[0] + dx*t + dy/len*side), round(a[1] + dy*t - dx/len*side)];
    };
  }
  function offset(p, x, y) { return [round(p[0] + x), round(p[1] + y)]; }

  // In these side views the head is on the left, as for a bench press, but the
  // athlete is facing the floor. Keep the profile perpendicular to the neck.
  var faceDownLeft = new Set([
    'flexao-de-bracos', 'flexao-inclinada', 'flexao-declinada', 'flexao-ajoelhada',
    'flexao-com-palmas', 'flexao-diamante', 'flexao-pike', 'remada-renegada',
    'abdominal-prancha', 'prancha-alta', 'escalador', 'abdominal-roda', 'superman',
    'hiperextensao-lombar', 'mesa-flexora', 'mesa-flexora-unilateral', 'abducao-quatro-apoios',
  ]);
  function frame(row, end, mini) {
    var pose = movements.get(row.slug).pose;
    // The same neutrals on working and supporting limbs. Copper marks equipment.
    var ink = 'var(--text)', active = ink, steel = 'var(--hint)', paper = 'var(--surface)';
    var copper = 'var(--guide-copper, #bd7446)';
    var parts = [];
    function line(points, width, color) {
      parts.push('<polyline points="' + points.join(' ') + '" stroke="' + color + '" stroke-width="' + width + '"/>');
    }
    function dot(p, radius, color) {
      parts.push('<circle cx="' + p[0] + '" cy="' + p[1] + '" r="' + radius + '" fill="' + color + '"/>');
    }
    function path(fill, d, stroke, width, opacity) {
      parts.push('<path d="' + d + '" fill="' + fill + '"' +
        (stroke ? ' stroke="' + stroke + '" stroke-width="' + width + '"' : '') +
        (opacity ? ' opacity="' + opacity + '"' : '') + '/>');
    }
    function light(d, opacity) { path(paper, d, null, null, opacity || .35); }

    // Keep the original footprint where a load sits beside the head or a rail.
    function weight(p) {
      if (row.equipment === 'halter') {
        var upright = row.slug === 'agachamento-goblet' || row.slug.includes('martelo') ||
          row.slug === 'triceps-frances-halter';
        function at(x,y) { return upright ? offset(p,y,x) : offset(p,x,y); }
        line([at(-5,0),at(5,0)],3,ink);
        [-5,5].forEach(function (x) {
          line([at(x,-3.5),at(x,3.5)],4,ink);
          if (!mini) line([at(x,-2.5),at(x,2.5)],1.4,copper);
        });
        return;
      }
      var r = row.equipment === 'barra' || row.equipment === 'smith' ? 8 : 6;
      dot(p, r, ink);
      dot(p, r - 1.5, copper);
      dot(p, r - 3, ink);
      if (!mini) dot(p, 1.7, paper);
    }
    function bench(a, b) {
      line([b, [b[0],136]], 4, steel);
      line([a,b], 7, steel);
      if (!mini) {
        line([a,b], 4, ink);
        dot(b, 1.7, copper);
      }
    }
    function body(head, shoulder, hip, front) {
      var p = axis(shoulder, hip), w = front ? 16 : 11, waist = front ? 10 : 8;
      line([head, shoulder], 9, steel);
      // Fitted vest, cut in at the waist with the hem over the top of the shorts.
      path(ink, 'M'+p(-.17,-4)+'Q'+p(-.17,-w)+' '+p(.08,-w)+
        'C'+p(.45,-w)+' '+p(.48,-waist+1)+' '+p(.91,-waist-1)+
        'Q'+p(1.24,0)+' '+p(.94,waist+1)+'C'+p(.47,waist-1)+' '+p(.51,w+3)+' '+p(.12,w)+
        'Q'+p(-.16,w)+' '+p(-.17,4)+'Q'+p(-.02,0)+' '+p(-.17,-4)+'Z');
      if (!mini) {
        light('M'+p(-.09,6)+'Q'+p(-.02,w)+' '+p(.27,w-1)+'L'+p(.69,waist-2)+
          'Q'+p(.38,waist-6)+' '+p(.26,0)+'Q'+p(.24,7)+' '+p(-.09,6)+'Z', .18);
        path('none','M'+p(.77,-waist)+'Q'+p(.85,0)+' '+p(.77,waist), paper, 1, .46);
      }
      // A constant head size even in poses with a shortened neck projection.
      var neck = axis(head, shoulder);
      var headAxis = axis(head,neck(17 / (Math.hypot(head[0]-shoulder[0],head[1]-shoulder[1]) || 1),0));
      var direction = faceDownLeft.has(row.slug) ? -1 : 1;
      function h(t, side) { return headAxis(t, direction * side); }
      var profile = (!front && row.slug !== 'prancha-copenhagen' && row.slug !== 'ostra') ||
        row.slug === 'agachamento-livre';
      path(steel,'M'+h(-.5,0)+'Q'+h(-.5,8)+' '+h(-.05,7.5)+
        (profile ? 'L'+h(.15,9)+'L'+h(.18,7) : '')+
        'Q'+h(.48,7)+' '+h(.54,3)+'Q'+h(.49,-6)+' '+h(.06,-7)+'Q'+h(-.5,-9)+' '+h(-.5,0)+'Z',ink,1.2);
      if (!mini) light('M'+h(-.28,6)+'L'+h(.18,7)+'L'+h(.46,4)+'Q'+h(.39,0)+' '+h(.13,0)+'L'+h(-.2,-2)+'Z', .46);
      path(ink,'M'+h(.33,-5)+'Q'+h(.12,-10)+' '+h(-.27,-7)+'Q'+h(-.6,-5)+' '+h(-.5,4)+
        'Q'+h(-.45,9)+' '+h(-.24,8)+'L'+h(-.28,1)+'L'+h(.06,profile ? 0 : -6)+'Z');
    }

    // Two continuous curves per segment. Widen the muscle belly, taper at the
    // wrist or ankle. A fine negative edge separates limbs crossing the torso.
    function limb(a, b, start, belly, tip) {
      var p = axis(a,b);
      path(steel,'M'+p(0,-start)+'Q'+p(.43,-belly)+' '+p(1,-tip)+
        'Q'+p(1.14,0)+' '+p(1,tip)+'C'+p(.66,tip)+' '+p(.34,belly)+' '+p(0,start)+
        'Q'+p(-.27,0)+' '+p(0,-start)+'Z',paper,mini ? 1.6 : 1.1);
      if (!mini) light('M'+p(0,start*.7)+'Q'+p(.33,belly)+' '+p(.92,tip*.6)+
        'Q'+p(.43,tip*.4)+' '+p(.35,-start*.4)+'Q'+p(.04,-start*.6)+' '+p(0,start*.7)+'Z',.44);
    }
    function fist(hand) {
      dot(hand, 4.3, ink);
      dot(hand, 3.2, steel);
      if (!mini) line([offset(hand,-1,-1.5),offset(hand,1.5,-1)],1.6,paper);
    }
    function arm(shoulder, elbow, hand) {
      limb(shoulder,elbow,5.7,6.7,3.8);
      limb(elbow,hand,4,6,2.7);
      fist(hand);
    }
    function leg(hip, knee, ankle, toe) {
      var t = axis(hip,knee), f = axis(ankle,toe);
      limb(knee,ankle,4.8,8,3);
      limb(hip,knee,8.4,10,5);
      path(ink,'M'+t(0,-8.5)+'Q'+t(.23,-10)+' '+t(.51,-8)+'L'+t(.57,8)+
        'Q'+t(.19,10)+' '+t(0,8.5)+'Q'+t(-.47,0)+' '+t(0,-8.5)+'Z');
      if (!mini) light('M'+t(0,6)+'L'+t(.51,6.4)+'L'+t(.49,1)+'Q'+t(.24,6)+' '+t(0,6)+'Z',.25);
      // A short toe projection can point left, up or down (front views, leg press).
      var sole = toe[0] < ankle[0] ? 1 : -1;
      path(ink,'M'+f(0,4*sole)+'Q'+f(-.38,4*sole)+' '+f(-.2,-4*sole)+
        'L'+f(.26,-4*sole)+'Q'+f(.45,0)+' '+f(.94,-1.6*sole)+
        'Q'+f(1.2,-1*sole)+' '+f(1,3*sole)+'Z');
      if (!mini) path('none','M'+f(-.12,2*sole)+'L'+f(.94,1.6*sole),paper,1,.72);
    }

    // Three-quarter views. Both hand centres and the sleeves are points on
    // the same shaft, including at intermediate positions of the slider.
    function barbell(center, slope, span, grip, side) {
      function at(x) { return offset(center,x,x*slope); }
      var left = side === 1 ? center : at(-span-10), right = side === -1 ? center : at(span+10);
      line([left,right], mini ? 6 : 5, paper);
      line([left,right], mini ? 4.5 : 3.6, ink);
      if (!mini) line([left,right],1.2,steel);
      (side ? [side] : [-1,1]).forEach(function (sign) {
        var x = sign*span;
        function disc(center, rx, ry, fill) {
          parts.push('<ellipse cx="' + center[0] + '" cy="' + center[1] + '" rx="' + rx +
            '" ry="' + ry + '" fill="' + fill + '"/>');
        }
        var hub = at(x+2);
        disc(at(x-3),7,14,ink);
        disc(hub,7,14,copper);
        disc(hub,mini ? 4 : 5.5,mini ? 10 : 12,ink);
        if (!mini) {
          disc(hub,3.5,8,steel);
          disc(hub,2.5,6,ink);
          line([at(x+2),at(x+10)],4,steel);
          dot(at(x+10),1.5,ink);
        }
        var hand = at(sign*grip);
        dot(hand,5.2,paper);
        fist(hand);
        if (!mini) {
          line([offset(hand,-2,-2),offset(hand,-2,1)],1.3,paper);
          line([offset(hand,0,-1),offset(hand,0,1.5)],1.1,paper);
        }
      });
    }
    function squatBar(t) {
      // Rotate both leg segments from planted ankles. The trunk compensates
      // for the rearward travel of the hips, keeping the load over the feet.
      var shin = .46*t, thigh = .08 + 1.47*t;
      var hip = [75 + 26*Math.sin(shin) - 30*Math.sin(thigh), 135 - 32*Math.cos(shin) - 33*Math.cos(thigh)];
      var shoulder = offset(hip, 77-hip[0], -Math.sqrt(40*40 - (77-hip[0])**2));
      var bar = offset(shoulder,-2,-3), slope = .095;
      function stance(s) {
        var ankle = [75+s*16,135];
        var knee = offset(ankle,26*Math.sin(shin)-s*3*(1-t),-32*Math.cos(shin)+(s-1)*3*t);
        leg(offset(hip,s*7,s*3*t),knee,ankle,offset(ankle,s < 0 ? 10 : 16,1));
      }
      function hold(s) {
        arm(offset(shoulder,12*s,s*1.2), offset(shoulder,20*s-4,17+s*2), offset(bar,27*s,27*s*slope));
      }
      stance(-1);
      hold(-1);
      body(offset(shoulder,3+6*t,-18+2*t),shoulder,hip,true);
      stance(1);
      hold(1);
      barbell(bar,slope,46,27);
    }
    function benchBar(t, inclined) {
      var hip = [91,99], shoulder = inclined ? [57,76] : [51,99];
      var head = inclined ? [39,64] : [32,99], top = inclined ? [29,73] : [23,110];
      var pad = inclined ? [84,110] : [91,110], slope = inclined ? .37 : .28;
      var bar = offset(shoulder, (inclined ? 13 : 11)*t, -43+(inclined ? 32 : 29)*t);
      var span = inclined ? 42 : 38;
      function press(s) {
        var wrist = offset(bar,15*s,15*s*slope);
        // Project the far elbow towards the feet through the middle of the arc.
        // Both forearms finish vertical. No shoulder/elbow coincidence mid-rep.
        var shift = -3.5*s*(1-t) + (s < 0 ? 7*Math.sin(Math.PI*t) : 0);
        arm(offset(shoulder,9*s,3*s),offset(wrist,shift,21),wrist);
      }
      // Seat, backrest, pivot and triangular brace.
      line([[22,137],[105,137]],5,steel);
      line([[34,136],offset(top,11,inclined ? 8 : 0),[78,135]],4,steel);
      bench(top,pad);
      line([pad,[101,110]],7,steel);
      dot(pad,3,copper);
      leg(offset(hip,-4,-2),[108,95],[101,135],[115,136]);
      press(-1);
      barbell(bar,slope,span,15,-1);
      body(head,shoulder,hip);
      leg(hip,[121,100],[126,135],[141,136]);
      press(1);
      barbell(bar,slope,span,15,1);
    }

    var hip = [66,71], shoulder = [66,32], hand, knee, ankle;
    line([[8,140],[142,140]], 2, 'var(--line-strong)');
    line([[45,141],[105,141]], 2, 'var(--line-strong)');
    if (row.slug === 'agachamento-livre') {
      squatBar(Number(end));
    } else if (row.slug === 'supino-inclinado-barra' || row.slug === 'supino-reto-barra') {
      benchBar(Number(end), pose === 'incline');
    } else if (typeof pose === 'function') {
      pose({ line, dot, weight, bench, body, arm, leg, ink, active, steel, paper }, end, row);
    } else if (pose === 'bench' || pose === 'incline') {
      var inclined = pose === 'incline';
      hip = [81,99];
      shoulder = inclined ? [46,79] : [42,99];
      bench(inclined ? [20,77] : [20,110], [81,110]);
      body(inclined ? [30,70] : [24,99], shoulder, hip);
      leg(hip,[113,99],[111,136],[125,136]);
      // The forearm remains upright in this side projection. The upper arm moves out of plane.
      hand = [shoulder[0] + 9 * Number(end), shoulder[1] - 44 + 30 * Number(end)];
      arm(shoulder, [hand[0],hand[1] + 22 - Number(end)], hand);
      weight(hand);
    } else if (pose === 'row' || pose === 'hinge' || pose === 'curl' || pose === 'squat' || pose === 'calf') {
      var bent = pose === 'row' || (pose === 'hinge' && end);
      var squat = pose === 'squat' && end;
      var rise = pose === 'calf' && end;
      hip = squat ? [45,102] : bent ? [48,78] : [66,rise ? 64 : 71];
      shoulder = squat ? [65,68] : bent ? [81,57] : [66,hip[1]-39];
      body(squat ? [74,52] : bent ? [96,47] : [66,shoulder[1]-18], shoulder, hip);
      knee = squat ? [80,100] : bent ? [72,102] : [66,hip[1]+32];
      leg(hip,knee,[66,rise ? 127 : 135],[82,136],pose === 'squat' || pose === 'calf' || pose === 'hinge');
      if (pose === 'squat') {
        if (row.equipment === 'halter') {
          arm(shoulder,[79,shoulder[1]+17],[82,shoulder[1]-3]);
          weight([82,shoulder[1]-3]);
        } else arm(shoulder,[88,shoulder[1]],[110,shoulder[1]]);
      } else if (pose === 'calf') {
        arm(shoulder,[67,shoulder[1]+21],[78,hip[1]]);
        if (row.equipment === 'maquina') line([[50,shoulder[1]-8],[76,shoulder[1]-8]],6,steel);
      } else {
        var rowPull = pose === 'row' && end;
        hand = rowPull ? [70,77] : bent ? [81,101] : pose === 'curl' && end ? [80,37] : [76,75];
        arm(shoulder,rowPull ? [58,58] : bent ? [81,79] : [67,54],hand);
        weight(hand);
      }
    } else if (pose === 'raise' || pose === 'press' || pose === 'pull') {
      var standing = pose === 'raise', high = pose === 'pull' ? !end : end;
      var y = standing ? 32 : 61;
      if (!standing) bench([49,111],[101,111]);
      body([75,y-18],[75,y],[75,y+39],true);
      [-1,1].forEach(function (sign) {
        function pt(x, dy) { return [75+sign*x,y+dy]; }
        leg(pt(6,39),pt(14,standing ? 71 : 42),[75+sign*15,135],[75+sign*25,136]);
        var low = pose === 'pull' ? 3 : -9;
        hand = standing ? (end ? pt(55,3) : pt(19,43)) : high ? pt(24,-42) : pt(29,low);
        arm(pt(13,0),standing ? (end ? pt(34,0) : pt(17,22)) : high ? pt(19,-21) : pt(29,low+19),hand);
        if (pose !== 'pull' && row.equipment !== 'barra') weight(hand);
      });
      if (pose === 'pull') {
        line([[75,3],[75,hand[1]]],2,steel);
        line([[34,hand[1]],[116,hand[1]]],5,steel);
        line([[51,94],[99,94]],6,steel);
      } else if (row.equipment === 'barra') barbell([75,hand[1]],0,48,hand[0]-75);
    } else if (pose === 'prone') {
      bench([24,98],[92,98]);
      body([16,84],[34,87],[70,87]);
      arm([34,87],[25,106],[10,116]);
      ankle = end ? [102,52] : [135,87];
      leg([70,87],[102,87],ankle,end ? [113,50] : [137,99],true);
      dot(end ? [110,60] : [128,79], 7, steel);
    } else if (pose === 'legPress') {
      var angled = row.slug === 'leg-press-45';
      hip = [60,105];
      line([[11,81],[52,116],[79,116]],7,steel);
      body([20,67],[33,78],hip);
      arm([33,78],[34,99],[49,112]);
      knee = angled ? (end ? [78,75] : [49,73]) : (end ? [93,99] : [80,78]);
      ankle = angled ? (end ? [105,55] : [82,77]) : (end ? [125,106] : [99,105]);
      leg(hip,knee,ankle,[ankle[0]-(angled ? 10 : 0),ankle[1]-12],true);
      var x = ankle[0]+6, y0 = ankle[1]-6;
      line([[x-(angled ? 22 : 0),y0-22],[x+(angled ? 15 : 0),y0+15]],6,steel);
    } else if (pose === 'seatedRow' || pose === 'extend' || pose === 'flex') {
      var rowing = pose === 'seatedRow';
      var straight = pose === 'extend' ? end : !end;
      hip = [46,100];
      bench([28,111],[74,111]);
      if (!rowing) line([[34,60],[34,108]],6,steel);
      body([46,43],[46,61],hip);
      ankle = rowing ? [110,102] : straight ? [113,100] : [80,134];
      leg(hip,[80,rowing ? 91 : 100],ankle,rowing || straight ? [115,87] : [94,136],!rowing);
      if (rowing) {
        var wide = row.slug === 'remada-baixa-pegada-aberta';
        hand = wide ? (end ? [62,74] : [87,69]) : (end ? [61,81] : [88,73]);
        var attach = wide ? hand : offset(hand,8,0);
        line([attach,[142,86]],3,steel);
        arm([46,61],end ? (wide ? [38,73] : [39,82]) : [67,65],hand);
        // Front detail of the handle and both hands, hidden in profile.
        if (wide) {
          dot(hand,3.5,copper);
          line([[78,23],[144,23]],4,steel);
          line([[91,23],[91,17]],7,ink);
          line([[131,23],[131,17]],7,ink);
          [91,131].forEach(function (x) { line([[x-3,23],[x+3,23]],6,copper); });
        } else {
          line([offset(hand,0,-6),attach,offset(hand,0,6)],3,steel);
          line([[100,30],[111,10],[122,30],[100,30]],4,steel);
          [100,122].forEach(function (x) {
            line([[x,17],[x,32]],4,ink);
            line([[x,21],[x,27]],7,copper);
          });
        }
        line([[111,wide ? 23 : 10],[111,3]],2,steel);
      } else {
        arm([46,61],[45,82],[53,103]);
        var side = pose === 'extend' ? 9 : -9;
        dot(straight ? [105,100-side] : [80+side,127],7,steel);
      }
    } else {
      throw new Error('Posição desconhecida: ' + row.slug);
    }
    return '<svg viewBox="0 -6 150 156" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      parts.join('') + '</svg>';
  }

  function thumbnail(item, h) {
    var row = find(item);
    if (!row || !movements.has(row.slug)) return null;
    var mini = h('span', { class: 'exercise-mini', 'aria-hidden': 'true' });
    mini.innerHTML = frame(row, true, true); // Only trusted local drawing primitives, never catalog strings.
    return mini;
  }

  function muscleLevels(row) {
    var entries = [{ group: row.group, sets: 3 }].concat(row.secondary.map(function (g) { return { group: g, sets: 1 }; }));
    return root.ShapeBody.levels(entries);
  }

  function muscleDetail(row, h) {
    var images = [];
    if (row.slug === 'supino-inclinado-barra') {
      images.push(h('img', { class: 'guide-anatomy', src: 'assets/guide-supino-inclinado-barra.webp',
        alt: 'Supino com barra no banco inclinado. Peitorais em destaque.', width: '720', height: '720' }));
    }
    if (root.ShapeBody) {
      var levels = muscleLevels(row);
      var viewer = root.ShapeMuscleView && root.ShapeMuscleView.create(levels);
      images.unshift(viewer || root.ShapeBody.create(levels));
    }
    return h('div', { class: 'guide-muscles' }, h('p', {},
      h('strong', { text: 'Principal · ' + row.group }),
      row.secondary.length ? h('span', { text: 'Também trabalha ' + row.secondary.join(', ') }) : null), images);
  }

  // Only movements with a continuous path defined at the joints get a player.
  function demo(row, h) {
    var pose = movements.get(row.slug).pose;
    if (row.slug !== 'agachamento-livre' && pose !== 'bench' && pose !== 'incline' &&
        !/^(supino-(reto|inclinado|declinado)-smith|rosca-punho(-inversa|-halter|-polia)?|prancha-copenhagen)$/.test(row.slug)) return null;
    var display = h('div', { class: 'guide-animation', 'aria-hidden': 'true' });
    var cycle = 0, last = 0, token = 0;
    var length = row.slug === 'prancha-copenhagen' ? 5800 : 3600;
    function stop() {
      if (token) root.cancelAnimationFrame(token);
      token = last = 0;
      play.textContent = 'Reproduzir';
    }
    function draw(progress) {
      display.innerHTML = frame(row, progress);
      slider.value = Math.round(100 * progress);
    }
    function tick(now) {
      if (!display.isConnected || !display.getClientRects().length || root.document.hidden) return stop();
      if (last) cycle = Math.min(1, cycle + Math.min(100, now - last) / length);
      last = now;
      var descent = row.slug === 'prancha-copenhagen' ? 0.30 : 0.46;
      var phase = Math.min(1, Math.min(cycle, 1 - cycle) / descent);
      draw((1 - Math.cos(Math.PI * phase)) / 2);
      if (cycle >= 1) return stop();
      token = root.requestAnimationFrame(tick);
    }
    var play = h('button', { class: 'btn-text', type: 'button', text: 'Reproduzir', onclick: function () {
      if (token) return stop();
      if (cycle >= 1) cycle = 0;
      play.textContent = 'Pausar';
      token = root.requestAnimationFrame(tick);
    } });
    var slider = h('input', { type: 'range', min: '0', max: '100', value: '0', 'aria-label': 'Posição no movimento',
      oninput: function () {
        stop();
        var progress = Number(slider.value) / 100;
        cycle = Math.acos(1 - 2 * progress) / Math.PI * (row.slug === 'prancha-copenhagen' ? 0.30 : 0.46);
        draw(progress);
      } });
    draw(0);
    return h('div', { class: 'guide-player' }, display, h('div', { class: 'guide-playback' }, play, slider));
  }

  // Explicit families, never automatic equipment substitutions. Keep each
  // variation's name, history, load, instructions and illustration separate.
  var families = new Map();
  var bySlug = new Map(rows.map(function (row) { return [row.slug, row]; }));
  [
    'supino-reto-barra supino-reto-halter supino-reto-smith supino-maquina supino-reto-polia supino-reto-halter-pegada-neutra supino-unilateral-halter',
    'supino-inclinado-barra supino-inclinado-halter supino-inclinado-maquina supino-inclinado-smith supino-inclinado-polia supino-inclinado-halter-pegada-neutra',
    'supino-declinado-barra supino-declinado-halter supino-declinado-maquina supino-declinado-smith',
    'supino-pegada-fechada supino-fechado-halter supino-fechado-smith',
    'supino-chao-barra supino-chao-halter',
    'supino-polia supino-elastico',
    'crucifixo-reto-halter crucifixo-reto-polia crucifixo-maquina',
    'crucifixo-inclinado-halter crucifixo-inclinado-polia',
    'crucifixo-declinado-halter crucifixo-declinado-polia',
    'crossover crossover-polia-baixa crucifixo-polia-media crucifixo-unilateral-polia',
    'flexao-de-bracos flexao-inclinada flexao-declinada flexao-ajoelhada flexao-com-palmas flexao-diamante',
    'mergulho-paralelas mergulho-assistido mergulho-maquina paralelas-triceps',
    'pullover-halter pullover-barra pullover-maquina',
    'puxada-alta-pronada puxada-neutra puxada-supinada puxada-unilateral-polia puxada-maquina puxada-elastico',
    'barra-fixa barra-fixa-supinada barra-fixa-neutra barra-fixa-assistida barra-fixa-com-peso',
    'remada-curvada-barra remada-curvada-halter remada-curvada-smith remada-curvada-polia remada-curvada-supinada remada-curvada-supinada-halter',
    'remada-unilateral-halter remada-unilateral-kettlebell remada-unilateral-polia remada-unilateral-maquina',
    'remada-apoiada-halter remada-apoiada-barra',
    'remada-baixa-triangulo remada-baixa-pegada-aberta remada-maquina remada-elastico',
    'remada-invertida remada-trx',
    'hiperextensao-lombar extensao-lombar-maquina',
    'desenvolvimento-barra desenvolvimento-halter desenvolvimento-em-pe-barra desenvolvimento-em-pe-halter desenvolvimento-smith desenvolvimento-maquina desenvolvimento-polia desenvolvimento-kettlebell desenvolvimento-unilateral-halter',
    'push-press push-press-halter',
    'elevacao-lateral-halter elevacao-lateral-polia elevacao-lateral-maquina elevacao-lateral-elastico elevacao-lateral-sentado-halter elevacao-lateral-inclinada',
    'elevacao-em-y elevacao-em-y-polia',
    'elevacao-frontal-halter elevacao-frontal-barra elevacao-frontal-polia elevacao-frontal-anilha',
    'crucifixo-invertido-maquina crucifixo-invertido-halter crucifixo-invertido-polia crucifixo-invertido-elastico',
    'remada-alta-barra remada-alta-polia remada-alta-halter remada-alta-smith',
    'rotacao-externa-polia rotacao-externa-halter',
    'encolhimento-halter encolhimento-barra encolhimento-smith encolhimento-maquina encolhimento-polia',
    'rosca-direta-barra rosca-direta-barra-w rosca-direta-halter rosca-direta-polia rosca-alternada-halter rosca-unilateral-polia rosca-maquina rosca-elastico',
    'rosca-martelo-halter rosca-martelo-cruzada rosca-martelo-polia rosca-martelo-inclinada',
    'rosca-scott-barra rosca-scott-barra-w rosca-scott-halter rosca-scott-maquina rosca-scott-polia rosca-scott-martelo',
    'rosca-concentrada rosca-concentrada-polia',
    'rosca-21 rosca-21-halter rosca-21-polia',
    'rosca-spider rosca-spider-barra rosca-spider-barra-w',
    'rosca-drag rosca-drag-halter',
    'triceps-pulley-corda triceps-pulley-barra triceps-pulley-barra-v triceps-pulley-inverso triceps-pulley-unilateral',
    'triceps-testa-barra-w triceps-testa-barra-reta triceps-testa-halter triceps-testa-polia triceps-testa-unilateral-halter',
    'triceps-frances-halter triceps-frances-unilateral triceps-frances-barra-w triceps-frances-polia triceps-frances-barra-reta',
    'triceps-coice-halter triceps-coice-polia',
    'rosca-punho rosca-punho-halter rosca-punho-atras rosca-punho-polia',
    'rosca-punho-inversa rosca-punho-inversa-halter rosca-punho-inversa-polia',
    'rosca-inversa-barra rosca-inversa-halter rosca-inversa-polia',
    'abdominal-supra abdominal-crunch-polia abdominal-maquina abdominal-declinado abdominal-com-peso abdominal-na-bola',
    'abdominal-prancha prancha-alta',
    'elevacao-de-pernas-na-barra elevacao-de-joelhos-na-barra elevacao-de-pernas-no-apoio',
    'giro-russo giro-russo-halter',
    'flexao-lateral-halter flexao-lateral-polia',
    'agachamento-livre agachamento-smith agachamento-com-halteres agachamento-peso-corporal agachamento-no-banco',
    'agachamento-frontal agachamento-frontal-halter agachamento-frontal-smith',
    'agachamento-goblet agachamento-goblet-kettlebell',
    'agachamento-sumo agachamento-sumo-barra agachamento-sumo-smith agachamento-sumo-kettlebell',
    'agachamento-bulgaro agachamento-bulgaro-barra agachamento-bulgaro-smith agachamento-bulgaro-peso-corporal',
    'leg-press-45 leg-press-horizontal leg-press-unilateral',
    'cadeira-extensora cadeira-extensora-unilateral',
    'afundo afundo-barra afundo-smith afundo-peso-corporal',
    'passada passada-barra passada-peso-corporal',
    'recuo recuo-barra recuo-smith recuo-peso-corporal',
    'afundo-lateral afundo-lateral-halter',
    'subida-no-banco subida-no-banco-barra subida-no-banco-peso-corporal',
    'thruster thruster-halter',
    'mesa-flexora mesa-flexora-unilateral cadeira-flexora cadeira-flexora-unilateral flexora-em-pe flexora-na-bola',
    'stiff-barra stiff-halter stiff-smith stiff-unilateral stiff-unilateral-barra',
    'levantamento-terra-romeno terra-romeno-halter terra-romeno-smith terra-romeno-kettlebell',
    'levantamento-terra levantamento-terra-halter levantamento-terra-kettlebell levantamento-terra-hexagonal',
    'levantamento-terra-sumo levantamento-terra-sumo-halter levantamento-terra-sumo-kettlebell',
    'elevacao-pelvica elevacao-pelvica-maquina elevacao-pelvica-smith elevacao-pelvica-halter elevacao-pelvica-peso-corporal elevacao-pelvica-unilateral',
    'ponte-de-gluteo ponte-de-gluteo-barra ponte-de-gluteo-halter',
    'gluteo-coice-polia gluteo-maquina gluteo-quatro-apoios',
    'cadeira-abdutora abducao-polia abducao-quatro-apoios',
    'cadeira-adutora aducao-polia',
    'panturrilha-em-pe panturrilha-em-pe-halter panturrilha-smith panturrilha-unilateral-halter panturrilha-peso-corporal panturrilha-no-hack',
    'panturrilha-sentado panturrilha-sentado-halter panturrilha-sentado-barra',
  ].forEach(function (line) {
    var family = line.split(' ').map(function (slug) { return bySlug.get(slug); }).filter(Boolean);
    family.forEach(function (row) {
      if (families.has(row.slug)) throw new Error('Família duplicada: ' + row.slug);
      families.set(row.slug, family);
    });
  });

  function variants(row) {
    return (families.get(row.slug) || []).filter(function (other) { return other.slug !== row.slug; });
  }

  // Keep saved spellings independent. Only the connector and plural forms
  // that replace a public picker row can stand in for that row here, too.
  function variantChoices(row, saved) {
    var others = variants(row);
    if (!others.length || !saved || !saved.length) {
      return others.map(function (other) { return { row: other, item: other }; });
    }
    var titles = new Set(others.map(function (other) { return C.exerciseSpelling(other.name); }));
    var names = new Map();
    (saved || []).forEach(function (entry) {
      if (!titles.has(C.exerciseSpelling(entry.name))) return;
      var other = find(entry);
      if (!other || !others.includes(other)) return;
      if (!names.has(other)) names.set(other, new Map());
      var key = C.fold(entry.name);
      if (!names.get(other).has(key)) names.get(other).set(key, entry);
    });
    var choices = [];
    others.forEach(function (other) {
      var entries = names.has(other) ? Array.from(names.get(other).values()) : [other];
      entries.sort(function (a, b) {
        return Number(C.sameName(b.name, other.name)) - Number(C.sameName(a.name, other.name)) ||
          a.name.localeCompare(b.name, 'pt-BR');
      });
      entries.forEach(function (entry) { choices.push({ row: other, item: entry }); });
    });
    return choices;
  }

  function variantPicker(row, h, onPreview, saved) {
    if (!onPreview) return null;
    var others = variantChoices(row, saved);
    if (!others.length) return null;
    var list = h('div', { class: 'guide-choices', hidden: true });
    var toggle = h('button', {
      class: 'btn-text guide-variants', type: 'button', text: 'Variações (' + others.length + ')',
      'aria-expanded': 'false', onclick: function () {
        if (!list.childElementCount) {
          others.forEach(function (choice) {
            var other = choice.row, entry = choice.item;
            list.appendChild(h('button', {
              type: 'button', class: 'guide-variant', 'aria-label': 'Ver ' + entry.name,
              onclick: function () { onPreview(other, entry); },
            }, thumbnail(other, h), h('span', {}, entry.name,
              h('small', { text: C.exerciseMeta({ equipment: other.equipment }) }))));
          });
        }
        list.hidden = !list.hidden;
        toggle.setAttribute('aria-expanded', String(!list.hidden));
        if (!list.hidden) list.firstElementChild.scrollIntoView({ block: 'nearest' });
      },
    });
    return { toggle: toggle, list: list };
  }

  function content(row, h, onPreview, saved) {
    var movement = movements.get(row.slug);
    var info = h('div', { class: 'exercise-info' },
      h('div', { class: 'muscle-key' },
        h('p', {}, 'Principal', h('strong', { text: row.group })),
        row.secondary.length ? h('p', {}, 'Também trabalha', h('strong', { text: row.secondary.join(', ') })) : null));
    if (root.ShapeBody) {
      var map = root.ShapeBody.create(muscleLevels(row));
      map.setAttribute('aria-hidden', 'true'); // The adjacent text explains the two intensities.
      info.prepend(map);
    }
    if (!movement) return info;
    var poses = h('div', { class: 'exercise-poses' });
    var isHold = ['abdominal-prancha', 'prancha-alta', 'prancha-lateral', 'abdominal-canoa',
      'agachamento-isometrico', 'suspensao-na-barra', 'pinca-com-anilha', 'prancha-copenhagen'].includes(row.slug);
    var labels = isHold ? ['Preparação', 'Sustentação'] : ['Início', 'Movimento'];
    labels.forEach(function (label, index) {
      var figure = h('figure');
      figure.innerHTML = frame(row, index === 1);
      figure.appendChild(h('figcaption', { text: label }));
      poses.appendChild(figure);
    });
    var grip = {
      'rosca-martelo-halter': 'Mantenha as palmas voltadas uma para a outra.',
      'rosca-inversa-barra': 'Comece com as palmas para trás.',
      'rosca-inversa-halter': 'Comece com as palmas para trás.',
      'rosca-direta-barra': 'Comece com as palmas para a frente.',
      'rosca-direta-halter': 'Comece com as palmas para a frente.',
      'puxada-supinada': 'Vire as palmas para você.',
      'puxada-alta-pronada': 'Vire as palmas para a frente.',
      'barra-fixa': 'Vire as palmas para a frente.',
      'barra-fixa-supinada': 'Vire as palmas para você.',
      'barra-fixa-neutra': 'Mantenha as palmas voltadas uma para a outra.',
      'remada-curvada-supinada': 'Segure a barra com as palmas para a frente.',
      'agachamento-livre': 'Apoie a barra na parte alta das costas, abaixo do pescoço.',
      'agachamento-goblet': 'Segure o halter junto ao peito, na vertical.',
    }[row.slug];
    if (row.slug.endsWith('pegada-neutra')) grip = 'Mantenha as palmas voltadas uma para a outra.';
    var player = demo(row, h);
    var switcher = null;
    if (player) {
      player.hidden = true;
      switcher = h('button', { class: 'btn-text guide-demo-toggle', type: 'button', text: 'Ver movimento',
        'aria-expanded': 'false', onclick: function () {
          player.hidden = !player.hidden;
          poses.hidden = !player.hidden;
          switcher.textContent = player.hidden ? 'Ver movimento' : 'Comparar posições';
          switcher.setAttribute('aria-expanded', String(!player.hidden));
          if (!player.hidden) player.querySelector('button').focus({ preventScroll: true });
        } });
    }
    var alternatives = variantPicker(row, h, onPreview, saved);
    var actions = alternatives ? h('div', { class: 'guide-actions' }, switcher, alternatives.toggle) : switcher;
    return h('div', {}, info, poses, player, actions, alternatives && alternatives.list, h('ol', {}, movement.steps.map(function (step, i) {
      return h('li', { text: !i && grip ? step + ' ' + grip : step });
    })));
  }

  root.ShapeExerciseGuides = {
    library: rows, find: find, variants: variants, content: content, thumbnail: thumbnail, muscleDetail: muscleDetail, demo: demo,
    illustrated: function (row) { return movements.has(row.slug); },
  };
})(window, /* CATALOG */[]);
