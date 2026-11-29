# MapsGame 🏙️

Cidades 3D em low-poly montadas a partir do OpenStreetMap, direto no navegador. Escolha uma cidade,
clique num ponto do mapa e explore o cenário voando.

## Rodar

```bash
npm start
# abra http://127.0.0.1:5173
```

Não precisa de `npm install` nem de chave de API.

## Como usar

1. Escolha uma cidade (ou busque qualquer lugar).
2. No mapa visto de cima, **clique num ponto**: o cenário é montado em volta dele, em blocos, e continua
   carregando conforme a câmera anda.
3. Explore (controles como os do Roblox Studio):
   - **Câmera**: botão **direito** gira a câmera, botão do **meio** arrasta o
     cenário, a **roda** dá zoom em direção ao cursor; **WASD**/setas movem, **E/Q** sobe/desce,
     **Shift** anda devagar.
   - **🗂️ Camadas** (tecla **L**) liga e desliga cada melhoria visual; a escolha fica salva no navegador.
   - **📍 Coordenadas** copia um link que reabre exatamente a mesma vista.
   - **Esc** abre o menu.

Links diretos: `?lat=-23.5614&lng=-46.6560` (abre o cenário direto), `?city=São Paulo` (abre a escolha do
ponto), `&cam=x,y,z,rumo,inclinação` (posição da câmera), `&stats` (quadros por segundo e contagem de blocos).
A última vista fica salva no navegador: recarregar a página volta para o mesmo lugar.

## Como funciona

- O MapLibre serve só para escolher o ponto (mapa 2D). A cena 3D é three.js puro, com canvas e câmera próprios.
- O mundo é uma quadtree de blocos (tiles z12 a z16) escolhidos pela distância à câmera. Cada bloco é montado
  por um worker a partir dos tiles vetoriais do OpenFreeMap e do relevo Terrarium, e chega pronto para virar
  malha. O nível de detalhe cai com a distância:
  - z16: ruas em malha 3D, prédios completos, árvores;
  - z15 e z14: ruas pintadas no chão, prédios simples (em z14, só os altos);
  - z13 e z12: relevo e chão pintado.
- Cada melhoria visual é uma camada que pode ser ligada e desligada na hora:
  - **Ruas realistas** (Ruas 2.0, fase 1): pista de largura constante sobre o eixo do OSM, com tangentes e curvas
    circulares no maior raio em que o eixo de origem continua dentro do pavimento, alisadas para a curvatura não
    saltar. Plataforma 3D com borda arredondada e remate em meia-lua. Greide, pontes, túneis e sinalização
    voltam nas próximas fases;
  - **Leito dos rios**: o relevo afunda sob rios, canais e lagos;
  - **Dados do OSM**: um interruptor por categoria do tile, em subgrupos (Construções, Transporte, Água,
    Vegetação e solo), para avaliar o que mostrar; estações e trilhos subterrâneos nunca aparecem
    (`src/engine/osm.js`);
  - **Mapa de origem das ruas** (Diagnóstico): os eixos das vias exatamente como vêm do OSM (camada
    `transportation` do tile z14), por cima do 3D, com cor por nível (chão, ponte, túnel, não desenhada).
    Clicar numa linha mostra as etiquetas do OSM e a regra que o motor tira de cada uma (`src/layers/source.js`);
- O painel de camadas é uma árvore: cada grupo recolhe/expande e tem uma caixa que liga/desliga tudo abaixo dele.
  - céu, neblina, sombra de nuvens, tone mapping, vinheta e reflexo do sol.

## Estrutura

| Arquivo | Função |
|---|---|
| `src/app.js` | Mapa de escolha do ponto, cena, câmera, menu, laço de desenho |
| `src/cities.js` | Cidades pré-definidas |
| `src/engine/world.js` | Quadtree de blocos: pede aos workers, cria as malhas, descarta o que ficou longe |
| `src/engine/worker.js` | Monta um bloco: chão pintado, relevo, ruas simples, prédios, árvores |
| `src/engine/roads.js` | Ruas 2.0: traçado horizontal (tangentes + curvas, alisado), plataforma 3D de borda lisa |
| `src/engine/tiles.js` | Leitor de tiles vetoriais (MVT) e geometria básica |
| `src/engine/ground.js` | Relevo Terrarium suavizado (remove os "morrinhos" de prédios e árvores) |
| `src/engine/terrain.js` | Amostragem do relevo e altura na malha do chão (worker e validador) |
| `src/engine/mesh.js` | Malha em arrays e teste de área ocupada (worker e validador) |
| `src/layers/manager.js` | Gerenciador e painel das camadas de melhoria |
| `src/layers/*.js` | As camadas: ruas, prédios, atmosfera, efeitos de câmera |
| `tools/validate/` | Validação automática de tráfego nos cruzamentos em desnível (ver abaixo) |

## Validação de tráfego

`npm run validate` roda o motor das ruas no Node, sobre tiles reais, e simula um carro percorrendo toda via.

```
npm run validate                                  # São Paulo, raio de 5 km
npm run validate -- --city "Rio de Janeiro" --radius 3
npm run validate -- --center -23.517,-46.666 --radius 2
npm run validate -- --spot -23.5869,-46.6927      # só o tile z14 desse ponto (pode repetir)
npm run validate -- --offline                     # só o que já está no cache
```

1. **Levantamento**: todo ponto onde duas vias (ou via e trilho) se cruzam em níveis diferentes; os pontos
   a até 120 m um do outro formam um local, classificado por nº de cruzamentos, níveis e alças.
2. **Simulação**: o carro anda a cada 0,5 m sobre a malha final (a mesma do jogo), no eixo e nas bordas das
   faixas, e registra: pavimento interrompido, degraus (na via, nos nós e nas divisas de tiles), barreiras
   dentro do gabarito (muro, mureta, pilar, laje, outra pista), pista enterrada no relevo, rampa acima do
   limite, quebras de greide (lombada, vala, viaduto em tenda), ondulação, afunilamento, mão única sem
   saída e via que termina no ar — além do que o próprio motor já avisa.

As regras e os limites estão no cabeçalho de `tools/validate/validate.mjs`. O relatório sai em
`tools/validate/out/<cidade>.md` (com link para abrir cada ponto no jogo) e `.json`; os tiles baixados ficam
em `.cache/validate`. A camada "Leito dos rios" fica desligada na validação (depende do canvas do navegador).

## Tecnologias

- [three.js](https://threejs.org/): toda a cena 3D
- [MapLibre GL JS](https://maplibre.org/): mapa 2D de escolha do ponto
- [OpenFreeMap](https://openfreemap.org/): tiles vetoriais do OpenStreetMap
- AWS Terrain Tiles (Terrarium): relevo
- Nominatim: busca de lugares

## Limitações conhecidas

- A câmera livre não colide com os prédios.
- Alturas de viadutos e túneis são estimadas (o OSM traz só `bridge`/`tunnel`/`layer`, não a cota).
