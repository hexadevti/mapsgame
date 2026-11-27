// Camada customizada do MapLibre que desenha o cenário (ruas, prédios, árvores) com three.js,
// compartilhando o contexto WebGL e o depth buffer (prédios 3D escondem as ruas
// atrás deles e vice-versa).
//
// Iluminação "de jogo": sol com sombras suaves (mapa de sombra que acompanha o carro),
// céu como luz ambiente/reflexo (vidros refletem o céu), névoa e tone mapping.
import * as THREE from 'three';
import { clipUniforms, applyClip, MAX_CLIP } from './clip.js';

const SUN_DIR = new THREE.Vector3(-0.55, 0.5, 0.62).normalize(); // de onde vem a luz (tarde, NO)
const SHADOW_R = 220; // m: meia-largura da área com sombras em volta do ponto de foco
const SHADOW_STEP = 15; // m: o foco anda isso e o mapa de sombra é refeito
const SHADOW_MAX_AGE = 4000; // ms: refeito também de tempos em tempos (coisas que entram depois)

// luz de cada estilo: realista (fotográfico) e brinquedo (claro, colorido, sombras nítidas)
const LIGHTING = {
  real: { sky: 0xdfeaff, ground: 0x6b6052, hemi: 0.9, sun: 0xfff1dc, sunI: 2.6, radius: 3, env: 0.6, fog: 0xdfe8f2, fogFar: 2200, exposure: 1.0 },
  toy: { sky: 0xeef6ff, ground: 0x9a8a70, hemi: 1.35, sun: 0xfff6e8, sunI: 2.3, radius: 1, env: 0.35, fog: 0xe8f2fc, fogFar: 2800, exposure: 1.05 },
};

export class SceneLayer {
  constructor() {
    this.id = 'scene-3d';
    this.type = 'custom';
    this.renderingMode = '3d';
    this.world = null;
    this.focus = new THREE.Vector3();
    this.style = 'real';
  }

  /** 'real' ou 'toy': troca a iluminação (o cenário em si é remontado por quem chama). */
  setStyle(style) {
    this.style = style;
    if (!this.sun) return;
    const L = LIGHTING[style] ?? LIGHTING.real;
    this.hemi.color.set(L.sky);
    this.hemi.groundColor.set(L.ground);
    this.hemi.intensity = L.hemi;
    this.sun.color.set(L.sun);
    this.sun.intensity = L.sunI;
    this.sun.shadow.radius = L.radius;
    this.scene.environmentIntensity = L.env;
    this.scene.fog.color.set(L.fog);
    this.scene.fog.far = L.fogFar;
    this.renderer.toneMappingExposure = L.exposure;
    this.map?.triggerRepaint();
  }

