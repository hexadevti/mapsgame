# MapsGame 🏙️

Cidades 3D montadas a partir do OpenStreetMap, direto no navegador. A foto de satélite não aparece:
serve só de base para a montagem (onde há árvores, gramado e a cor dos telhados).
Por enquanto o foco é o **cenário**: escolha uma cidade, clique num ponto e explore. Os modos de jogo
(avião e carro) estão guardados em `src/games/` para voltar depois.

## Rodar

```bash
npm start
# abra http://127.0.0.1:5173
```

Não precisa de `npm install` nem de chave de API.

## Como usar

1. Escolha uma cidade (ou busque qualquer lugar).
2. No mapa visto de cima, **clique num ponto**: em poucos segundos aparece uma prévia montada com os tiles
   vetoriais do próprio mapa (ruas, viadutos, prédios com altura, água), que chegam de uma CDN; enquanto
   isso o OpenStreetMap completo é baixado ("Refinando os detalhes…" no canto). Se a câmera estiver numa
   área ainda vazia e só uma parte chegou, aparece o que veio (prédios antes das ruas ou o contrário).
   Depois o cenário é montado num raio de ~400 m em volta
   (ruas, prédios, árvores, mobiliário), que fica pronto mais rápido, e logo depois é completado até ~800 m
   em segundo plano ("Completando a área…" no canto). Uma barra de progresso mostra
   cada etapa (mapa, relevo, foto, ruas, prédios, vegetação, montagem). Assim que a área fica
   completa, a área montada vai crescendo sozinha: as áreas em volta são montadas uma de cada vez
   (anéis de ~450, 900 e 1350 m em volta do ponto no centro da tela, primeiro para onde a câmera
   olha) e entram na tela assim que ficam prontas. **Nada do que já foi montado some**: todas as
   áreas ficam na tela juntas, num mosaico (cada uma desenha só a parte que as outras não cobrem,
   sem prédios duplicados). Só sai o que ficou bem longe, atrás da névoa (> ~2,6 km da câmera). Se a câmera for parar fora da área montada, primeiro vem uma área menor
   (~400 m, mais rápida) e depois o resto; se os servidores do mapa falharem, tenta de novo em poucos segundos.
   O que é carregado segue o ponto no centro da tela; se a vista for para outra área no meio de uma
   montagem, ela é cancelada (consultas e montagem) e a área nova passa na frente.
3. Explore:
   - Câmera livre única, no estilo de editor 3D (sem modos para alternar): botão **esquerdo** arrasta
     o cenário (pan), **direito** gira e inclina a câmera no lugar, **meio** orbita em volta do ponto
     sob o cursor, a **roda** dá zoom em direção ao cursor.
   - **WASD**/setas voam para onde a câmera olha, **E/Q** sobe/desce, **Shift** acelera; a velocidade
     cresce com a altura, e a câmera não atravessa prédios nem o chão.
   - A área montada continua crescendo em volta de onde a câmera está; se a câmera passar da borda,
     a área de lá é montada primeiro (com uma barrinha de progresso no canto).
   - **T** (ou o botão 📷/🧸 na barra) alterna entre o estilo **realista** e o **brinquedo**.
   - **📋 Copiar lat, lng** copia a posição do ponto no centro da tela; **🧭 Ir para lat, lng** abre o cenário
     numa posição (aceita `-23.5614, -46.6560`, o formato do Google Maps ou um link com `?lat=&lng=`).
   - Explorando, o mapa e a foto de satélite só servem de dados: as camadas desenhadas do mapa ficam
     ocultas (voltam ao escolher o ponto).
   - **🗂️ Camadas** (tecla **L**) liga e desliga, sem mexer na câmera, as partes do cenário 3D (chão/ruas,
     prédios, árvores e gramados, mobiliário) e os dados de origem: foto de satélite (com opacidade),
     mapa do OSM, rótulos, relevo sombreado, prédios 3D do mapa e a versão simplificada de longe.
     Dentro da área montada o chão 3D cobre a foto e o mapa: desligue *Chão* para vê-los por baixo;
     sem os nossos prédios, aparecem os do mapa no lugar. A escolha fica salva no navegador.
   - **Esc** abre o menu.

Links diretos: `?lat=-23.5614&lng=-46.6560` (abre o cenário direto), `?city=São Paulo` (abre a escolha do ponto),
`&style=toy` ou `&style=real` (escolhe o estilo; a última escolha fica salva no navegador).

## Estilos visuais

- **Realista** 📷: texturas fotográficas (Poly Haven), árvores detalhadas, tufos de grama, fachadas com janelas
  nos prédios do mapa.
