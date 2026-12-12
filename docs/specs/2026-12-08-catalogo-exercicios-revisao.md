# Catálogo de exercícios — folha de revisão (Luan + Breno)

Data: 08/12/2026 · Fonte editável: `services/agent/src/agent/data/exercises.shape-br.csv` · 284 exercícios.
Spec: `docs/specs/2026-12-08-bloco2-exercicios-hevy-progressao.md` (PR 2A, só a parte de dados).

## Como revisar

Cada linha: **nome canônico** · apelidos em português · _apelidos em inglês (inclui a forma "Nome (Barbell)" de Hevy/Strong)_ · equipamento · músculos secundários.
★ = nome usado nos modelos de plano: **não pode mudar de grafia** (o histórico e os PRs são agrupados pelo nome). Se um nome ★ parecer estranho, a correção entra como apelido, nunca como renomeação.

O que conferir:

1. O nome é como se fala na academia? Falta alguma gíria comum?
2. O músculo **primário** está certo? Ele acende o mapa muscular (secundário conta meia série).
3. Algum apelido pode confundir com outro exercício? (Um apelido só pode apontar para um exercício.)
4. Falta algum exercício que vocês veem todo dia? Sobra algum que ninguém faz?

Para corrigir: marquem nesta folha ou digam "trocar X por Y"; eu edito o CSV e rodo `scripts/build_exercise_catalog.py`.

## Decisões de vocabulário

- Músculos: os 14 grupos do mapa muscular atual (`MUSCLE_GROUPS`). **Nenhum grupo novo foi criado.**
  - Abdutores (glúteo médio) → **Glúteos** (cadeira abdutora, abdução na polia, ostra, caminhada lateral).
  - Tibial anterior → **Panturrilhas** (não existe grupo "canela").
  - Pescoço: nenhum exercício incluído.
- Equipamento: `barra` (inclui barra W e barra hexagonal), `halter`, `maquina`, `polia`, `smith`, `peso_corporal`, `kettlebell`, `elastico`, `anilha`, `outro` (TRX, roda abdominal, bola suíça, trenó, hand grip, cinto de carga).
- Referência: free-exercise-db (licença **The Unlicense**, domínio público, commit `1932bd8`), só para nome em inglês e músculos. wger e listas do Hevy/Strong/FitFolio **não** foram usados.

## Entradas em que tínhamos menos certeza

Revisão online feita em 08/12/2026 (ExRx.net, estudos de EMG e convenção prática BR/Hevy). ✅ = confirmado como está; 🔧 = ajustado.

1. ✅ **Levantamento Terra** — primário Posteriores (a referência diz Lombar). Mantido.
2. 🔧 **Levantamento Terra Sumô** — primário Glúteos; secundários agora **Quadríceps, Adutores, Posteriores** (EMG de Escamilla et al.). Lombar saiu porque o limite é de 3 secundários.
3. ✅ **Levantamento Terra Barra Hexagonal** — primário Quadríceps. Mantido.
4. ✅ **Agachamento Sumô** — primário Glúteos, secundários Adutores e Quadríceps. Mantido.
5. 🔧 **Mergulho nas Paralelas** — continua em Peito (tronco inclinado, `chest dip`). O apelido `triceps dip` saiu daqui e foi para a nova entrada **Paralelas Tríceps** (tronco reto; primário Tríceps, secundários Peito e Ombros), com `mergulho triceps`, `paralela reta`, `tricep dip` e `triceps dip (bodyweight)`. `paralelas`, `paralela`, `mergulho` e `dips` continuam apontando para a versão de peito.
6. ✅ **Remada Alta** (barra/polia/halter/smith) — primário Ombros. Mantido.
7. ✅ **Rosca Inversa** (barra/polia/halter) — primário Antebraços. Mantido.
8. 🔧 **Abdominal Remador** — apelido em inglês `bent-knee v-up` adicionado, junto de `tuck up` e `seated tuck`.
9. ✅ **Apelidos curtos e genéricos** que casam sozinhos (voz e importação): `pulley` → Tríceps Pulley Barra, `terra` → Levantamento Terra, `stiff` → Stiff Barra, `lateral` → Elevação Lateral Halter, `frontal` → Elevação Frontal Halter, `crucifixo` → Crucifixo Reto Halter, `remada baixa` → Remada Baixa Triângulo, `puxada alta` → Puxada Alta Pronada, `agachamento` → Agachamento Livre, `panturrilha` → Panturrilha em Pé, `prancha` → Abdominal Prancha, `swing`, `coice`, `testa`, `frances`, `martelo`, `scott`, `concentrada`. Mantidos.
10. ✅ **`bench press`, `squat`, `deadlift`, `leg press`, `lat pulldown`, `chest press`** (inglês sem equipamento) apontam para a versão mais comum (barra ou máquina); a versão com parêntese — por exemplo `bench press (dumbbell)` — aponta para a variante certa. Mantido.
11. ✅ **Elevação de Tibial**, **Prancha Copenhagen**, **Rosca Bayesiana**, **Agachamento Pêndulo**, **Muscle Up**, **Arranco**, **Power Clean**, **Thruster**, **Wall Ball** e **Empurrar Trenó** — mantidos no catálogo.
12. ✅ **Hand Grip**, **Dead Bug**, **Face Pull**, **Pallof Press**, **JM Press**, **Push Press** — nome em inglês mantido.

Ainda falta a revisão do Luan e do Breno antes do merge.

## Contagem por grupo

| Grupo | Qtd | Grupo | Qtd |
|---|---|---|---|
| Peito | 37 | Abdômen | 32 |
| Costas | 33 | Quadríceps | 30 |
| Lombar | 4 | Posteriores | 18 |
| Ombros | 34 | Glúteos | 18 |
| Trapézio | 5 | Adutores | 3 |
| Bíceps | 25 | Panturrilhas | 9 |
| Tríceps | 23 | Antebraços | 13 |

A spec previa cerca de 350. Parei em 284 para não inventar variantes raras: cada item a mais é mais revisão e mais chance de nome errado. Se faltar algo, é só pedir.

## Lista completa por músculo primário

### Peito (37)

