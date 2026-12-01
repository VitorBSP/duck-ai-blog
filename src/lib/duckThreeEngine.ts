import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

interface BoneRig {
	bone: THREE.Bone;
	restQuat: THREE.Quaternion;
	parentWorldQuat: THREE.Quaternion;
	parentWorldQuatInv: THREE.Quaternion;
}

export interface DuckThreeCallbacks {
	onTelemetry?: (info: { yawDeg: number; pitchDeg: number; fps: number }) => void;
	onReady?: () => void;
}

export class DuckThreeEngine {
	private canvas: HTMLCanvasElement;
	private renderer: THREE.WebGLRenderer;
	private scene: THREE.Scene;
	private camera: THREE.PerspectiveCamera;
	private modelRoot: THREE.Object3D | null = null;

	private bones: {
		head0?: BoneRig;
		head1?: BoneRig;
		spine1?: BoneRig;
		leftLimb?: BoneRig;
		rightLimb?: BoneRig;
	} = {};

	private rafId: number | null = null;
	private lastTick = performance.now();
	private visible = true;
	private disposed = false;
	private reducedMotion: boolean;

	// Pointer state
	private targetNx = 0;
	private targetNy = 0;
	private smoothNx = 0;
	private smoothNy = 0;
	private lastPointerMove = 0;
	private hasPointerMoved = false;

	// Action state (~1.2s wave + affirmative nod)
	private actionActive = false;
	private actionStart = 0;
	private readonly ACTION_DURATION = 1.25;
	private onActionComplete: (() => void) | null = null;

	// FPS meter
	private fpsFrames = 0;
	private fpsLastSample = performance.now();
	private currentFps = 60;

	// Reusable math objects (zero GC pressure in render loop)
	private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
	private readonly tmpWorldDelta = new THREE.Quaternion();
	private readonly tmpLocalDelta = new THREE.Quaternion();

	private callbacks: DuckThreeCallbacks;

	constructor(
		canvas: HTMLCanvasElement,
		width: number,
		height: number,
		reducedMotion: boolean,
		callbacks: DuckThreeCallbacks = {}
	) {
		this.canvas = canvas;
		this.reducedMotion = reducedMotion;
		this.callbacks = callbacks;

		this.renderer = new THREE.WebGLRenderer({
			canvas,
			alpha: true,
			antialias: true,
			powerPreference: 'high-performance',
		});
		this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
		this.renderer.setSize(Math.max(1, width), Math.max(1, height), false);
		this.renderer.setClearColor(0x000000, 0);
		this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
		this.renderer.toneMappingExposure = 1.08;
		this.renderer.outputColorSpace = THREE.SRGBColorSpace;

		this.scene = new THREE.Scene();

		// Câmera frontal em plano médio (cintura/patas até o topete)
		this.camera = new THREE.PerspectiveCamera(
			32,
			Math.max(1, width) / Math.max(1, height),
			0.1,
			30
		);
		this.camera.position.set(0, 1.04, 3.05);
		this.camera.lookAt(0, 0.96, 0);

		this.setupLights();
		this.loadModel();
	}

	private setupLights(): void {
		const hemi = new THREE.HemisphereLight(0xf3f6f9, 0x0b141a, 0.65);
		this.scene.add(hemi);

		// Luz principal suave frontal
		const keyLight = new THREE.DirectionalLight(0xfff8ef, 1.85);
		keyLight.position.set(0.35, 2.2, 3.2);
		this.scene.add(keyLight);

		// Duas rim lights teal (#14B8A6) laterais traseiras
		const rimLeft = new THREE.DirectionalLight(0x14b8a6, 2.15);
		rimLeft.position.set(-2.5, 1.9, -2.0);
		this.scene.add(rimLeft);

		const rimRight = new THREE.DirectionalLight(0x14b8a6, 2.15);
		rimRight.position.set(2.5, 1.9, -2.0);
		this.scene.add(rimRight);

		// Preenchimento âmbar (#F59E0B) sutil vindo de baixo
		const amberFill = new THREE.PointLight(0xf59e0b, 1.45, 6);
		amberFill.position.set(0, 0.15, 1.6);
		this.scene.add(amberFill);
	}

