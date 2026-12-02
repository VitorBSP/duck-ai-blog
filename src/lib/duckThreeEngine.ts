import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
	attachProceduralEyes,
	type DuckEyesController,
	type EyeRigConfig,
} from './duckEyesRig';
import { createDuckLimbsController, type DuckLimbsController } from './duckLimbsAnim';

interface ObjectRig {
	obj: THREE.Object3D;
	restQuat: THREE.Quaternion;
	restScale: THREE.Vector3;
	parentWorldQuat: THREE.Quaternion;
	parentWorldQuatInv: THREE.Quaternion;
}

export interface DuckThreeCallbacks {
	onTelemetry?: (info: { yawDeg: number; pitchDeg: number; fps: number }) => void;
	onReady?: (info: { hasProceduralEyes: boolean }) => void;
}

export class DuckThreeEngine {
	private canvas: HTMLCanvasElement;
	private renderer: THREE.WebGLRenderer;
	private scene: THREE.Scene;
	private camera: THREE.PerspectiveCamera;
	private modelRoot: THREE.Object3D | null = null;
	private modelUrl: string;

	private bones: {
		head0?: ObjectRig;
		head1?: ObjectRig;
		spine1?: ObjectRig;
		spine2?: ObjectRig;
		eyeL?: ObjectRig;
		eyeR?: ObjectRig;
		eyelidL?: ObjectRig;
		eyelidR?: ObjectRig;
	} = {};

	private eyesCtrl: DuckEyesController | null = null;
	private limbsCtrl: DuckLimbsController | null = null;
	private hasNativeEyes = false;

	// Reactive Obsidian lights
	private rimLeftLight!: THREE.DirectionalLight;
	private rimRightLight!: THREE.DirectionalLight;
	private amberRimLight!: THREE.DirectionalLight;
	private amberFillLight!: THREE.PointLight;
	private cursorSpecularLight!: THREE.PointLight;

	private rafId: number | null = null;
	private startTime = performance.now();
	private lastTick = performance.now();
	private visible = true;
	private disposed = false;
	private reducedMotion: boolean;

	// Pointer state
	private targetNx = 0;
	private targetNy = 0;
	private smoothNx = 0;
	private smoothNy = 0;
	private bodySmoothNx = 0;
	private eyeSmoothNx = 0;
	private eyeSmoothNy = 0;
	private lastPointerMove = performance.now();
	private hasPointerMoved = false;

	// "Certinho" gesture (~1.05s)
	private actionActive = false;
	private actionStart = 0;
	private readonly ACTION_DURATION = 1.05;
	private onActionComplete: (() => void) | null = null;

