# MapsGame 🏙️

Cidades 3D em low-poly montadas a partir do OpenStreetMap, direto no navegador. Escolha uma cidade,
clique num ponto do mapa e explore o cenário voando ou a pé.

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
3. Explore:
   - **Voando** (como no Roblox Studio): botão **direito** gira a câmera, botão do **meio** arrasta o
     cenário, a **roda** dá zoom em direção ao cursor; **WASD**/setas movem, **E/Q** sobe/desce,
     **Shift** anda devagar.
   - **A pé** (tecla **P** ou o botão 🚶): **WASD** anda, **Espaço** pula, **Shift** corre; a roda aproxima a
     câmera até a primeira pessoa.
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
  - **Ruas realistas**: asfalto com faixas, pontes e viadutos com laje e pilares, rampas, túneis com trincheira;
  - **Leito dos rios**: o relevo afunda sob rios, canais e lagos;
  - **Altura estimada**: prédios sem altura no mapa ganham a altura dos vizinhos parecidos;
  - **Prédios Overture**: prédios do Overture Maps no lugar dos do OpenStreetMap;
  - céu, neblina, sombra de nuvens, tone mapping, vinheta, reflexo do sol e movimento de câmera.

## Estrutura

| Arquivo | Função |
|---|---|
| `src/app.js` | Mapa de escolha do ponto, cena, câmera (voar e andar), menu, laço de desenho |
| `src/cities.js` | Cidades pré-definidas |
| `src/engine/world.js` | Quadtree de blocos: pede aos workers, cria as malhas, descarta o que ficou longe |
| `src/engine/worker.js` | Monta um bloco: chão pintado, relevo, ruas simples, prédios, árvores |
| `src/engine/roads.js` | Ruas realistas: perfil das vias, pontes, viadutos, rampas, túneis |
| `src/engine/heights.js` | Altura estimada dos prédios sem dado |
| `src/engine/overture.js` | Prédios do Overture Maps |
| `src/engine/pmtiles.js` | Leitor de arquivos PMTiles (usado pelo Overture) |
| `src/engine/tiles.js` | Leitor de tiles vetoriais (MVT) e geometria básica |
| `src/engine/ground.js` | Relevo Terrarium suavizado (remove os "morrinhos" de prédios e árvores) |
| `src/engine/walker.js` | Pedestre: movimento, pulo e colisão com paredes |
| `src/layers/manager.js` | Gerenciador e painel das camadas de melhoria |
| `src/layers/*.js` | As camadas: ruas, prédios, atmosfera, efeitos de câmera |
| `tools/roblox/` | Ferramenta separada: exporta uma área do OpenStreetMap para o Roblox Studio |

## Tecnologias

- [three.js](https://threejs.org/): toda a cena 3D
- [MapLibre GL JS](https://maplibre.org/): mapa 2D de escolha do ponto
- [OpenFreeMap](https://openfreemap.org/): tiles vetoriais do OpenStreetMap
- AWS Terrain Tiles (Terrarium): relevo
- [Overture Maps](https://overturemaps.org/): prédios (camada opcional)
- Nominatim: busca de lugares

## Limitações conhecidas

- O pedestre ainda não anda sobre os tabuleiros de pontes e viadutos.
- A câmera livre não colide com os prédios.
- Alturas de viadutos e túneis são estimadas (o OSM traz só `bridge`/`tunnel`/`layer`, não a cota).