	private findBoneBySuffix(root: THREE.Object3D, suffix: string): BoneRig | undefined {
		let found: THREE.Bone | null = null;
		root.traverse((obj) => {
			if (!found && (obj as THREE.Bone).isBone && obj.name.endsWith(suffix)) {
				found = obj as THREE.Bone;
			}
		});
		if (!found) return undefined;

		const bone = found as THREE.Bone;
		const restQuat = bone.quaternion.clone();
		const parentWorldQuat = new THREE.Quaternion();
		if (bone.parent) {
			bone.parent.getWorldQuaternion(parentWorldQuat);
		}
		const parentWorldQuatInv = parentWorldQuat.clone().invert();
		return { bone, restQuat, parentWorldQuat, parentWorldQuatInv };
	}

	private loadModel(): void {
		const loader = new GLTFLoader();
		loader.load(
			'/models/duck-rigged.glb',
			(gltf) => {
				if (this.disposed) return;
				this.modelRoot = gltf.scene;
				this.scene.add(this.modelRoot);
				this.modelRoot.updateMatrixWorld(true);

				this.bones = {
					head0: this.findBoneBySuffix(this.modelRoot, 'Head_0'),
					head1: this.findBoneBySuffix(this.modelRoot, 'Head_1'),
					spine1: this.findBoneBySuffix(this.modelRoot, 'Spine_1'),
					leftLimb: this.findBoneBySuffix(this.modelRoot, '0_Left_Limb_0'),
					rightLimb: this.findBoneBySuffix(this.modelRoot, '0_Right_Limb_0'),
				};

				this.renderOnce();
				this.callbacks.onReady?.();
				if (!this.reducedMotion && this.visible) {
					this.startLoop();
				}
			},
			undefined,
			() => {
				// Falha silenciosa se GLB não carregar
			}
		);
	}

	private applyWorldDelta(rig: BoneRig | undefined, pitchRad: number, yawRad: number, rollRad = 0): void {
		if (!rig) return;
		this.tmpEuler.set(pitchRad, yawRad, rollRad, 'YXZ');
		this.tmpWorldDelta.setFromEuler(this.tmpEuler);
		this.tmpLocalDelta
			.copy(rig.parentWorldQuatInv)
			.multiply(this.tmpWorldDelta)
			.multiply(rig.parentWorldQuat);
		rig.bone.quaternion.copy(this.tmpLocalDelta).multiply(rig.restQuat);
	}

	public setPointerTarget(nx: number, ny: number): void {
		this.targetNx = Math.max(-1, Math.min(1, nx));
		this.targetNy = Math.max(-1, Math.min(1, ny));
		this.lastPointerMove = performance.now();
		this.hasPointerMoved = true;
	}

	public triggerAction(onComplete?: () => void): void {
		if (this.reducedMotion) {
			onComplete?.();
			return;
		}
		this.actionActive = true;
		this.actionStart = performance.now();
		this.onActionComplete = onComplete ?? null;
		this.startLoop();
	}

	public resize(width: number, height: number): void {
		if (this.disposed || !width || !height) return;
		this.camera.aspect = width / height;
		this.camera.updateProjectionMatrix();
		this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
		this.renderer.setSize(width, height, false);
		this.renderOnce();
	}

	public setVisible(visible: boolean): void {
		this.visible = visible;
		if (visible && !this.reducedMotion && this.modelRoot) {
			this.startLoop();
		} else if (!visible) {
			this.stopLoop();
		}
	}

	private startLoop(): void {
		if (this.disposed || this.reducedMotion || !this.visible || this.rafId !== null) return;
		this.lastTick = performance.now();
		this.rafId = requestAnimationFrame(this.loop);
	}

	private stopLoop(): void {
		if (this.rafId !== null) {
			cancelAnimationFrame(this.rafId);
			this.rafId = null;
		}
	}