- ★ **Supino Reto Barra** · supino reto, supino com barra, supino reto com barra · _barbell bench press, bench press, bench press (barbell), flat bench press_ · barra · sec.: Tríceps, Ombros
- ★ **Supino Reto Halter** · supino com halteres, supino reto com halteres, supino halter · _dumbbell bench press, bench press (dumbbell), flat dumbbell press_ · halter · sec.: Tríceps, Ombros
- **Supino Reto Halter Pegada Neutra** · supino neutro, supino halter neutro, supino martelo · _neutral grip dumbbell bench press, bench press (neutral grip dumbbell)_ · halter · sec.: Tríceps, Ombros
- **Supino Unilateral Halter** · supino unilateral, supino com um halter · _single arm dumbbell bench press, one arm dumbbell bench press_ · halter · sec.: Tríceps, Abdômen
- **Supino Inclinado Barra** · supino inclinado, supino inclinado com barra · _incline bench press, incline bench press (barbell), barbell incline bench press_ · barra · sec.: Ombros, Tríceps
- ★ **Supino Inclinado Halter** · supino inclinado com halteres, supino inclinado halteres · _incline dumbbell press, incline bench press (dumbbell), incline dumbbell bench press_ · halter · sec.: Ombros, Tríceps
- **Supino Declinado Barra** · supino declinado, supino declinado com barra · _decline bench press, decline bench press (barbell), barbell decline bench press_ · barra · sec.: Tríceps, Ombros
- **Supino Declinado Halter** · supino declinado com halteres · _decline dumbbell press, decline bench press (dumbbell)_ · halter · sec.: Tríceps, Ombros
- ★ **Supino Máquina** · supino na maquina, supino reto maquina, supino articulado, supino reto articulado · _chest press, machine chest press, chest press (machine), machine bench press_ · máquina · sec.: Tríceps, Ombros
- ★ **Supino Inclinado Máquina** · supino inclinado na maquina, supino inclinado articulado · _incline chest press (machine), incline machine press, incline chest press_ · máquina · sec.: Ombros, Tríceps
- **Supino Declinado Máquina** · supino declinado na maquina, supino declinado articulado · _decline chest press (machine), decline machine press_ · máquina · sec.: Tríceps
- **Supino Reto Smith** · supino no smith, supino smith, supino reto no smith · _smith machine bench press, bench press (smith machine)_ · smith · sec.: Tríceps, Ombros
- **Supino Inclinado Smith** · supino inclinado no smith · _incline bench press (smith machine), smith machine incline bench press_ · smith · sec.: Ombros, Tríceps
- **Supino Declinado Smith** · supino declinado no smith · _decline bench press (smith machine), smith machine decline press_ · smith · sec.: Tríceps
- **Supino na Polia** · supino no cabo, supino em pe na polia · _cable chest press, chest press (cable)_ · polia · sec.: Tríceps, Ombros
- **Supino com Elástico** · supino elastico, empurrar com elastico · _band chest press, chest press (band)_ · elástico · sec.: Tríceps
- **Crucifixo Reto Halter** · crucifixo, crucifixo reto, crucifixo com halteres · _dumbbell fly, dumbbell flyes, chest fly (dumbbell), flat dumbbell fly_ · halter · sec.: Ombros
- **Crucifixo Inclinado Halter** · crucifixo inclinado, crucifixo inclinado com halteres · _incline dumbbell fly, incline chest fly (dumbbell), incline dumbbell flyes_ · halter · sec.: Ombros
- **Crucifixo Declinado Halter** · crucifixo declinado · _decline dumbbell fly, decline chest fly (dumbbell)_ · halter
- ★ **Crucifixo Máquina** · voador, crucifixo na maquina, fly maquina, peitoral na maquina · _pec deck, butterfly, chest fly (machine), machine fly, pec deck fly_ · máquina · sec.: Ombros
- **Crossover** · crossover polia alta, crucifixo polia alta, cross over, crucifixo no cabo · _cable crossover, cable fly, chest fly (cable), high to low cable fly_ · polia · sec.: Ombros
- **Crossover Polia Baixa** · crucifixo polia baixa, crossover de baixo para cima, crossover baixo · _low cable crossover, low to high cable fly, low cable fly_ · polia · sec.: Ombros
- **Crucifixo Polia Média** · crossover polia media, crucifixo polia na altura do peito · _mid cable fly, standing cable fly_ · polia · sec.: Ombros
- **Crucifixo Reto Polia** · crucifixo deitado na polia, crucifixo no banco com cabo · _flat bench cable fly, lying cable fly_ · polia · sec.: Ombros
- **Crucifixo Inclinado Polia** · crucifixo inclinado no cabo, crucifixo inclinado na polia · _incline cable fly, incline cable flyes_ · polia · sec.: Ombros
- **Flexão de Braços** · flexao, flexao de braco, apoio, flexao no solo · _push up, push-up, pushup, push ups_ · peso corporal · sec.: Tríceps, Ombros
- **Flexão Inclinada** · flexao com maos elevadas, flexao no banco · _incline push up, incline push-up_ · peso corporal · sec.: Tríceps, Ombros
- **Flexão Declinada** · flexao com pes elevados, flexao pes no banco · _decline push up, decline push-up_ · peso corporal · sec.: Ombros, Tríceps
- **Flexão Ajoelhada** · flexao de joelhos, flexao com joelhos no chao · _knee push up, kneeling push up_ · peso corporal · sec.: Tríceps
- **Flexão com Palmas** · flexao explosiva, flexao pliometrica · _clap push up, plyometric push up_ · peso corporal · sec.: Tríceps, Ombros
- **Mergulho nas Paralelas** · paralelas, paralela, mergulho, mergulho paralelas · _dips, dip, chest dip, parallel bar dip_ · peso corporal · sec.: Tríceps, Ombros
- **Mergulho Assistido** · paralela no graviton, paralela assistida, mergulho no graviton · _assisted dip, assisted dip (machine)_ · máquina · sec.: Tríceps, Ombros
- **Pullover Halter** · pullover, pull over, pullover com halter · _dumbbell pullover, pullover (dumbbell), straight arm dumbbell pullover_ · halter · sec.: Costas, Tríceps
- **Supino Inclinado Halter Pegada Neutra** · supino inclinado neutro, supino inclinado martelo · _incline neutral grip dumbbell press, incline dumbbell press (neutral grip)_ · halter · sec.: Tríceps, Ombros
- **Supino Fechado Halter** · supino com halteres juntos, supino squeeze · _squeeze press, close grip dumbbell press, dumbbell squeeze press_ · halter · sec.: Tríceps
- **Crucifixo Unilateral Polia** · crossover unilateral, crucifixo unilateral no cabo · _single arm cable crossover, single arm cable fly_ · polia · sec.: Ombros
- **Pullover Barra** · pullover com barra, pullover barra w · _barbell pullover, pullover (barbell)_ · barra · sec.: Costas, Tríceps

### Costas (33)