	// Native eyelid blink state (when GLB already contains DuckEye_L/R + DuckEyelid_L/R)
	private nextBlinkAt = performance.now() + 3000;
	private blinkState: 'idle' | 'closing' | 'opening' = 'idle';
	private blinkPhaseStart = 0;
	private doubleBlinkPending = false;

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
		callbacks: DuckThreeCallbacks = {},
		modelUrl = '/models/duck-rigged.glb'
	) {
		this.canvas = canvas;
		this.reducedMotion = reducedMotion;
		this.callbacks = callbacks;
		this.modelUrl = modelUrl;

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
		const keyLight = new THREE.DirectionalLight(0xfff8ef, 1.82);
		keyLight.position.set(0.35, 2.2, 3.2);
		this.scene.add(keyLight);

		// Rim light esquerda teal (#14B8A6)
		this.rimLeftLight = new THREE.DirectionalLight(0x14b8a6, 2.0);
		this.rimLeftLight.position.set(-2.5, 1.9, -2.0);
		this.scene.add(this.rimLeftLight);

		// Rim light direita teal base + rim âmbar (#F59E0B) reativo
		this.rimRightLight = new THREE.DirectionalLight(0x14b8a6, 1.75);
		this.rimRightLight.position.set(2.5, 1.9, -2.0);
		this.scene.add(this.rimRightLight);

		this.amberRimLight = new THREE.DirectionalLight(0xf59e0b, 0.9);
		this.amberRimLight.position.set(2.6, 1.5, -1.6);
		this.scene.add(this.amberRimLight);

		// Preenchimento âmbar (#F59E0B) sutil vindo de baixo
		this.amberFillLight = new THREE.PointLight(0xf59e0b, 1.35, 6);
		this.amberFillLight.position.set(0, 0.15, 1.6);
		this.scene.add(this.amberFillLight);

		// PointLight curto para reflexo especular dinâmico nos óculos acompanhando o cursor
		this.cursorSpecularLight = new THREE.PointLight(0xe0f2fe, 1.25, 3.4, 2);
		this.cursorSpecularLight.position.set(0, 1.15, 1.65);
		this.scene.add(this.cursorSpecularLight);
	}

	private createRig(obj: THREE.Object3D): ObjectRig {
		const restQuat = obj.quaternion.clone();
		const restScale = obj.scale.clone();
		const parentWorldQuat = new THREE.Quaternion();
		if (obj.parent) {
			obj.parent.getWorldQuaternion(parentWorldQuat);
		}
		const parentWorldQuatInv = parentWorldQuat.clone().invert();
		return { obj, restQuat, restScale, parentWorldQuat, parentWorldQuatInv };
	}

	private findBoneBySuffix(root: THREE.Object3D, suffix: string): ObjectRig | undefined {
		let found: THREE.Bone | null = null;
		root.traverse((obj) => {
			if (!found && (obj as THREE.Bone).isBone && obj.name.endsWith(suffix)) {
				found = obj as THREE.Bone;
			}
		});
		return found ? this.createRig(found) : undefined;
	}

	private findOptionalNode(root: THREE.Object3D, name: string): ObjectRig | undefined {
		const found = root.getObjectByName(name);
		return found ? this.createRig(found) : undefined;
	}

	private loadModel(): void {
		const loader = new GLTFLoader();
		loader.load(
			this.modelUrl,
			(gltf) => {
				if (this.disposed) return;
				this.modelRoot = gltf.scene;
				this.scene.add(this.modelRoot);
				this.modelRoot.updateMatrixWorld(true);

				const head0 = this.findBoneBySuffix(this.modelRoot, 'Head_0');
				const head1 = this.findBoneBySuffix(this.modelRoot, 'Head_1');
				const eyeL = this.findOptionalNode(this.modelRoot, 'DuckEye_L');
				const eyeR = this.findOptionalNode(this.modelRoot, 'DuckEye_R');
				const eyelidL = this.findOptionalNode(this.modelRoot, 'DuckEyelid_L');
				const eyelidR = this.findOptionalNode(this.modelRoot, 'DuckEyelid_R');

				this.bones = {
					head0,
					head1,
					spine1: this.findBoneBySuffix(this.modelRoot, 'Spine_1'),
					spine2: this.findBoneBySuffix(this.modelRoot, 'Spine_2'),
					eyeL,
					eyeR,
					eyelidL,
					eyelidR,
				};

				// Se o GLB já possuir os 4 nós nativos, anima-os; caso contrário anexa olhos procedurais
				this.hasNativeEyes = Boolean(eyeL && eyeR && eyelidL && eyelidR);
				if (!this.hasNativeEyes) {
					const targetHeadBone = (head1?.obj ?? head0?.obj) as THREE.Bone | undefined;
					if (targetHeadBone) {
						this.eyesCtrl = attachProceduralEyes(targetHeadBone);
					}
				}

				// Controlador de asas e pernas
				this.limbsCtrl = createDuckLimbsController(this.modelRoot);

				this.renderOnce();
				this.callbacks.onReady?.({ hasProceduralEyes: Boolean(this.eyesCtrl) });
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

	public getEyeConfig(): EyeRigConfig | null {
		return this.eyesCtrl ? { ...this.eyesCtrl.config } : null;
	}

	public setEyeConfig(partial: Partial<EyeRigConfig>): void {
		if (!this.eyesCtrl) return;
		this.eyesCtrl.setConfig(partial);
		this.renderOnce();
	}

	private applyWorldDelta(rig: ObjectRig | undefined, pitchRad: number, yawRad: number, rollRad = 0): void {
		if (!rig) return;
		this.tmpEuler.set(pitchRad, yawRad, rollRad, 'YXZ');
		this.tmpWorldDelta.setFromEuler(this.tmpEuler);
		this.tmpLocalDelta
			.copy(rig.parentWorldQuatInv)
			.multiply(this.tmpWorldDelta)
			.multiply(rig.parentWorldQuat);
		rig.obj.quaternion.copy(this.tmpLocalDelta).multiply(rig.restQuat);
	}

	private updateNativeBlink(now: number): void {
		const { eyelidL, eyelidR } = this.bones;
		if (!eyelidL || !eyelidR) return;

		let blinkFactor = 0;

		if (this.blinkState === 'idle') {
			if (now >= this.nextBlinkAt) {
				this.blinkState = 'closing';
				this.blinkPhaseStart = now;
				this.doubleBlinkPending = !this.doubleBlinkPending && Math.random() < 0.2;
			}
		} else if (this.blinkState === 'closing') {
			const p = Math.min(1, (now - this.blinkPhaseStart) / 70);
			blinkFactor = p;
			if (p >= 1) {
				this.blinkState = 'opening';
				this.blinkPhaseStart = now;
			}
		} else if (this.blinkState === 'opening') {
			const p = Math.min(1, (now - this.blinkPhaseStart) / 110);
			blinkFactor = 1 - p;
			if (p >= 1) {
				this.blinkState = 'idle';
				blinkFactor = 0;
				this.nextBlinkAt = this.doubleBlinkPending
					? now + 120
					: now + 3000 + Math.random() * 2500;
			}
		}

		const openX = THREE.MathUtils.degToRad(-60);
		const closedX = THREE.MathUtils.degToRad(15);
		const rotX = THREE.MathUtils.lerp(openX, closedX, blinkFactor);
		eyelidL.obj.rotation.x = rotX;
		eyelidR.obj.rotation.x = rotX;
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
		this.limbsCtrl?.triggerConfirm();
		this.eyesCtrl?.triggerBlink();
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
		const elapsedSec = (now - this.startTime) * 0.001;
		const idleSeconds = this.hasPointerMoved ? Math.max(0, (now - this.lastPointerMove) / 1000) : 999;
		const isIdle = !this.hasPointerMoved || idleSeconds > 1.8;
		const goalNx = isIdle ? Math.sin(t * 0.72) * 0.4 : this.targetNx;
		const goalNy = isIdle ? Math.sin(t * 0.5) * 0.16 : this.targetNy;

		// Molas separadas: olhos rápidos, cabeça ágil, tronco com follow-through elástico
		const headAlpha = 1 - Math.exp(-9.5 * dtSec);
		const bodyAlpha = 1 - Math.exp(-4.2 * dtSec);
		const eyeAlpha = 1 - Math.exp(-16.0 * dtSec);

		this.smoothNx += (goalNx - this.smoothNx) * headAlpha;
		this.smoothNy += (goalNy - this.smoothNy) * headAlpha;
		this.bodySmoothNx += (goalNx - this.bodySmoothNx) * bodyAlpha;
		this.eyeSmoothNx += (goalNx - this.eyeSmoothNx) * eyeAlpha;
		this.eyeSmoothNy += (goalNy - this.eyeSmoothNy) * eyeAlpha;

		// Cabeça lidera: Yaw ±45°, Pitch -20° (cima) até +26° (baixo)
		const yawDeg = this.smoothNx * 45;
		const pitchDeg = this.smoothNy < 0 ? this.smoothNy * 20 : this.smoothNy * 26;
		const yawRad = THREE.MathUtils.degToRad(yawDeg);
		let pitchRad = THREE.MathUtils.degToRad(pitchDeg);

		// Head tilt curioso (roll ~6.5° proporcional aos extremos horizontais)
		let headRollRad = -this.smoothNx * THREE.MathUtils.degToRad(6.5);

		// Respiração contínua (~0.35 Hz) e follow-through elástico do tronco (±7°)
		const breathPitch = Math.sin(t * Math.PI * 2 * 0.35) * 0.032;
		const bodyYawRad = THREE.MathUtils.degToRad(this.bodySmoothNx * 7.0);
		this.applyWorldDelta(this.bones.spine1, breathPitch, bodyYawRad * 0.45, 0);
		this.applyWorldDelta(this.bones.spine2, breathPitch * 0.4, bodyYawRad * 0.55, 0);

		// Gesto de "certinho" (~1.05s): duplo aceno afirmativo da cabeça + leve head tilt
		if (this.actionActive) {
			const progress = (now - this.actionStart) / (this.ACTION_DURATION * 1000);
			if (progress >= 1) {
				this.actionActive = false;
				const cb = this.onActionComplete;
				this.onActionComplete = null;
				cb?.();
			} else {
				const envelope = Math.sin(progress * Math.PI);
				pitchRad += Math.sin(progress * Math.PI * 4) * 0.16 * envelope;
				headRollRad += 0.11 * envelope;
			}
		}

		// Head_0 (30%) + Head_1 (70% + tilt curioso)
		this.applyWorldDelta(this.bones.head0, pitchRad * 0.3, yawRad * 0.3, 0);
		this.applyWorldDelta(this.bones.head1, pitchRad * 0.7, yawRad * 0.7, headRollRad);

		// Atualiza matrizes do esqueleto antes de atualizar olhos/asas
		// Asas e pernas (duckLimbsAnim.ts)
		this.limbsCtrl?.update(dtSec, elapsedSec, idleSeconds, this.reducedMotion);

		// Olhos: nós nativos (se existirem no GLB) ou olhos procedurais (duckEyesRig.ts)
		if (this.hasNativeEyes) {
			const eyeYaw = THREE.MathUtils.degToRad(this.eyeSmoothNx * 18);
			const eyePitch = THREE.MathUtils.degToRad(this.eyeSmoothNy * 12);
			this.applyWorldDelta(this.bones.eyeL, eyePitch, eyeYaw, 0);
			this.applyWorldDelta(this.bones.eyeR, eyePitch, eyeYaw, 0);
			this.updateNativeBlink(now);
		} else {
			this.eyesCtrl?.update(dtSec, goalNx, goalNy, this.reducedMotion);
		}

		// Iluminação reativa Obsidian
		const leftBias = Math.max(0, -this.smoothNx);
		const rightBias = Math.max(0, this.smoothNx);
		this.rimLeftLight.intensity = 1.85 + leftBias * 1.45 - rightBias * 0.45;
		this.rimRightLight.intensity = 1.75 - leftBias * 0.4 - rightBias * 0.25;
		this.amberRimLight.intensity = 0.75 + rightBias * 2.25 - leftBias * 0.45;
		this.amberFillLight.intensity = 1.25 + rightBias * 0.55 - leftBias * 0.25;

		// PointLight curto acompanhando o cursor para reflexo nos óculos
		this.cursorSpecularLight.position.set(
			this.smoothNx * 1.15,
			1.15 - this.smoothNy * 0.65,
			1.65
		);

		this.renderOnce();
		this.callbacks.onTelemetry?.({ yawDeg, pitchDeg, fps: this.currentFps });

		this.rafId = requestAnimationFrame(this.loop);
	};

	public dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.stopLoop();

		this.eyesCtrl?.dispose();
		this.eyesCtrl = null;
		this.limbsCtrl = null;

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