- **Brinquedo** 🧸: o mesmo cenário (mesmas ruas, prédios, árvores e postes do OSM) em low-poly com cores
  chapadas e mais saturadas — cada textura vira a sua cor média; árvores viram copas facetadas; luz mais
  suave e prédios do mapa em tons pastel (`src/scene/toy.js`).

Trocar de estilo remonta o cenário com os dados já baixados, sem mexer na câmera.

### Modelos 3D próprios (opcional)

No estilo brinquedo dá para trocar os modelos feitos em código por arquivos `.glb` (Kenney, Quaternius, Synty…):
coloque os arquivos em `assets/models/` e liste-os em `assets/models/models.json`
(exemplo em `assets/models/models.example.json`). Chaves aceitas: `car`, `lamp`, `shelter`, `bench`, `bin`,
`hydrant` e as espécies de árvore `broad`, `umbrella`, `conical`, `palm`, `ipe`, `shrub`. Cada uma recebe um
arquivo ou uma lista (variantes sorteadas) com `file`, o tamanho (`height`, `length` ou `scale`, em metros) e
`rot` (graus: carros apontam para +y, o braço do poste para +x). Sem `models.json`, valem os modelos em código.
Confira a licença do pacote antes de publicar o jogo na web.

## O cenário

- **Ruas e calçadas** (`src/scene/streets.js`): o chão inteiro da área é um só campo de distâncias
  (grade de 1,5 m) que classifica cada ponto como pista, calçada ou quadra. Assim:
  - toda rua tem calçada (exceto trilhas, estacionamentos e acessos de garagem);
  - a largura da calçada acompanha a da rua: avenidas ~3 m, ruas locais ~2,2 m, ruas estreitas
    só ~1,2–1,6 m; onde os prédios do OSM ficam colados na rua, calçada e pista se estreitam;
  - esquinas têm a guia arredondada (raio ~3,5 m) e a calçada contínua, sem sobra nem falta;
  - guia com face e topo, sarjeta, quadras um pouco acima da calçada, rampas nos viadutos e entradas de túnel;
  - na América Latina, casas recuadas (térreas/sobrados, sem loja) em ruas de bairro ganham muro com
    portões na frente; avenidas, lojas, prédios maiores e terrenos sem prédio mapeado ficam sem muro;
  - pisos variados (`src/scene/pavement.js`): cada lote de ~10 m tem o seu — placas de concreto,
    pedra portuguesa em ondas preto e branco, ladrilho hidráulico, bloco intertravado (fiada ou espinha
    de peixe), granito e cimentado; ~30% das ruas têm calçada padronizada. Detalhes: faixa de grama junto
    ao meio-fio, piso tátil direcional, caixas de registro, bocas de lobo e desgaste;
  - rampas: o meio-fio rebaixa na entrada de garagem das casas recuadas (com portão no muro), nos acessos
    de serviço e, com piso tátil de alerta, nas faixas de pedestres; carro estacionado não fica na frente;
  - rua local de mão dupla tem a largura de 4 carros (~10 m): um estacionado de cada lado e um passando
    em cada sentido; mão única ~7,5 m;
  - água: lagos e rios (`natural=water`, `waterway=river/canal` com largura) e o mar (pela linha de costa
    `natural=coastline`, ou relevo abaixo de 0 m) viram superfície de água, sem grama nem árvores da foto;
    fora da área montada a água do mapa continua visível no horizonte;
  - o perfil das ruas é suavizado ao longo da via (mais nas ladeiras), sem degraus do relevo;
    os carros estacionados inclinam com a pista.
- **Fachadas com janelas** nos prédios 3D do mapa fora da área montada.
- **Prédios próprios** (`src/scene/buildings.js`), gerados do contorno do OSM + foto de satélite:
  - altura por `height`/`building:levels` (ou estimada pelo tipo e área), partes (`building:part`) e pátios;
  - tipo de prédio (torre residencial, escritório, prédio baixo, casa, galpão) define o estilo da fachada:
    janelas com persianas, varandas com guarda-corpo de vidro, faixas de janela, pele de vidro refletindo o céu;
  - térreo voltado para a rua: lojas com letreiros coloridos e portas de enrolar nas avenidas, portarias
    envidraçadas nas torres, portas e garagens nas casas;
  - comércio tipado (`src/scene/shopsigns.js`): o tipo vem das tags `shop`/`amenity` do OSM (nó dentro do
    prédio ou a até 5 m) ou é sorteado — mercado, roupas/calçados, farmácia, padaria, restaurante, banco,
    oficina etc. — com letreiro escrito (nomes genéricos, nunca marcas) e vitrine desenhada por família
    (prateleiras, produtos, manequins e araras, mesas, caixa eletrônico, porta de enrolar aberta);
  - casas com mais variedade de fachada e varanda/alpendre 3D;
  - telhado com a cor da foto de satélite; casas com telha de barro na foto ganham telhado de 2 ou 4 águas;
    lajes com platibanda, casa de máquinas, caixa d'água e ar-condicionado;
  - materiais fotográficos (reboco, pastilha, tijolo, concreto, telha) da Poly Haven, com textura também
    no asfalto e nas calçadas;
  - detalhes 3D: varandas com laje, guarda-corpo de vidro e corrimão; toldos coloridos sobre as lojas;
    aparelhos de ar-condicionado nas fachadas; platibanda com face interna e capa; janelas com sombra do vão;
  - contornos que invadem a pista ou a calçada são empurrados para dentro do lote;
  - os prédios simples do MapLibre somem só dentro da área montada.