- ★ **Puxada Alta Pronada** · puxada frontal, puxador, pulley frente, puxada aberta, puxada alta, puxada pela frente · _lat pulldown, pulldown, lat pulldown (cable), wide grip lat pulldown_ · polia · sec.: Bíceps, Ombros
- ★ **Puxada Neutra** · puxada triangulo, puxada pegada neutra, puxada com triangulo, puxada fechada · _close grip lat pulldown, neutral grip lat pulldown, lat pulldown (neutral grip), v bar pulldown_ · polia · sec.: Bíceps
- **Puxada Supinada** · puxada pegada invertida, puxada inversa, puxada pegada supinada · _reverse grip lat pulldown, underhand lat pulldown, lat pulldown (underhand)_ · polia · sec.: Bíceps
- **Puxada Unilateral Polia** · puxada unilateral, puxada com uma mao · _single arm lat pulldown, one arm lat pulldown_ · polia · sec.: Bíceps
- **Puxada Atrás da Nuca** · puxada por tras, puxada nuca, puxada atras · _behind the neck lat pulldown, behind the neck pulldown_ · polia · sec.: Bíceps, Ombros
- **Puxada Máquina** · puxada articulada, pulldown articulado, puxada na maquina · _machine lat pulldown, lat pulldown (machine)_ · máquina · sec.: Bíceps
- **Puxada com Elástico** · puxada elastico, puxador com elastico · _band lat pulldown, lat pulldown (band)_ · elástico · sec.: Bíceps
- ★ **Barra Fixa** · barra fixa pronada, barra pronada, barra fixa aberta, barra livre · _pull up, pull-up, pullup, pull ups, wide grip pull up_ · peso corporal · sec.: Bíceps, Ombros
- **Barra Fixa Supinada** · barra supinada, barra pegada supinada, barra fixa invertida · _chin up, chin-up, chinup, chin ups_ · peso corporal · sec.: Bíceps
- **Barra Fixa Neutra** · barra pegada neutra, barra neutra · _neutral grip pull up, neutral grip pull-up, hammer grip pull up_ · peso corporal · sec.: Bíceps
- **Barra Fixa Assistida** · barra no graviton, graviton, gravitron, barra assistida · _assisted pull up, assisted pull up (machine), assisted chin up_ · máquina · sec.: Bíceps
- ★ **Remada Curvada Barra** · remada curvada, remada curvada pronada, remada com barra, remada curvada com barra · _bent over row, barbell row, bent over row (barbell), barbell bent over row_ · barra · sec.: Bíceps, Lombar, Ombros
- **Remada Curvada Supinada** · remada supinada, remada curvada pegada invertida, remada yates · _reverse grip barbell row, underhand barbell row, yates row_ · barra · sec.: Bíceps, Lombar
- **Remada Curvada Halter** · remada curvada com halteres, remada curvada halteres · _bent over row (dumbbell), dumbbell bent over row, bent over dumbbell row_ · halter · sec.: Bíceps, Ombros
- **Remada Pendlay** · pendlay, remada pendlay barra · _pendlay row, pendlay row (barbell)_ · barra · sec.: Bíceps, Lombar
- **Remada Curvada Smith** · remada no smith, remada curvada no smith · _smith machine row, bent over row (smith machine)_ · smith · sec.: Bíceps
- ★ **Remada Unilateral Halter** · serrote, remada serrote, remada unilateral, remada com halter, remada unilateral com halter · _one arm dumbbell row, dumbbell row, single arm dumbbell row, dumbbell row (single arm)_ · halter · sec.: Bíceps, Ombros
- **Remada Apoiada Halter** · remada no banco inclinado, remada inclinada com halteres, remada apoiada · _chest supported row, chest supported dumbbell row, incline dumbbell row_ · halter · sec.: Bíceps, Ombros
- ★ **Remada Baixa Triângulo** · remada baixa, remada sentada, remada no triangulo, remada baixa com triangulo · _seated cable row, seated row, cable row, seated cable row (v grip)_ · polia · sec.: Bíceps, Trapézio
- **Remada Baixa Pegada Aberta** · remada baixa barra, remada baixa pronada, remada baixa aberta · _wide grip seated cable row, seated cable row (wide grip)_ · polia · sec.: Ombros, Bíceps
- **Remada Unilateral Polia** · remada unilateral no cabo, remada baixa unilateral, remada unilateral sentada · _single arm cable row, one arm cable row_ · polia · sec.: Bíceps
- ★ **Remada Máquina** · remada articulada, remada sentada maquina, remada na maquina · _machine row, seated machine row, seated row (machine), row (machine)_ · máquina · sec.: Bíceps, Ombros
- **Remada Unilateral Máquina** · remada articulada unilateral, remada maquina unilateral · _single arm machine row, one arm machine row_ · máquina · sec.: Bíceps
- **Remada Cavalinho** · cavalinho, remada t, remada no cavalinho, remada barra t · _t bar row, t-bar row, t bar row (machine), landmine row_ · máquina · sec.: Bíceps, Lombar
- **Remada Invertida** · remada australiana, remada no smith com peso corporal · _inverted row, australian pull up, bodyweight row_ · peso corporal · sec.: Bíceps
- **Remada no TRX** · remada trx, remada suspensa · _trx row, suspension row, ring row_ · outro · sec.: Bíceps
- **Remada com Elástico** · remada elastico, remada sentada com elastico · _band row, resistance band row, seated band row_ · elástico · sec.: Bíceps
- ★ **Pulldown Braço Estendido** · pullover na polia, pullover polia, puxada braco estendido, pulldown bracos estendidos, pulldown corda · _straight arm pulldown, straight arm lat pulldown, straight arm pulldown (cable), rope straight arm pulldown_ · polia
- **Pullover Máquina** · pullover na maquina, pullover articulado · _machine pullover, pullover (machine)_ · máquina · sec.: Peito
- **Barra Fixa com Peso** · barra com cinto de carga, barra fixa com carga, barra lastrada · _weighted pull up, weighted pull-up, pull up (weighted)_ · outro · sec.: Bíceps
- **Muscle Up** · muscle-up na barra, subida na barra · _muscle up (bar), bar muscle up, ring muscle up_ · peso corporal · sec.: Tríceps, Peito
- **Remada Meadows** · remada cavalinho unilateral, remada unilateral barra t, meadows · _meadows row, one arm landmine row, single arm t bar row_ · barra · sec.: Bíceps, Ombros
- **Remada Renegada** · remada em prancha, remada com halter na prancha · _renegade row, renegade rows, plank row_ · halter · sec.: Abdômen, Bíceps

### Lombar (4)

- **Hiperextensão Lombar** · extensao lombar, hiperextensao, banco romano, lombar no banco romano, lombar no banco · _back extension, hyperextension, hyperextensions, back extension (bodyweight)_ · peso corporal · sec.: Glúteos, Posteriores
- **Extensão Lombar Máquina** · lombar maquina, lombar na maquina, extensora lombar · _back extension (machine), machine back extension_ · máquina · sec.: Glúteos
- **Superman** · super homem, extensao lombar no solo · _superman hold, prone back extension_ · peso corporal · sec.: Glúteos
- **Levantamento Terra Parcial** · terra no rack, terra parcial, terra parcial no rack · _rack pull, rack pulls, rack pull (barbell)_ · barra · sec.: Glúteos, Posteriores, Trapézio

### Ombros (34)