  onAdd(map, gl) {
    this.map = map;
    this.camera = new THREE.Camera();
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0xdfe8f2, 450, 2200);
    const hemi = new THREE.HemisphereLight(0xdfeaff, 0x6b6052, 0.9);
    hemi.position.set(0, 0, 1);
    this.hemi = hemi;
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff1dc, 2.6);
    sun.castShadow = true;
    const sc = sun.shadow.camera;
    sc.left = sc.bottom = -SHADOW_R; sc.right = sc.top = SHADOW_R;
    sc.near = 1; sc.far = 1600;
    sun.shadow.mapSize.set(2048, 2048); // ~0,2 m por texel; 4096 custava 4x na leitura e na passada
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.35;
    sun.shadow.radius = 3;
    sun.up.set(0, 0, 1);
    // as luzes também ficam na camada 1 (pré-passada): sem isso o conjunto de luzes muda entre as
    // duas passadas e o three refaz a escolha de shader de todos os materiais a cada quadro
    hemi.layers.enable(1);
    sun.layers.enable(1);
    this.sun = sun;
    this.scene.add(sun, sun.target);
    this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
    this.renderer.autoClear = false;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // o mapa de sombra é refeito só quando o foco anda ou o cenário muda (ver render)
    this.renderer.shadowMap.autoUpdate = false;
    this.shadowAt = null;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    for (const w of this.shown ?? []) this.scene.add(w.group);
    this.setStyle(this.style);
  }

  /**
   * primary: a área onde a câmera está (referencial da cena, desenhada inteira). others: as outras já
   * montadas, que continuam na tela; cada uma desenha só o que as anteriores (primary e as mais perto
   * dela) não cobrem. Quem sai da lista só sai da cena: quem chamou guarda ou descarta.
   */
  setWorlds(primary, others = []) {
    const list = [primary, ...others.filter((w) => w && w !== primary)].filter(Boolean);
    for (const w of this.shown ?? []) if (!list.includes(w) && this.scene) this.scene.remove(w.group);
    for (const w of list) {
      if (w.clipU) continue;
      w.clipU = clipUniforms();
      w.group.traverse((o) => {
        if (!o.isMesh) return;
        o.receiveShadow = true;
        // superfícies coladas no chão não precisam projetar sombra (evita "acne")
        if (o.userData.noShadow) o.castShadow = false;
        else if (o.castShadow !== true) o.castShadow = !!o.userData.castShadow || o.isInstancedMesh;
      });
      // o chão da área também entra na camada 1, usada pela pré-passada de profundidade (render)
      w.group.getObjectByName('ground')?.traverse((o) => { if (o.isMesh) o.layers.enable(1); });
      applyClip(w.group, w.clipU);
    }
    this.world = primary;
    this.shown = list;
    this.updateClip();
    if (this.scene) for (const w of list) if (w.group.parent !== this.scene) this.scene.add(w.group);
    this.invalidateShadows();
    this.map?.triggerRepaint();
  }

  /** Pede para refazer o mapa de sombra no próximo quadro (algo mudou no cenário). */
  invalidateShadows() {
    this.shadowAt = null;
  }

  // posição de cada área no referencial da principal e os círculos de recorte
  updateClip() {
    const P = this.world;
    if (!P) return;
    const at = (w) => [(w.origin.x - P.origin.x) / P.scale, (P.origin.y - w.origin.y) / P.scale];
    const rest = this.shown.filter((w) => w !== P)
      .map((w) => ({ w, p: at(w) })).sort((a, b) => Math.hypot(...a.p) - Math.hypot(...b.p));
    const circles = [];
    for (const { w, p } of [{ w: P, p: [0, 0] }, ...rest]) {
      const k = w.scale / P.scale, r = (w.radius ?? 800) * k;
      w.group.position.set(p[0], p[1], 0);
      w.group.scale.setScalar(k);
      w.group.updateMatrixWorld(true);
      const U = w.clipU;
      U.uKeep.value.set(p[0], p[1], w === P ? 1e9 : r); // a principal fica inteira
      const n = Math.min(circles.length, MAX_CLIP);
      for (let i = 0; i < n; i++) U.uClip.value[i].copy(circles[i]);
      U.uClipN.value = n;
      circles.push(new THREE.Vector3(p[0], p[1], r));
    }
  }

  /** Ponto de interesse (centro da vista): o sol e a área com sombras o acompanham. */
  setFocus(x, y, z) {
    this.focus.set(x, y, z);
  }

  // céu em degradê usado como luz ambiente e reflexo (gerado uma vez)
  makeEnvironment() {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const sky = new THREE.Scene();
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false,
      uniforms: { sun: { value: SUN_DIR } },
      vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform vec3 sun; varying vec3 vD;
        void main(){
          float z = vD.z;
          vec3 zen = vec3(0.22, 0.42, 0.78), hor = vec3(0.78, 0.86, 0.95), gnd = vec3(0.32, 0.3, 0.27);
          vec3 c = z > 0.0 ? mix(hor, zen, pow(z, 0.6)) : mix(hor * 0.8, gnd, smoothstep(0.0, 0.25, -z));
          c += vec3(1.0, 0.9, 0.7) * pow(max(dot(vD, sun), 0.0), 64.0) * 6.0;
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
    sky.add(new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), mat));
    const rt = pmrem.fromScene(sky, 0, 0.1, 500);
    pmrem.dispose();
    mat.dispose();
    this.scene.environment = rt.texture;
    this.scene.environmentIntensity = (LIGHTING[this.style] ?? LIGHTING.real).env;
  }

  render(gl, args) {
    if (!this.world) return;
    if (!this.scene.environment) this.makeEnvironment();
    const { origin, scale } = this.world;
    const m = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix);
    const l = new THREE.Matrix4().makeTranslation(origin.x, origin.y, 0).scale(new THREE.Vector3(scale, -scale, scale));
    const M = m.multiply(l); // local (m) → clip
    // posição do olho no referencial local: o ponto que vai para w = 0 no centro da tela
    const eye = new THREE.Vector4(0, 0, 1, 0).applyMatrix4(M.clone().invert());
    if (Math.abs(eye.w) > 1e-9) {
      this.camera.position.set(eye.x / eye.w, eye.y / eye.w, eye.z / eye.w);
    }
    this.camera.updateMatrixWorld();
    this.camera.projectionMatrix.copy(M).multiply(this.camera.matrixWorld);
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();

    // Sol e área de sombra seguem o foco da vista. O mapa de sombra (uma passada com o cenário inteiro)
    // só é refeito quando o foco anda SHADOW_STEP, quando o cenário muda ou de tempos em tempos
    // (folhagem/objetos que entram depois); no resto dos quadros vale o último.
    const f = this.focus, now = performance.now();
    const at = this.shadowAt;
    if (!at || Math.hypot(f.x - at.x, f.y - at.y) > SHADOW_STEP || Math.abs(f.z - at.z) > SHADOW_STEP
        || now - at.t > SHADOW_MAX_AGE) {
      this.shadowAt = { x: f.x, y: f.y, z: f.z, t: now };
      this.sun.target.position.copy(f);
      this.sun.position.copy(f).addScaledVector(SUN_DIR, 800);
      this.sun.target.updateMatrixWorld();
      this.renderer.shadowMap.needsUpdate = true;
    }

    this.renderer.resetState();
    this.renderer.setViewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    // Pré-passada: onde o nosso chão cobre a tela, a profundidade volta ao fundo. O relevo do MapLibre
    // (oculto, só cor de fundo) fica a centímetros do chão e em espigões passaria por cima das ruas.
    this.depthReset ??= new THREE.ShaderMaterial({
      vertexShader: 'void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'void main(){ gl_FragDepth = 1.0; gl_FragColor = vec4(0.0); }',
      colorWrite: false, depthWrite: true, depthFunc: THREE.AlwaysDepth, side: THREE.DoubleSide,
    });
    // (a sombra não é refeita aqui: needsUpdate fica para a passada principal)
    const shadowNeeds = this.renderer.shadowMap.needsUpdate;
    this.renderer.shadowMap.needsUpdate = false;
    this.scene.overrideMaterial = this.depthReset;
    this.camera.layers.set(1);
    this.renderer.render(this.scene, this.camera);
    this.scene.overrideMaterial = null;
    this.camera.layers.set(0);
    this.renderer.shadowMap.needsUpdate = shadowNeeds;
    this.renderer.render(this.scene, this.camera);
  }

  onRemove() {
    this.renderer?.dispose();
  }
}
