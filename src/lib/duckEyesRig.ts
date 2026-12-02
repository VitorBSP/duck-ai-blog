import * as THREE from 'three';

export interface EyeRigConfig {
  /** Posição local relativa ao osso Head_1 (ajustável no modo HUD) */
  offsetX: number; // metade da distância entre os olhos
  offsetY: number; // altura
  offsetZ: number; // profundidade (frente/trás atrás das lentes)
  eyeRadius: number;
  maxYawRad: number;
  maxPitchRad: number;
}

export const DEFAULT_EYE_CONFIG: EyeRigConfig = {
  offsetX: 0.068,
  offsetY: 0.156,
  offsetZ: 0.108,
  eyeRadius: 0.045,
  maxYawRad: THREE.MathUtils.degToRad(16),
  maxPitchRad: THREE.MathUtils.degToRad(11),
};

export interface DuckEyesController {
  group: THREE.Group;
  config: EyeRigConfig;
  update: (dt: number, nx: number, ny: number, reducedMotion: boolean) => void;
  setConfig: (partial: Partial<EyeRigConfig>) => void;
  triggerBlink: () => void;
  dispose: () => void;
}

function createEyeballTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Esclera branca suave (evita contraste estourado no fundo escuro)
  ctx.fillStyle = '#DCE6EA';
  ctx.fillRect(0, 0, size, size);

  // Centro da textura mapeado na frente da esfera (u = 0.5, v = 0.5)
  const cx = size * 0.5;
  const cy = size * 0.5;

  // Anel sutil de íris teal escura (um pouco maior para olhar mais natural e menos esbugalhado)
  const irisGrad = ctx.createRadialGradient(cx, cy, 16, cx, cy, 58);
  irisGrad.addColorStop(0, '#071115');
  irisGrad.addColorStop(0.68, '#0D3840');
  irisGrad.addColorStop(1, '#061519');
  ctx.beginPath();
  ctx.arc(cx, cy, 58, 0, Math.PI * 2);
  ctx.fillStyle = irisGrad;
  ctx.fill();

  // Pupila preta central
  ctx.beginPath();
  ctx.arc(cx, cy, 35, 0, Math.PI * 2);
  ctx.fillStyle = '#05070A';
  ctx.fill();

  // Catchlight (brilho estilo Pixar)
  ctx.beginPath();
  ctx.arc(cx - 14, cy - 14, 10, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(cx + 12, cy + 12, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function attachProceduralEyes(
  headBone: THREE.Bone,
  initialConfig: Partial<EyeRigConfig> = {}
): DuckEyesController {
  const config: EyeRigConfig = { ...DEFAULT_EYE_CONFIG, ...initialConfig };

  headBone.updateMatrixWorld(true);
  const headWorldQuat = new THREE.Quaternion();
  headBone.getWorldQuaternion(headWorldQuat);

  const group = new THREE.Group();
  group.name = 'DuckProceduralEyesGroup';
  group.quaternion.copy(headWorldQuat).invert();
  headBone.add(group);

  const eyeTex = createEyeballTexture();
  const eyeGeo = new THREE.SphereGeometry(1, 24, 18);
  // Gira a geometria para que o centro UV (pupila) aponte para +Z local
  eyeGeo.rotateY(-Math.PI / 2);

  const eyeMat = new THREE.MeshStandardMaterial({
    map: eyeTex,
    roughness: 0.14,
    metalness: 0.04,
  });

  // Meia-esfera superior para a pálpebra
  const lidGeo = new THREE.SphereGeometry(1.07, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.55);
  const lidMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#1A6E78'),
    roughness: 0.72,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });

  const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
  const eyeR = new THREE.Mesh(eyeGeo, eyeMat);
  const lidL = new THREE.Mesh(lidGeo, lidMat);
  const lidR = new THREE.Mesh(lidGeo, lidMat);

  eyeL.name = 'DuckEye_L';
  eyeR.name = 'DuckEye_R';
  lidL.name = 'DuckEyelid_L';
  lidR.name = 'DuckEyelid_R';

  group.add(eyeL, eyeR, lidL, lidR);

  const applyLayout = () => {
    const r = config.eyeRadius;
    // Levemente achatado em Z (0.68) e mais alto (1.12) para encaixar rente atrás dos óculos sem esbugalhar
    const sx = r * 1.06;
    const sy = r * 1.12;
    const sz = r * 0.68;
    eyeL.scale.set(sx, sy, sz);
    eyeR.scale.set(sx, sy, sz);
    lidL.scale.set(sx, sy, sz);
    lidR.scale.set(sx, sy, sz);

    eyeL.position.set( config.offsetX, config.offsetY, config.offsetZ);
    eyeR.position.set(-config.offsetX, config.offsetY, config.offsetZ);
    lidL.position.copy(eyeL.position);
    lidR.position.copy(eyeR.position);
  };
  applyLayout();

  // Estado de rastreamento ocular (mola mais rápida que a cabeça)
  let curYaw = 0;
  let curPitch = 0;

  // Estado de piscada (pálpebra aberta mais recuada para não vazar de perfil)
  const OPEN_ROT_X = THREE.MathUtils.degToRad(-82);
  const CLOSED_ROT_X = THREE.MathUtils.degToRad(18);
  let blinkTimer = 2.5 + Math.random() * 2.5;
  let blinkElapsed = -1;
  let doubleBlinkPending = false;
  const CLOSE_DUR = 0.07;
  const OPEN_DUR = 0.11;

  const triggerBlink = () => {
    blinkElapsed = 0;
  };

  const update = (dt: number, nx: number, ny: number, reducedMotion: boolean) => {
    if (reducedMotion) {
      eyeL.rotation.set(0, 0, 0);
      eyeR.rotation.set(0, 0, 0);
      lidL.rotation.x = OPEN_ROT_X;
      lidR.rotation.x = OPEN_ROT_X;
      return;
    }

    // 1. Olhos lideram o olhar com resposta rápida (~16/s)
    const targetYaw = THREE.MathUtils.clamp(nx, -1, 1) * config.maxYawRad;
    const targetPitch = THREE.MathUtils.clamp(ny, -1, 1) * config.maxPitchRad;
    const smooth = 1 - Math.exp(-16 * dt);
    curYaw += (targetYaw - curYaw) * smooth;
    curPitch += (targetPitch - curPitch) * smooth;

    eyeL.rotation.set(curPitch, curYaw, 0);
    eyeR.rotation.set(curPitch, curYaw, 0);

    // 2. Piscada automática (com 20% de chance de piscada dupla)
    let blinkFactor = 0;
    if (blinkElapsed >= 0) {
      blinkElapsed += dt;
      if (blinkElapsed < CLOSE_DUR) {
        blinkFactor = blinkElapsed / CLOSE_DUR;
      } else if (blinkElapsed < CLOSE_DUR + OPEN_DUR) {
        blinkFactor = 1 - (blinkElapsed - CLOSE_DUR) / OPEN_DUR;
      } else {
        blinkElapsed = -1;
        if (doubleBlinkPending) {
          doubleBlinkPending = false;
          blinkTimer = 0.12;
        } else {
          blinkTimer = 3.0 + Math.random() * 2.5;
        }
      }
    } else {
      blinkTimer -= dt;
      if (blinkTimer <= 0) {
        blinkElapsed = 0;
        doubleBlinkPending = Math.random() < 0.2;
      }
    }

    const lidRotX = THREE.MathUtils.lerp(OPEN_ROT_X, CLOSED_ROT_X, blinkFactor);
    lidL.rotation.x = lidRotX;
    lidR.rotation.x = lidRotX;
  };

  return {
    group,
    config,
    update,
    setConfig: (partial) => {
      Object.assign(config, partial);
      applyLayout();
    },
    triggerBlink,
    dispose: () => {
      eyeGeo.dispose();
      eyeMat.dispose();
      eyeTex.dispose();
      lidGeo.dispose();
      lidMat.dispose();
      headBone.remove(group);
    },
  };
}