- ★ **Desenvolvimento Halter** · desenvolvimento com halteres, desenvolvimento sentado halter, desenvolvimento halteres · _dumbbell shoulder press, shoulder press (dumbbell), seated dumbbell press, dumbbell overhead press_ · halter · sec.: Tríceps
- **Desenvolvimento Barra** · desenvolvimento com barra, desenvolvimento militar, desenvolvimento pela frente, militar, desenvolvimento em pe · _overhead press, military press, overhead press (barbell), barbell shoulder press, ohp_ · barra · sec.: Tríceps, Trapézio
- **Desenvolvimento Atrás da Nuca** · desenvolvimento por tras, desenvolvimento nuca · _behind the neck press, behind the neck shoulder press_ · barra · sec.: Tríceps, Trapézio
- ★ **Desenvolvimento Máquina** · desenvolvimento articulado, desenvolvimento na maquina · _shoulder press (machine), machine shoulder press_ · máquina · sec.: Tríceps
- **Desenvolvimento Smith** · desenvolvimento no smith · _shoulder press (smith machine), smith machine shoulder press, smith machine overhead press_ · smith · sec.: Tríceps
- **Desenvolvimento Arnold** · arnold, desenvolvimento arnold com halteres · _arnold press, arnold press (dumbbell), arnold dumbbell press_ · halter · sec.: Tríceps
- **Desenvolvimento Kettlebell** · desenvolvimento com kettlebell, desenvolvimento unilateral kettlebell · _kettlebell press, kettlebell shoulder press, overhead press (kettlebell)_ · kettlebell · sec.: Tríceps
- **Desenvolvimento Landmine** · desenvolvimento na barra t, landmine · _landmine press, single arm landmine press_ · barra · sec.: Peito, Tríceps
- **Push Press** · desenvolvimento com impulso, desenvolvimento com impulsao · _push press (barbell), barbell push press_ · barra · sec.: Tríceps, Quadríceps
- ★ **Elevação Lateral Halter** · elevacao lateral, lateral, elevacao lateral com halteres, elevacao lateral unilateral halter · _lateral raise, dumbbell lateral raise, lateral raise (dumbbell), side lateral raise_ · halter · sec.: Trapézio
- ★ **Elevação Lateral Polia** · elevacao lateral no cabo, elevacao lateral unilateral polia, lateral na polia · _cable lateral raise, lateral raise (cable), single arm cable lateral raise_ · polia
- **Elevação Lateral Máquina** · lateral na maquina, elevacao lateral articulada · _lateral raise (machine), machine lateral raise_ · máquina
- **Elevação Lateral com Elástico** · lateral com elastico, elevacao lateral elastico · _band lateral raise, lateral raise (band)_ · elástico
- **Elevação em Y** · elevacao y, y no banco inclinado · _y raise, incline y raise_ · halter · sec.: Trapézio
- **Elevação Frontal Halter** · elevacao frontal, frontal, frontal com halteres, elevacao frontal alternada · _front raise, dumbbell front raise, front raise (dumbbell)_ · halter · sec.: Peito
- **Elevação Frontal Barra** · frontal com barra, elevacao frontal com barra · _front raise (barbell), barbell front raise_ · barra · sec.: Peito
- **Elevação Frontal Polia** · frontal na polia, frontal no cabo, elevacao frontal corda · _cable front raise, front raise (cable)_ · polia · sec.: Peito
- **Elevação Frontal Anilha** · frontal com anilha, frontal anilha, elevacao frontal com anilha · _plate front raise, front raise (plate)_ · anilha · sec.: Peito
- ★ **Crucifixo Invertido Máquina** · voador invertido, peck deck invertido, crucifixo invertido, posterior na maquina, deltoide posterior maquina · _reverse pec deck, reverse fly (machine), rear delt fly machine, reverse machine fly_ · máquina · sec.: Costas, Trapézio
- **Crucifixo Invertido Halter** · crucifixo inverso halter, posterior com halteres, crucifixo invertido curvado, posterior de ombro com halter · _reverse dumbbell fly, rear delt fly (dumbbell), bent over reverse fly, rear delt raise_ · halter · sec.: Costas, Trapézio
- **Crucifixo Invertido Polia** · crucifixo inverso polia, posterior na polia, crossover invertido · _reverse cable fly, rear delt fly (cable), cable reverse fly_ · polia · sec.: Costas, Trapézio
- **Face Pull** · puxada para o rosto, puxada na altura do rosto, face pull corda · _face pull (cable), rope face pull, cable face pull_ · polia · sec.: Trapézio, Costas
- **Remada Alta Barra** · remada alta, remada alta com barra · _upright row, barbell upright row, upright row (barbell)_ · barra · sec.: Trapézio, Bíceps
- **Remada Alta Polia** · remada alta no cabo, remada alta na polia · _cable upright row, upright row (cable)_ · polia · sec.: Trapézio
- **Remada Alta Halter** · remada alta com halteres · _dumbbell upright row, upright row (dumbbell)_ · halter · sec.: Trapézio
- **Rotação Externa Polia** · rotacao externa, manguito rotador, rotador externo na polia · _cable external rotation, external rotation (cable)_ · polia
- **Rotação Externa Halter** · rotacao externa deitado, rotador externo com halter · _dumbbell external rotation, lying external rotation_ · halter
- **Rotação Interna Polia** · rotacao interna, rotador interno na polia · _cable internal rotation, internal rotation (cable)_ · polia · sec.: Peito
- **Flexão Pike** · flexao em v, flexao pike para ombro · _pike push up, pike push-up_ · peso corporal · sec.: Tríceps
- **Flexão Parada de Mão** · parada de mao, flexao de cabeca para baixo, flexao invertida na parede · _handstand push up, handstand push-up, hspu_ · peso corporal · sec.: Tríceps, Trapézio
- **Levantamento Turco** · levantamento turco kettlebell · _turkish get up, turkish get-up, tgu_ · kettlebell · sec.: Abdômen, Glúteos
- **Desenvolvimento Unilateral Halter** · desenvolvimento unilateral, desenvolvimento com um halter · _single arm dumbbell shoulder press, one arm dumbbell press_ · halter · sec.: Tríceps, Abdômen
- **Elevação Lateral Inclinada** · lateral inclinada, lateral deitado no banco inclinado, elevacao lateral deitado · _incline lateral raise, lean away lateral raise, one arm incline lateral raise_ · halter
- **Remada Alta Smith** · remada alta no smith · _smith machine upright row, upright row (smith machine)_ · smith · sec.: Trapézio

### Trapézio (5)

- ★ **Encolhimento Halter** · encolhimento, encolhimento com halteres, encolhimento de ombros · _dumbbell shrug, shrug (dumbbell), shrug, shrugs_ · halter
- **Encolhimento Barra** · encolhimento com barra · _barbell shrug, shrug (barbell)_ · barra
- **Encolhimento Smith** · encolhimento no smith · _smith machine shrug, shrug (smith machine)_ · smith
- **Encolhimento Máquina** · encolhimento na maquina, encolhimento articulado · _machine shrug, shrug (machine)_ · máquina
- **Encolhimento Polia** · encolhimento no cabo, encolhimento na polia · _cable shrug, shrug (cable)_ · polia

### Bíceps (25)

