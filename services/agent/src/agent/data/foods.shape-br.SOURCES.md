# Shape BR — procedência dos dados (`foods.shape-br.json`)

Valores por 100 g (kcal, proteína, carboidrato, gordura, fibra). Nenhum valor foi digitado à mão:
cada número foi lido da fonte por script e copiado sem ajuste (só arredondamento a 2 casas).

## Fontes

- **TACO 4ª edição** (NEPA/UNICAMP, 2011): os 575 itens já estão em `foods.taco.json`. Reprodução
  permitida com citação da fonte. Itens TACO **não** são duplicados aqui: o bloco `extend` só
  acrescenta apelidos (`aliases`) e porções (`portions`) a linhas TACO existentes, sem tocar nos macros.
- **USDA FoodData Central, SR Legacy (abril/2018)** — domínio público (CC0 1.0).
  Download oficial: `https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_sr_legacy_food_json_2018-04.zip`.
  Usado só para alimentos que a TACO não tem. Nutrientes: Energy (kcal), Protein, Carbohydrate by
  difference, Total lipid (fat), Fiber total dietary.
- **`shape`** — composições calculadas pelo script a partir de linhas TACO/USDA (média ponderada pelas
  gramas da receita) e a creatina (0 kcal: não tem macronutrientes energéticos).
- **TBCA** não foi importada (decisão D3 do spec `docs/specs/2026-12-08-bloco1-dieta-base-e-foto-do-prato.md`).
- Nenhum produto de marca.

## Porções

As porções são **medidas caseiras aproximadas** para atalho na interface; o app sempre mostra as gramas
do atalho e o campo de gramas continua editável. Itens USDA usam os pesos de `foodPortions` do próprio
SR Legacy (ex.: 1 xícara de quinoa cozida = 185 g; 1 clara grande = 33 g), traduzidos; "1 scoop = 30 g"
para whey vem do spec. Nos itens TACO, as porções seguem medidas caseiras brasileiras usuais (pão
francês 50 g, fatia de pão de forma 25 g, ovo 50 g etc.) e devem ser revisadas por nutricionista.

## Itens novos