- **Iluminação**: sol com sombras (prédios, árvores e postes), céu como luz ambiente e reflexo, névoa e tone mapping.
- **Árvores a partir da foto de satélite**: as fotos da área são analisadas pixel a
  pixel; onde há copa (verde de verdade e escura) são plantadas árvores 3D, somadas às do OSM.
  Árvores do OSM em lugares onde a foto não mostra copa são descartadas (sem foto, ficam).
- **Vegetação** (`src/scene/vegetation.js`), gerada em código: tronco e galhos com casca fotográfica,
  copas feitas de cachos de folhas (textura desenhada no canvas) com sombreamento suave e oclusão nas
  partes internas. Espécies: árvore de copa larga, guarda-chuva (tipo sibipiruna), pinheiro, palmeira,
  ipê florido (rosa ou amarelo) e arbustos. A espécie vem das tags do OSM (`genus`, `species`,
  `leaf_type`) ou é sorteada. Folhas, palmas e grama balançam com o vento. Perto da câmera (~320 m)
  as árvores são detalhadas e fazem sombra; mais longe, usam uma versão simplificada.
- **Gramados** (`src/scene/lawn.js`): parques e praças do OSM (`leisure`, `landuse`, `natural`)
  somados ao gramado identificado na foto de satélite, numa grade de 2 m que evita ruas, calçadas e
  prédios. A grama tem textura e cor tiradas da foto, bordas suaves e tufos 3D perto da câmera
  no nível da rua.
- **Pista** (`src/scene/asphalt.js`): o piso segue a tag `surface` do OSM — asfalto, placas de concreto,
  paralelepípedo, bloquete sextavado ou terra. O asfalto varia por via (novo e escuro ou gasto), com
  remendos, trincas, recapeamento de meia pista, manchas de óleo, trilha das rodas e tampas de poço.
- **Sinalização**: semáforos do OSM em versão pequena (coluna) ou grande (braço sobre a pista com dois
  grupos focais), semáforo de pedestre, placa com nome da rua e placas de regulamentação e advertência
  (padrão brasileiro: proibido estacionar/virar, sentido proibido, lombada, pedestres, área escolar).
- **Mobiliário urbano**: postes (do OSM ou a cada ~34 m nas calçadas), pontos de ônibus e abrigos,
  bancos, lixeiras, paraciclos, floreiras, contêineres de lixo, gradis de árvore, canteiros de flores,
  hidrantes e carros estacionados, com várias versões de cada (`src/scene/furniture.js`). Vêm do OSM
  (`amenity=bench|waste_basket|bicycle_parking|recycling`…) e são completados nas calçadas largas.
  Todos os modelos são low-poly feitos em código e desenhados com `InstancedMesh`, sem arquivos externos.
- **Postos de gasolina** (`src/scene/fuel.js`, `amenity=fuel`): piso de concreto, cobertura com faixa
  colorida e luminárias, ilhas com bombas e totem de preços, em bandeiras genéricas. Se a cobertura já
  está mapeada como prédio baixo (como no import da prefeitura de São Paulo), ela vira a cobertura aberta
  do posto, com o mesmo tamanho e altura.

## Tecnologias