- **Rosca Direta Barra** · rosca direta, rosca direta com barra, rosca barra reta · _barbell curl, bicep curl (barbell), biceps curl (barbell), standing barbell curl_ · barra · sec.: Antebraços
- ★ **Rosca Direta Barra W** · rosca w, rosca barra w, rosca direta w · _ez bar curl, ez-bar curl, ez curl, ez bar biceps curl_ · barra · sec.: Antebraços
- ★ **Rosca Direta Halter** · rosca direta com halteres, rosca com halter, rosca simultanea · _dumbbell curl, bicep curl (dumbbell), biceps curl (dumbbell), dumbbell biceps curl_ · halter · sec.: Antebraços
- **Rosca Alternada Halter** · rosca alternada, rosca alternada com halteres · _alternating dumbbell curl, alternate bicep curl, alternating bicep curl (dumbbell)_ · halter · sec.: Antebraços
- ★ **Rosca Martelo Halter** · rosca martelo, martelo, rosca martelo com halteres, rosca martelo alternada · _hammer curl, hammer curl (dumbbell), dumbbell hammer curl_ · halter · sec.: Antebraços
- **Rosca Martelo Cruzada** · martelo cruzado, rosca cruzada · _cross body hammer curl, crossbody hammer curl_ · halter · sec.: Antebraços
- **Rosca Martelo Polia** · rosca martelo corda, martelo na corda, rosca corda · _cable hammer curl, rope hammer curl, hammer curl (cable)_ · polia · sec.: Antebraços
- **Rosca Scott Barra** · rosca scott, scott, rosca scott barra w · _preacher curl, preacher curl (barbell), barbell preacher curl, ez bar preacher curl_ · barra · sec.: Antebraços
- **Rosca Scott Halter** · scott unilateral, rosca scott unilateral, scott com halter · _dumbbell preacher curl, preacher curl (dumbbell), single arm preacher curl_ · halter
- **Rosca Scott Máquina** · scott maquina, rosca scott articulada, scott na maquina · _machine preacher curl, preacher curl (machine)_ · máquina
- **Rosca Concentrada** · concentrada, rosca concentrada com halter · _concentration curl, concentration curl (dumbbell)_ · halter
- **Rosca Inclinada Halter** · rosca inclinada, rosca no banco inclinado · _incline dumbbell curl, incline curl, incline curl (dumbbell)_ · halter
- **Rosca Direta Polia** · rosca na polia, rosca polia baixa, rosca direta no cabo, rosca barra na polia · _cable curl, bicep curl (cable), biceps curl (cable), standing cable curl_ · polia · sec.: Antebraços
- **Rosca Unilateral Polia** · rosca unilateral no cabo, rosca polia unilateral · _single arm cable curl, one arm cable curl_ · polia
- **Rosca Polia Alta** · rosca duplo biceps, rosca crucifixo, biceps no crossover, rosca no crossover · _overhead cable curl, high cable curl, double biceps cable curl_ · polia
- **Rosca Bayesiana** · rosca polia por tras, rosca atras do corpo, rosca bayesian · _bayesian curl, behind the body cable curl_ · polia
- **Rosca 21** · rosca vinte e um, rosca 7 7 7 · _21s, 21s curl, bicep 21s_ · barra · sec.: Antebraços
- **Rosca Spider** · rosca aranha, spider · _spider curl, spider curl (dumbbell)_ · halter
- **Rosca Drag** · rosca arrastada, drag curl barra · _drag curl, barbell drag curl_ · barra
- **Rosca Zottman** · zottman · _zottman curl_ · halter · sec.: Antebraços
- **Rosca Bíceps Máquina** · rosca na maquina, biceps maquina, rosca articulada · _bicep curl (machine), machine bicep curl, machine curl_ · máquina
- **Rosca com Elástico** · rosca elastico, biceps com elastico · _band curl, bicep curl (band)_ · elástico
- **Rosca Martelo Inclinada** · martelo inclinado, rosca martelo no banco inclinado · _incline hammer curl, incline hammer curls_ · halter · sec.: Antebraços
- **Rosca Scott Polia** · scott na polia, scott no cabo · _cable preacher curl, preacher curl (cable)_ · polia
- **Rosca Scott Martelo** · scott martelo, martelo no scott · _preacher hammer curl, hammer preacher curl_ · halter · sec.: Antebraços

### Tríceps (23)

- ★ **Tríceps Pulley Corda** · triceps corda, triceps na corda, triceps pushdown corda, pulley corda · _rope pushdown, triceps rope pushdown, triceps pushdown (rope)_ · polia
- **Tríceps Pulley Barra** · triceps pulley, pulley, triceps barra reta, triceps na barra, triceps polia · _triceps pushdown, cable pushdown, triceps pushdown (bar), tricep pushdown_ · polia
- **Tríceps Pulley Barra V** · triceps barra v, triceps v, pulley barra v · _v bar pushdown, triceps pushdown (v bar)_ · polia
- **Tríceps Pulley Inverso** · triceps supinado, pulley inverso, triceps pegada invertida, triceps pulley supinado · _reverse grip pushdown, reverse grip triceps pushdown_ · polia
- **Tríceps Pulley Unilateral** · triceps unilateral polia, pulley unilateral · _single arm pushdown, one arm cable pushdown, single arm triceps pushdown_ · polia
- ★ **Tríceps Testa Barra W** · triceps testa, testa, testa barra w, triceps testa w · _skull crusher, skullcrusher, lying triceps extension, skull crusher (ez bar), ez bar skull crusher_ · barra
- **Tríceps Testa Barra Reta** · testa barra reta, triceps testa com barra · _skull crusher (barbell), barbell skull crusher_ · barra
- **Tríceps Testa Halter** · testa com halteres, triceps testa com halter · _dumbbell skull crusher, skull crusher (dumbbell), lying dumbbell triceps extension_ · halter
- **Tríceps Testa Polia** · testa na polia, triceps testa no cabo · _cable skull crusher, lying cable triceps extension_ · polia
- ★ **Tríceps Francês Halter** · triceps frances, frances com halter, triceps frances sentado, frances · _overhead triceps extension (dumbbell), dumbbell overhead triceps extension, seated triceps press, overhead dumbbell extension_ · halter
- **Tríceps Francês Unilateral** · frances unilateral, triceps unilateral acima da cabeca · _single arm overhead triceps extension, one arm overhead extension_ · halter
- **Tríceps Francês Barra W** · frances barra w, triceps frances com barra · _overhead triceps extension (ez bar), ez bar overhead triceps extension_ · barra
- **Tríceps Francês Polia** · triceps frances corda, triceps overhead corda, triceps acima da cabeca na polia · _overhead cable triceps extension, triceps extension (cable), cable overhead triceps extension, overhead rope extension_ · polia
- **Tríceps Coice Halter** · coice, triceps coice, kickback, coice com halter · _triceps kickback, dumbbell kickback, triceps kickback (dumbbell)_ · halter
- **Tríceps Coice Polia** · triceps coice na polia, coice triceps polia · _cable triceps kickback, triceps kickback (cable)_ · polia
- **Tríceps Máquina** · triceps articulado, extensao de triceps maquina, triceps na maquina · _triceps extension (machine), machine triceps extension_ · máquina
- **Mergulho Máquina** · paralela maquina, paralela na maquina, mergulho sentado maquina · _seated dip machine, dip (machine), machine dip_ · máquina · sec.: Peito, Ombros
- **Mergulho no Banco** · triceps banco, mergulho banco, triceps no banco, mergulho entre bancos · _bench dip, bench dips, triceps dip (bench)_ · peso corporal · sec.: Peito, Ombros
- **Paralelas Tríceps** · mergulho triceps, paralela reta · _triceps dip, tricep dip, triceps dip (bodyweight)_ · peso corporal · sec.: Peito, Ombros
- **Supino Pegada Fechada** · supino fechado, supino pegada fechada barra, supino fechado barra · _close grip bench press, close-grip bench press, bench press (close grip)_ · barra · sec.: Peito, Ombros
- **Flexão Diamante** · flexao fechada, flexao triangulo, flexao para triceps · _diamond push up, close grip push up, diamond push-up_ · peso corporal · sec.: Peito, Ombros
- **JM Press** · supino jm, jm press barra · _jm press (barbell), barbell jm press_ · barra · sec.: Peito
- **Supino Fechado Smith** · supino fechado no smith, supino pegada fechada smith · _smith machine close grip bench press, close grip bench press (smith machine)_ · smith · sec.: Peito, Ombros

### Antebraços (13)