	private renderOnce(): void {
		if (this.disposed) return;
		this.renderer.render(this.scene, this.camera);
	}

	private loop = (now: number): void => {
		this.rafId = null;
		if (this.disposed || !this.visible) return;

		const dtSec = Math.min(0.05, Math.max(0.001, (now - this.lastTick) / 1000));
		this.lastTick = now;

		// FPS calculation
		this.fpsFrames++;
		if (now - this.fpsLastSample >= 500) {
			this.currentFps = Math.round((this.fpsFrames * 1000) / (now - this.fpsLastSample));
			this.fpsFrames = 0;
			this.fpsLastSample = now;
		}

		// Idle suave após 1800ms sem pointermove
		const t = now * 0.001;
		const isIdle = !this.hasPointerMoved || now - this.lastPointerMove > 1800;
		const goalNx = isIdle ? Math.sin(t * 0.75) * 0.42 : this.targetNx;
		const goalNy = isIdle ? Math.sin(t * 0.52) * 0.18 : this.targetNy;

		const alpha = 1 - Math.exp(-8.5 * dtSec);
		this.smoothNx += (goalNx - this.smoothNx) * alpha;
		this.smoothNy += (goalNy - this.smoothNy) * alpha;

		// Yaw até ±45°, Pitch de -20° (cima) até +26° (baixo)
		const yawDeg = this.smoothNx * 45;
		const pitchDeg = this.smoothNy < 0 ? this.smoothNy * 20 : this.smoothNy * 26;
		const yawRad = THREE.MathUtils.degToRad(yawDeg);
		let pitchRad = THREE.MathUtils.degToRad(pitchDeg);

		// Respiração contínua (~0.35 Hz) no Spine_1
		const breathPitch = Math.sin(t * Math.PI * 2 * 0.35) * 0.032;
		this.applyWorldDelta(this.bones.spine1, breathPitch, 0, 0);

		// Ação curta (~1.25s): aceno da asa + aceno afirmativo da cabeça
		if (this.actionActive) {
			const progress = (now - this.actionStart) / (this.ACTION_DURATION * 1000);
			if (progress >= 1) {
				this.actionActive = false;
				this.applyWorldDelta(this.bones.leftLimb, 0, 0, 0);
				this.applyWorldDelta(this.bones.rightLimb, 0, 0, 0);
				const cb = this.onActionComplete;
				this.onActionComplete = null;
				cb?.();
			} else {
				const envelope = Math.sin(progress * Math.PI);
				const waveRoll = envelope * (-0.95 + Math.sin(progress * Math.PI * 5) * 0.28);
				const wavePitch = envelope * -0.35;
				this.applyWorldDelta(this.bones.leftLimb, wavePitch, 0, waveRoll);
				// Leve aceno afirmativo com a cabeça
				pitchRad += Math.sin(progress * Math.PI * 4) * 0.14 * envelope;
			}
		}

		// Head_0 (30%) + Head_1 (70%)
		this.applyWorldDelta(this.bones.head0, pitchRad * 0.3, yawRad * 0.3, 0);
		this.applyWorldDelta(this.bones.head1, pitchRad * 0.7, yawRad * 0.7, 0);

		this.renderOnce();
		this.callbacks.onTelemetry?.({ yawDeg, pitchDeg, fps: this.currentFps });

		this.rafId = requestAnimationFrame(this.loop);
	};

	public dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.stopLoop();

		if (this.modelRoot) {
			this.modelRoot.traverse((obj) => {
				const mesh = obj as THREE.Mesh;
				if (mesh.geometry) {
					mesh.geometry.dispose();
				}
				if (mesh.material) {
					const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
					mats.forEach((m) => {
						Object.values(m).forEach((val) => {
							if (val && typeof val === 'object' && 'isTexture' in val) {
								(val as THREE.Texture).dispose();
							}
						});
						m.dispose();
					});
				}
			});
			this.scene.remove(this.modelRoot);
			this.modelRoot = null;
		}

		this.renderer.dispose();
	}
}