| Nome | source | Origem |
|---|---|---|
| Whey protein, concentrado, pó | `usda` | FDC 173180 — Beverages, Protein powder whey based |
| Proteína isolada de soja, pó | `usda` | FDC 174276 — Soy protein isolate |
| Pasta de amendoim integral | `usda` | FDC 172470 — Peanut butter, smooth style, without salt |
| Iogurte grego, natural, integral | `usda` | FDC 171304 — Yogurt, Greek, plain, whole milk |
| Iogurte grego, natural, desnatado | `usda` | FDC 170894 — Yogurt, Greek, plain, nonfat (Includes foods for USDA's Food Distribution Program) |
| Leite de vaca, integral, líquido | `usda` | FDC 171265 — Milk, whole, 3.25% milkfat, with added vitamin D |
| Leite de vaca, semidesnatado, líquido | `usda` | FDC 171267 — Milk, reduced fat, fluid, 2% milkfat, with added vitamin A and vitamin D |
| Leite de vaca, desnatado, líquido | `usda` | FDC 171269 — Milk, nonfat, fluid, with added vitamin A and vitamin D (fat free or skim) |
| Bebida de amêndoas, sem açúcar | `usda` | FDC 174832 — Beverages, almond milk, unsweetened, shelf stable |
| Queijo cottage | `usda` | FDC 172179 — Cheese, cottage, creamed, large or small curd |
| Cream cheese | `usda` | FDC 173418 — Cheese, cream |
| Atum, conserva em água, drenado | `usda` | FDC 173709 — Fish, tuna, light, canned in water, drained solids (Includes foods for USDA's Food Distribution Program) |
| Tilápia, filé, grelhada | `usda` | FDC 175177 — Fish, tilapia, cooked, dry heat |
| Tilápia, filé, crua | `usda` | FDC 175176 — Fish, tilapia, raw |
| Peru, peito, sem pele, assado | `usda` | FDC 174516 — Turkey, retail parts, breast, meat only, cooked, roasted |
| Carne moída magra (90/10), cozida | `usda` | FDC 171794 — Beef, ground, 90% lean meat / 10% fat, crumbles, cooked, pan-browned |
| Ovo de galinha, clara, crua | `usda` | FDC 172183 — Egg, white, raw, fresh |
| Ovo de galinha, mexido | `usda` | FDC 172187 — Egg, whole, cooked, scrambled |
| Quinoa, cozida | `usda` | FDC 168917 — Quinoa, cooked |
| Macarrão, trigo, cozido | `usda` | FDC 169737 — Pasta, cooked, enriched, without added salt |
| Macarrão integral, cozido | `usda` | FDC 168910 — Pasta, whole-wheat, cooked (Includes foods for USDA's Food Distribution Program) |
| Cuscuz marroquino, cozido | `usda` | FDC 169700 — Couscous, cooked |
| Grão-de-bico, cozido | `usda` | FDC 173757 — Chickpeas (garbanzo beans, bengal gram), mature seeds, cooked, boiled, without salt |
| Pão de forma, branco | `usda` | FDC 174924 — Bread, white, commercially prepared (includes soft bread crumbs) |
| Pão sírio | `usda` | FDC 174915 — Bread, pita, white, enriched |
| Tortilha de trigo (wrap) | `usda` | FDC 175037 — Tortillas, ready-to-bake or -fry, flour, refrigerated |
| Biscoito de arroz | `usda` | FDC 168107 — Rice cake, cracker (include hain mini rice cakes) |
| Pipoca sem óleo | `usda` | FDC 170246 — Snacks, popcorn, air-popped (Unsalted) |
| Farelo de aveia | `usda` | FDC 168872 — Oat bran, raw |
| Granola | `usda` | FDC 171646 — Cereals ready-to-eat, granola, homemade |
| Chia, semente | `usda` | FDC 170554 — Seeds, chia seeds, dried |
| Semente de abóbora | `usda` | FDC 170556 — Seeds, pumpkin and squash seed kernels, dried |
| Semente de girassol | `usda` | FDC 170562 — Seeds, sunflower seed kernels, dried |
| Amêndoa, crua | `usda` | FDC 170567 — Nuts, almonds |
| Castanha-de-caju, crua | `usda` | FDC 170162 — Nuts, cashew nuts, raw |
| Pistache, cru | `usda` | FDC 170184 — Nuts, pistachio nuts, raw |
| Macadâmia, crua | `usda` | FDC 170178 — Nuts, macadamia nuts, raw |
| Tâmara, medjool | `usda` | FDC 168191 — Dates, medjool |
| Uva-passa | `usda` | FDC 168165 — Raisins, dark, seedless (Includes foods for USDA's Food Distribution Program) |
| Mirtilo | `usda` | FDC 171711 — Blueberries, raw |
| Chocolate amargo, 70-85% cacau | `usda` | FDC 170273 — Chocolate, dark, 70-85% cacao solids |
| Cacau em pó, sem açúcar | `usda` | FDC 169593 — Cocoa, dry powder, unsweetened |
| Óleo de coco | `usda` | FDC 171412 — Oil, coconut |
| Manteiga clarificada (ghee) | `usda` | FDC 173412 — Butter oil, anhydrous |
| Homus | `usda` | FDC 172454 — Hummus, home prepared |
| Edamame, cozido | `usda` | FDC 168411 — Edamame, frozen, prepared |
| Batata-doce, assada com casca | `usda` | FDC 168483 — Sweet potato, cooked, baked in skin, flesh, without salt |
| Espinafre, cru | `usda` | FDC 168462 — Spinach, raw |
| Cogumelo champignon, cru | `usda` | FDC 169251 — Mushrooms, white, raw |
| Sorvete de creme | `usda` | FDC 167575 — Ice creams, vanilla |
| Croissant | `usda` | FDC 174987 — Croissants, butter |
| Geleia de frutas | `usda` | FDC 169641 — Jams and preserves |
| Marmita: arroz, feijão e frango grelhado | `shape` | média ponderada por 100 g de: 150 g TACO Arroz, tipo 1, cozido, 100 g TACO Feijão, carioca, cozido, 120 g TACO Frango, peito, sem pele, grelhado |
| Vitamina de banana com leite | `shape` | média ponderada por 100 g de: 200 g USDA FDC 171265, 100 g TACO Banana, prata, crua |
| Mingau de aveia com leite | `shape` | média ponderada por 100 g de: 200 g USDA FDC 171265, 30 g TACO Aveia, flocos, crua |
| Café com leite | `shape` | média ponderada por 100 g de: 100 g TACO Café, infusão 10%, 50 g USDA FDC 171265 |
| Creatina monoidratada | `shape` | creatina monoidratada não tem macronutrientes energéticos: 0 kcal |