- **Rosca Punho** · rosca de punho, flexao de punho, rosca punho barra · _wrist curl, barbell wrist curl, wrist curl (barbell)_ · barra
- **Rosca Punho Inversa** · extensao de punho, rosca punho invertida, rosca punho pronada · _reverse wrist curl, wrist extension, reverse wrist curl (barbell)_ · barra
- **Rosca Punho Halter** · rosca de punho com halter, punho com halter · _dumbbell wrist curl, wrist curl (dumbbell)_ · halter
- **Rosca Punho por Trás** · rosca punho atras do corpo, punho por tras · _behind the back wrist curl, behind the back barbell wrist curl_ · barra
- **Rosca Inversa Barra** · rosca inversa, rosca invertida, rosca pronada, rosca inversa barra w · _reverse curl, reverse barbell curl, reverse curl (barbell), reverse ez bar curl_ · barra · sec.: Bíceps
- **Rosca Inversa Polia** · rosca inversa no cabo, rosca pronada polia · _reverse cable curl, reverse curl (cable)_ · polia · sec.: Bíceps
- **Rolo de Punho** · enrolador de punho, rolo para antebraco · _wrist roller, forearm roller_ · outro · sec.: Ombros
- **Pinça com Anilha** · pinca anilha, segurar anilhas · _plate pinch, plate pinch hold_ · anilha
- **Caminhada do Fazendeiro** · passeio do fazendeiro, carregar halteres, fazendeiro · _farmer walk, farmers walk, farmer's walk, farmer carry_ · halter · sec.: Trapézio, Abdômen
- **Suspensão na Barra** · pendurar na barra, suspensao barra fixa, isometria na barra · _dead hang, bar hang, passive hang_ · peso corporal · sec.: Costas
- **Hand Grip** · flexor de dedos, aperto de mao com mola, handgrip · _hand gripper, grip trainer, gripper_ · outro
- **Rosca Inversa Halter** · rosca inversa com halteres, rosca pronada halter · _dumbbell reverse curl, reverse curl (dumbbell)_ · halter · sec.: Bíceps
- **Rosca Punho Polia** · rosca de punho na polia, punho no cabo · _cable wrist curl, wrist curl (cable)_ · polia

### Abdômen (32)

- **Abdominal Supra** · supra, abdominal reto, abdominal tradicional, abdominal curto · _crunch, crunches, crunch (bodyweight), abdominal crunch_ · peso corporal
- ★ **Abdominal Infra** · infra, elevacao de pernas deitado, abdominal inferior, infra no solo · _lying leg raise, leg raise, lying leg raises, flat bench leg raise_ · peso corporal
- **Abdominal Reverso** · infra banco, abdominal infra no banco, infra com quadril · _reverse crunch, reverse crunches_ · peso corporal
- ★ **Abdominal Prancha** · prancha, prancha frontal, prancha abdominal, prancha isometrica · _plank, front plank, forearm plank_ · peso corporal · sec.: Ombros
- **Prancha Lateral** · prancha de lado, prancha lateral isometrica · _side plank, side bridge_ · peso corporal · sec.: Glúteos
- ★ **Abdominal Crunch Polia** · abdominal na polia, abdominal ajoelhado polia, crunch polia, abdominal corda · _cable crunch, kneeling cable crunch, crunch (cable)_ · polia
- **Abdominal Máquina** · abdominal na maquina, crunch maquina, abdominal articulado · _ab crunch machine, crunch (machine), machine crunch_ · máquina
- **Abdominal Declinado** · abdominal no banco declinado, abdominal rampa, abdominal na rampa · _decline crunch, decline sit up, decline sit-up_ · peso corporal
- **Abdominal com Anilha** · abdominal com peso, abdominal supra com anilha · _weighted crunch, crunch (weighted)_ · anilha
- **Abdominal Completo** · abdominal inteiro, abdominal ate sentar · _sit up, sit-up, situp, sit ups_ · peso corporal
- **Abdominal Remador** · remador, abdominal remadinha, remador no solo · _tuck up, seated tuck, bent-knee v-up, knee tuck sit up_ · peso corporal
- **Abdominal Canivete** · canivete, abdominal v, v up abdominal · _v up, v-up, jackknife sit up_ · peso corporal
- **Abdominal Bicicleta** · bicicleta no solo, abdominal bicicletinha, bicicletinha · _bicycle crunch, bicycle crunches, air bike crunch_ · peso corporal
- **Abdominal Oblíquo** · obliquo, abdominal lateral, abdominal obliquo cruzado, abdominal cruzado · _oblique crunch, oblique crunches, cross body crunch_ · peso corporal
- **Abdominal Vela** · vela, abdominal com pernas para cima · _vertical leg crunch, legs up crunch_ · peso corporal
- **Abdominal Tesoura** · tesoura, tesourinha, abdominal tesourinha · _flutter kicks, scissor kicks, flutter kick_ · peso corporal
- **Abdominal Canoa** · canoa, canoinha, prancha canoa · _hollow hold, hollow body hold, hollow rock_ · peso corporal
- **Elevação de Pernas na Barra** · abdominal na barra, infra na barra, elevacao de pernas suspenso, abdominal pendurado · _hanging leg raise, hanging leg raises_ · peso corporal · sec.: Antebraços
- **Elevação de Joelhos na Barra** · infra joelhos na barra, joelhos ao peito na barra · _hanging knee raise, hanging knee raises_ · peso corporal · sec.: Antebraços
- **Elevação de Pernas no Apoio** · infra na paralela, abdominal paralela, cadeira do capitao, infra no apoio · _captain's chair leg raise, captains chair knee raise, knee raise (captain's chair)_ · peso corporal
- **Pés na Barra** · pe na barra, pes ate a barra · _toes to bar, toes-to-bar, t2b_ · peso corporal · sec.: Antebraços, Costas
- **Abdominal Roda** · roda abdominal, rodinha, rolinho abdominal, rodinha abdominal · _ab wheel rollout, ab rollout, ab wheel_ · outro · sec.: Ombros, Costas
- **Abdominal na Bola** · abdominal bola suica, abdominal na bola suica · _exercise ball crunch, stability ball crunch, swiss ball crunch_ · outro
- **Dead Bug** · inseto morto, besouro morto · _deadbug, dead bugs_ · peso corporal
- **Giro Russo** · rotacao russa, torcao russa, abdominal russo · _russian twist, russian twists_ · peso corporal
- **Lenhador Polia** · lenhador, rotacao com cabo, lenhador no cabo · _cable woodchopper, wood chop, woodchop, cable wood chop_ · polia · sec.: Ombros
- **Pallof Press** · antirrotacao na polia, pallof, press antirrotacao · _pallof press (cable), cable pallof press_ · polia
- **Escalador** · alpinista, escalada no solo · _mountain climber, mountain climbers_ · peso corporal · sec.: Ombros, Quadríceps
- **Flexão Lateral com Halter** · inclinacao lateral com halter, obliquo com halter, flexao lateral de tronco · _dumbbell side bend, side bend (dumbbell), side bend_ · halter
- **Rotação de Tronco Máquina** · rotacao de tronco, torcao na maquina, obliquo na maquina · _torso rotation (machine), rotary torso machine, torso rotation_ · máquina
- **Abdominal Borboleta** · borboleta, abdominal borboletinha, abdominal com pes juntos · _butterfly sit up, butterfly crunch, frog sit up_ · peso corporal
- **Prancha Alta** · prancha com bracos estendidos, prancha de maos, prancha em apoio · _high plank, straight arm plank, push up plank_ · peso corporal · sec.: Ombros, Peito

### Quadríceps (30)

