import * as THREE from 'three';

export interface DuckLimbsController {
  triggerConfirm: () => void;
  update: (dt: number, elapsed: number, idleSeconds: number, reducedMotion: boolean) => void;
}

interface BoneRest {
  bone: THREE.Bone;
  rest: THREE.Quaternion;
}

const _tmpQ = new THREE.Quaternion();
const _tmpE = new THREE.Euler();
const _worldPos = new THREE.Vector3();

function applyRelativeEuler(item: BoneRest | null, rx: number, ry: number, rz: number) {
  if (!item) return;
  _tmpE.set(rx, ry, rz, 'XYZ');
  _tmpQ.setFromEuler(_tmpE);
  item.bone.quaternion.copy(item.rest).multiply(_tmpQ);
}

export function createDuckLimbsController(root: THREE.Object3D): DuckLimbsController {
  root.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(root);
  const minY = box.min.y;
  const height = Math.max(0.001, box.max.y - minY);
  const centerX = (box.min.x + box.max.x) * 0.5;

  const bones: THREE.Bone[] = [];
  root.traverse((obj) => {
    if ((obj as THREE.Bone).isBone) {
      bones.push(obj as THREE.Bone);
    }
  });

  const makeRest = (b?: THREE.Bone): BoneRest | null =>
    b ? { bone: b, rest: b.quaternion.clone() } : null;

  // Classificação automática por nome + posição Y relativa
  const upperLeft: THREE.Bone[] = [];
  const upperRight: THREE.Bone[] = [];
  const lowerFeet: THREE.Bone[] = [];

  for (const b of bones) {
    const name = b.name.toLowerCase();
    if (name.includes('head') || name.includes('spine') || name.includes('root')) continue;

    b.getWorldPosition(_worldPos);
    const relY = (_worldPos.y - minY) / height;
    const isLeft = _worldPos.x >= centerX;

    if (relY >= 0.36 && relY <= 0.78) {
      (isLeft ? upperLeft : upperRight).push(b);
    } else if (relY < 0.36) {
      lowerFeet.push(b);
    }
  }

  // Prioriza ossos explícitos do Tripo se existirem
  const wingL = makeRest(
    bones.find((b) => b.name.toLowerCase().endsWith('0_left_limb_0')) ?? upperLeft[0]
  );
  const wingR = makeRest(
    bones.find((b) => b.name.toLowerCase().endsWith('0_right_limb_0')) ?? upperRight[0]
  );
  const footTap = makeRest(lowerFeet[0]);

  // Estado da ação "certinho" (~1.05s)
  let confirmTime = -1;
  const CONFIRM_DUR = 1.05;

  // Estado da batidinha de pé no idle
  let nextTapIn = 5.0;
  let tapElapsed = -1;
  const TAP_DUR = 0.65;

  return {
    triggerConfirm: () => {
      confirmTime = 0;
    },

    update: (dt, elapsed, idleSeconds, reducedMotion) => {
      if (reducedMotion) {
        applyRelativeEuler(wingL, 0, 0, 0);
        applyRelativeEuler(wingR, 0, 0, 0);
        applyRelativeEuler(footTap, 0, 0, 0);
        return;
      }

      // 1. Respiração sutil nas duas asas (~0.35 Hz)
      const breath = Math.sin(elapsed * 2.2) * THREE.MathUtils.degToRad(2.8);
      let wingLRz = breath;
      let wingRRz = -breath;
      let wingRRx = 0;

      // 2. Ação de confirmação ("certinho" com a asa direita)
      if (confirmTime >= 0) {
        confirmTime += dt;
        const p = Math.min(confirmTime / CONFIRM_DUR, 1);
        const envelope = Math.sin(p * Math.PI); // sobe e desce suave
        const wave = Math.sin(p * Math.PI * 3) * THREE.MathUtils.degToRad(10);
        wingRRz += envelope * THREE.MathUtils.degToRad(34) + envelope * wave;
        wingRRx += envelope * THREE.MathUtils.degToRad(-14);
        if (p >= 1) confirmTime = -1;
      }

      applyRelativeEuler(wingL, 0, 0, wingLRz);
      applyRelativeEuler(wingR, wingRRx, 0, wingRRz);

      // 3. Batidinha discreta de pé quando o cursor fica parado > 4s
      let footRx = 0;
      if (idleSeconds > 4.0) {
        if (tapElapsed >= 0) {
          tapElapsed += dt;
          const t = Math.min(tapElapsed / TAP_DUR, 1);
          // Dois toques curtos
          footRx = Math.abs(Math.sin(t * Math.PI * 2)) * THREE.MathUtils.degToRad(-8);
          if (t >= 1) {
            tapElapsed = -1;
            nextTapIn = 6.0 + Math.random() * 3.0;
          }
        } else {
          nextTapIn -= dt;
          if (nextTapIn <= 0) tapElapsed = 0;
        }
      } else {
        tapElapsed = -1;
      }

      applyRelativeEuler(footTap, footRx, 0, 0);
    },
  };
}