- [MapLibre GL JS](https://maplibre.org/) 5 — mapa 3D (prédios, relevo, céu, câmera com roll)
- [OpenFreeMap](https://openfreemap.org/) — tiles vetoriais do OpenStreetMap com prédios 3D
- AWS Terrain Tiles (Terrarium) — relevo, suavizado em `src/ground.js` para remover os "morrinhos"
  de prédios/árvores que o modelo de superfície tem em várias cidades
- [Overpass API](https://overpass-api.de/) — ruas, semáforos e placas do OSM
- [three.js](https://threejs.org/) — geometria das ruas, desenhada como camada 3D do MapLibre
- Nominatim — busca de cidades
- [Poly Haven](https://polyhaven.com/) — texturas fotográficas CC0 (lista em `assets/textures/sources.json`)
- [Esri World Imagery](https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9) — foto de satélite (Imagens: Esri, Maxar, Earthstar Geographics)

## Estrutura

| Arquivo | Função |
|---|---|
| `src/main.js` | Mapa, escolha do ponto, montagem do cenário, câmera livre (mouse + WASD), menu |
| `src/imagery.js` | Endereço da foto de satélite e texturas de fachada dos prédios do mapa |
| `src/ground.js` | Relevo suavizado (protocolo `ground://` do MapLibre) |
| `src/cities.js` | Cidades pré-definidas |
| `src/scene/osm.js` | Consulta Overpass (vias, prédios, áreas verdes; com servidores reserva) |
| `src/scene/tiles.js` | Lê os tiles vetoriais do mapa (OpenMapTiles) e converte em ruas/prédios/verde no formato do Overpass |
| `src/scene/dem.js` | Amostragem de altitude igual à do terreno renderizado |
| `src/scene/world.js` | Vias (larguras de pista e calçada), sinalização, viadutos, túneis |
| `src/scene/streets.js` | Chão da área: pista, calçada, esquinas, guias, sarjetas, rampas, quadras e muros |
| `src/scene/pavement.js` | Pisos das calçadas (shader): tipos por lote, detalhes, rampas |
| `src/scene/satellite.js` | Baixa e analisa a foto de satélite (árvores, cor de telhados) |
| `src/scene/buildings.js` | Prédios: geometria, shader de fachada, telhados, colisão |
| `src/scene/shopsigns.js` | Tipos de comércio do térreo e atlas de letreiros |
| `src/scene/asphalt.js` | Pisos da pista (shader): asfaltos, concreto, paralelepípedo, terra |
| `src/scene/furniture.js` | Modelos do mobiliário urbano (variantes) |
| `src/scene/fuel.js` | Postos de gasolina |
| `src/scene/textures.js` | Carrega as texturas (repetição em metros) e calcula a cor média para tingir |
| `src/scene/props.js` | Distribui árvores e arbustos e cria o mobiliário urbano (postes, carros estacionados…) |
| `src/scene/vegetation.js` | Modelos de árvores (espécies, níveis de detalhe), texturas de folha/grama, vento |
| `src/scene/lawn.js` | Gramados (OSM + foto), tufos de grama |
| `src/scene/signs.js` | Texturas das placas |
| `src/scene/layer.js` | Camada three.js dentro do MapLibre: sol, sombras, céu, névoa (por estilo) |
| `src/scene/toy.js` | Estilo brinquedo: cores chapadas, árvores low-poly, modelos `.glb` opcionais |
| `src/games/` | Modos de jogo guardados (avião, carro, HUDs, controles) — fora do app por enquanto |

## Limitações conhecidas

- A Overpass API pública às vezes demora ou falha. Se o servidor não responde em 12 s, um espelho entra em
  paralelo e vale a primeira resposta; o último que funcionou é tentado primeiro. As respostas ficam 7 dias em
  cache no navegador (abrir o mesmo ponto de novo é quase instantâneo). O console mostra `[tempos]` de cada etapa.
  Se o Overpass falhar de vez, o cenário é montado com as ruas e prédios dos tiles do mapa (sem faixas, larguras,
  formato de telhado, postes nem árvores do OSM; as árvores da foto continuam), e o jogo tenta o Overpass de novo.
- Alturas de viadutos e túneis são estimadas (o OSM tem só `bridge`/`tunnel`/`layer`, não a cota).
- O terreno do MapLibre não tem furos: a entrada do túnel fica "dentro" da encosta.
- Prédios sem altura no OSM têm altura estimada; o estilo da fachada é sorteado pelo tipo (não é a fachada real).
- Sombras só num raio de ~220 m em volta do ponto olhado.
- As árvores da foto são uma estimativa (cor/textura): sombras escuras ou gramados muito verdes podem gerar árvores a mais ou a menos.
- Fora da área montada aparece uma versão rústica da cidade, como no Google Maps: blocos dos prédios do mapa,
  manchas verdes e as ruas principais, em cores chapadas e sumindo na névoa (sem rótulos nem o desenho 2D).
- A vegetação é pesada (milhares de árvores com folhas): em placas de vídeo fracas o quadro pode cair.
- A espécie das árvores sem tag no OSM é sorteada; a foto não diz qual árvore é.