- ★ **Agachamento Livre** · agachamento, agachamento com barra, agachamento livre com barra, agacho, agachamento costas · _back squat, barbell squat, squat (barbell), squat, barbell back squat_ · barra · sec.: Glúteos, Posteriores, Lombar
- **Agachamento Frontal** · agachamento front, agachamento frontal com barra, agachamento pela frente · _front squat, front squat (barbell), barbell front squat_ · barra · sec.: Glúteos, Abdômen
- **Agachamento Smith** · agachamento no smith, agachamento guiado · _smith machine squat, squat (smith machine)_ · smith · sec.: Glúteos, Posteriores
- ★ **Agachamento Hack** · hack, hack machine, hack squat maquina, agachamento no hack · _hack squat, hack squat (machine), machine hack squat_ · máquina · sec.: Glúteos
- **Agachamento Pêndulo** · pendulo, agachamento no pendulo · _pendulum squat, pendulum squat (machine)_ · máquina · sec.: Glúteos
- ★ **Agachamento Goblet** · goblet, agachamento taca, agachamento com halter na frente · _goblet squat, goblet squat (dumbbell)_ · halter · sec.: Glúteos
- **Agachamento Peso Corporal** · agachamento sem peso, agachamento livre sem carga, agachamento sem carga · _bodyweight squat, air squat, squat (bodyweight)_ · peso corporal · sec.: Glúteos
- **Agachamento com Salto** · agachamento saltando, salto agachado, agachamento pliometrico · _jump squat, squat jump, jump squats_ · peso corporal · sec.: Glúteos, Panturrilhas
- **Agachamento Sissy** · sissy, sissy na maquina · _sissy squat, sissy squats_ · peso corporal
- **Agachamento Pistol** · pistol, agachamento pistola · _pistol squat, single leg squat, one leg squat_ · peso corporal · sec.: Glúteos
- **Agachamento Isométrico** · cadeirinha, agachamento na parede, isometria na parede · _wall sit, wall squat hold_ · peso corporal · sec.: Glúteos
- ★ **Leg Press 45** · leg 45, leg press inclinado, leg press 45 graus · _leg press, leg press (machine), 45 degree leg press, incline leg press_ · máquina · sec.: Glúteos, Posteriores
- **Leg Press Horizontal** · leg horizontal, leg press sentado, leg sentado · _horizontal leg press, seated leg press_ · máquina · sec.: Glúteos, Posteriores
- **Leg Press Unilateral** · leg unilateral, leg press uma perna · _single leg press, single leg leg press_ · máquina · sec.: Glúteos
- ★ **Cadeira Extensora** · extensora, extensao de pernas, extensao de joelhos, cadeira extensora bilateral · _leg extension, leg extension (machine), leg extensions_ · máquina
- **Cadeira Extensora Unilateral** · extensora unilateral, extensora uma perna · _single leg extension, single leg extension (machine)_ · máquina
- **Afundo** · afundo com halteres, afundo halter, avanco parado, afundo parado · _lunge, dumbbell lunge, lunge (dumbbell), static lunge_ · halter · sec.: Glúteos, Posteriores
- **Afundo Barra** · afundo com barra, passada com barra · _barbell lunge, lunge (barbell)_ · barra · sec.: Glúteos, Posteriores
- **Afundo Smith** · afundo no smith, avanco no smith · _smith machine lunge, split squat (smith machine), smith machine split squat_ · smith · sec.: Glúteos
- **Passada** · avanco, passada andando, passada com halteres, avanco andando · _walking lunge, walking lunge (dumbbell), walking lunges_ · halter · sec.: Glúteos, Posteriores
- **Recuo** · afundo reverso, passada para tras, afundo para tras · _reverse lunge, reverse lunge (dumbbell), dumbbell reverse lunge_ · halter · sec.: Glúteos, Posteriores
- **Afundo Lateral** · passada lateral, agachamento lateral, avanco lateral · _lateral lunge, side lunge, cossack squat_ · peso corporal · sec.: Adutores, Glúteos
- **Subida no Banco** · subida no step, subida no caixote, step up com halteres · _step up, step-up, dumbbell step up, step up (dumbbell)_ · halter · sec.: Glúteos, Posteriores
- **Thruster** · agachamento com desenvolvimento, thruster barra · _barbell thruster, thruster (barbell), thrusters_ · barra · sec.: Ombros, Glúteos, Tríceps
- **Wall Ball** · arremesso de bola na parede, bola na parede · _wall ball shot, wall balls, wall ball shots_ · outro · sec.: Ombros, Glúteos
- **Empurrar Trenó** · treno, empurrada de treno, treno empurrado · _sled push, prowler push_ · outro · sec.: Glúteos, Panturrilhas
- **Levantamento Terra Barra Hexagonal** · terra hexagonal, terra trap bar, terra barra hex · _trap bar deadlift, hex bar deadlift, deadlift (trap bar)_ · barra · sec.: Glúteos, Posteriores, Lombar
- **Burpee** · burpees, burpi · _burpee (bodyweight), burpees with push up, burpee jump_ · peso corporal · sec.: Peito, Ombros
- **Agachamento com Halteres** · agachamento halteres, agachamento livre com halteres · _dumbbell squat, squat (dumbbell)_ · halter · sec.: Glúteos, Posteriores
- **Agachamento no Banco** · agachamento no caixote, agachamento box, agachamento sentando no banco · _box squat, box squat (barbell), bench squat_ · barra · sec.: Glúteos, Posteriores

### Posteriores (18)

- ★ **Mesa Flexora** · flexora deitada, flexora deitado, mesa flexora deitada · _lying leg curl, leg curl (lying), lying leg curl (machine), lying hamstring curl_ · máquina · sec.: Panturrilhas
- ★ **Cadeira Flexora** · flexora sentada, flexora sentado, cadeira flexora sentada · _seated leg curl, seated leg curl (machine), leg curl (seated)_ · máquina
- **Flexora em Pé** · flexora unilateral em pe, flexora vertical, flexora de pe · _standing leg curl, single leg curl, standing leg curl (machine)_ · máquina
- **Flexora na Bola** · flexao de joelhos na bola, flexora com bola suica · _stability ball leg curl, ball hamstring curl, swiss ball leg curl_ · outro · sec.: Glúteos
- ★ **Stiff Barra** · stiff, stiff com barra, levantamento terra stiff, stiff pernas estendidas · _stiff leg deadlift, stiff-legged deadlift, stiff leg deadlift (barbell), straight leg deadlift_ · barra · sec.: Glúteos, Lombar
- ★ **Stiff Halter** · stiff com halteres, stiff halteres · _dumbbell stiff leg deadlift, stiff leg deadlift (dumbbell), stiff-legged dumbbell deadlift_ · halter · sec.: Glúteos, Lombar
- **Stiff Unilateral** · stiff uma perna, terra romeno unilateral, stiff unipodal · _single leg romanian deadlift, single leg deadlift, single leg rdl_ · halter · sec.: Glúteos, Lombar
- **Levantamento Terra Romeno** · terra romeno, terra romeno com barra · _romanian deadlift, romanian deadlift (barbell), rdl, barbell romanian deadlift_ · barra · sec.: Glúteos, Lombar
- **Terra Romeno Halter** · terra romeno com halteres, rdl com halter · _romanian deadlift (dumbbell), dumbbell romanian deadlift, dumbbell rdl_ · halter · sec.: Glúteos, Lombar
- **Levantamento Terra** · terra, terra convencional, levantamento terra com barra, terra com barra · _deadlift, deadlift (barbell), barbell deadlift, conventional deadlift_ · barra · sec.: Glúteos, Lombar, Costas
- **Bom Dia** · good morning barra, bom dia com barra · _good morning, good morning (barbell), good mornings_ · barra · sec.: Lombar, Glúteos
- **Flexão Nórdica** · nordico, flexora nordica, nordica · _nordic hamstring curl, nordic curl, nordic ham curl_ · peso corporal
- **Swing com Kettlebell** · swing, balanco com kettlebell · _kettlebell swing, kettlebell swings, russian kettlebell swing_ · kettlebell · sec.: Glúteos, Lombar
- **Power Clean** · clean, arremesso de forca, levantamento olimpico clean · _power clean (barbell), barbell power clean, hang power clean_ · barra · sec.: Glúteos, Trapézio, Quadríceps
- **Arranco** · arranco com barra, arranco olimpico · _snatch, power snatch, barbell snatch_ · barra · sec.: Ombros, Trapézio, Quadríceps
- **Stiff Smith** · stiff no smith · _stiff leg deadlift (smith machine), smith machine stiff leg deadlift, smith machine rdl_ · smith · sec.: Glúteos, Lombar
- **Cadeira Flexora Unilateral** · flexora sentada unilateral, flexora sentado uma perna · _single leg seated leg curl, seated leg curl (single leg)_ · máquina
- **Mesa Flexora Unilateral** · flexora deitada unilateral, mesa flexora uma perna · _single leg lying leg curl, lying leg curl (single leg)_ · máquina

### Glúteos (18)

- **Levantamento Terra Sumô** · terra sumo, terra pegada sumo · _sumo deadlift, sumo deadlift (barbell), barbell sumo deadlift_ · barra · sec.: Quadríceps, Adutores, Posteriores
- ★ **Elevação Pélvica** · elevacao de quadril, elevacao pelvica com barra, pelvica, elevacao pelvica no banco · _hip thrust, barbell hip thrust, hip thrust (barbell)_ · barra · sec.: Posteriores
- **Elevação Pélvica Máquina** · hip thrust maquina, elevacao pelvica na maquina, pelvica na maquina · _hip thrust (machine), machine hip thrust_ · máquina · sec.: Posteriores
- **Elevação Pélvica Smith** · hip thrust no smith, pelvica no smith · _hip thrust (smith machine), smith machine hip thrust_ · smith · sec.: Posteriores
- **Elevação Pélvica Unilateral** · pelvica unilateral, hip thrust unilateral, elevacao pelvica uma perna · _single leg hip thrust, single leg hip thrust (bodyweight)_ · peso corporal · sec.: Posteriores
- **Ponte de Glúteo** · ponte, ponte gluteo, elevacao pelvica no solo, ponte no solo · _glute bridge, hip bridge, glute bridge (bodyweight)_ · peso corporal · sec.: Posteriores
- ★ **Agachamento Búlgaro** · bulgaro, split squat bulgaro, afundo bulgaro, bulgaro com halteres · _bulgarian split squat, bulgarian split squat (dumbbell), rear foot elevated split squat_ · halter · sec.: Quadríceps, Posteriores
- **Agachamento Sumô** · sumo com halter, agachamento sumo com halter · _sumo squat, dumbbell sumo squat, sumo squat (dumbbell), plie squat_ · halter · sec.: Adutores, Quadríceps
- **Glúteo Coice Polia** · gluteo na polia, coice gluteo polia, gluteo coice, extensao de quadril na polia · _cable glute kickback, glute kickback (cable), cable hip extension_ · polia · sec.: Posteriores
- **Glúteo Máquina** · gluteo no aparelho, coice maquina, gluteo articulado, gluteo na maquina · _glute kickback (machine), machine glute kickback, glute machine_ · máquina · sec.: Posteriores
- **Glúteo Quatro Apoios** · quatro apoios, coice no solo, gluteo caneleira, gluteo 4 apoios · _donkey kick, donkey kicks, quadruped hip extension_ · peso corporal · sec.: Posteriores
- **Pull Through Polia** · pull through, puxada entre as pernas, extensao de quadril com corda · _cable pull through, pull through (cable)_ · polia · sec.: Posteriores
- **Cadeira Abdutora** · abdutora, abducao maquina, abducao de quadril, abdutora sentada · _hip abduction (machine), hip abductor machine, abductor machine, hip abduction_ · máquina
- **Abdução de Quadril Polia** · abducao na polia, abducao em pe polia, abducao no cabo · _cable hip abduction, hip abduction (cable), standing cable abduction_ · polia
- **Ostra** · ostra com elastico, abducao deitada com elastico, concha · _clamshell, clamshells, clam shell_ · elástico
- **Caminhada Lateral com Elástico** · caminhada lateral, andar de lado com elastico, caminhada lateral miniband · _lateral band walk, band side walk, monster walk_ · elástico
- **Agachamento Búlgaro Smith** · bulgaro no smith, bulgaro smith · _bulgarian split squat (smith machine), smith machine bulgarian split squat_ · smith · sec.: Quadríceps, Posteriores
- **Abdução Quatro Apoios** · abducao de quadril no solo, hidrante, abducao 4 apoios · _fire hydrant, fire hydrants, quadruped hip abduction_ · peso corporal

### Adutores (3)

- ★ **Cadeira Adutora** · adutora, aducao maquina, aducao de quadril, adutora sentada · _hip adduction (machine), hip adductor machine, adductor machine, hip adduction_ · máquina
- **Adução de Quadril Polia** · aducao na polia, aducao no cabo, aducao em pe polia · _cable hip adduction, hip adduction (cable), standing cable adduction_ · polia
- **Prancha Copenhagen** · prancha copenhague, copenhagen, prancha lateral adutor · _copenhagen plank, copenhagen side plank, copenhagen adductor plank_ · peso corporal · sec.: Abdômen

### Panturrilhas (9)

- ★ **Panturrilha em Pé** · panturrilha, gemeos, panturrilha em pe maquina, elevacao de panturrilha em pe · _standing calf raise, standing calf raise (machine), calf raise, calf raises_ · máquina
- ★ **Panturrilha Sentado** · panturrilha sentada, soleo, banco de panturrilha, gemeos sentado · _seated calf raise, seated calf raise (machine), seated calf raises_ · máquina
- **Panturrilha no Leg Press** · panturrilha leg, gemeos no leg, panturrilha no leg · _calf press, calf press on leg press, leg press calf raise, calf press (machine)_ · máquina
- **Panturrilha no Smith** · gemeos no smith, panturrilha smith · _smith machine calf raise, calf raise (smith machine)_ · smith
- **Panturrilha Unilateral Halter** · panturrilha unilateral, panturrilha no degrau, panturrilha com halter · _single leg calf raise, dumbbell calf raise, calf raise (dumbbell)_ · halter
- **Panturrilha Burrinho** · burrinho, gemeos burrinho, panturrilha no burrinho · _donkey calf raise, donkey calf raises_ · máquina
- **Panturrilha Peso Corporal** · panturrilha sem peso, panturrilha no step, elevacao de calcanhar · _bodyweight calf raise, calf raise (bodyweight)_ · peso corporal
- **Elevação de Tibial** · tibial, tibial anterior, dorsiflexao · _tibialis raise, tib raise, tibialis anterior raise_ · peso corporal
- **Panturrilha no Hack** · gemeos no hack, panturrilha hack · _hack squat calf raise, calf raise (hack machine)_ · máquina
