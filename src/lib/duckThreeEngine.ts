import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

interface ObjectRig {
	obj: THREE.Object3D;
	restQuat: THREE.Quaternion;
	restScale: THREE.Vector3;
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
		head0?: ObjectRig;
		head1?: ObjectRig;
		spine1?: ObjectRig;
		spine2?: ObjectRig;
		leftLimb?: ObjectRig;
		rightLimb?: ObjectRig;
		eyeL?: ObjectRig;
		eyeR?: ObjectRig;
		eyelidL?: ObjectRig;
		eyelidR?: ObjectRig;
	} = {};

	// Reactive Obsidian lights
	private rimLeftLight!: THREE.DirectionalLight;
	private rimRightLight!: THREE.DirectionalLight;
	private amberRimLight!: THREE.DirectionalLight;
	private amberFillLight!: THREE.PointLight;
	private cursorSpecularLight!: THREE.PointLight;

	private rafId: number | null = null;
	private lastTick = performance.now();
	private visible = true;
	private disposed = false;
	private reducedMotion: boolean;

	// Pointer state (head, delayed body, fast eye spring)
	private targetNx = 0;
	private targetNy = 0;
	private smoothNx = 0;
	private smoothNy = 0;
	private bodySmoothNx = 0;
	private eyeSmoothNx = 0;
	private eyeSmoothNy = 0;
	private lastPointerMove = 0;
	private hasPointerMoved = false;

	// "Certinho" gesture (~1.1s)
	private actionActive = false;
	private actionStart = 0;
	private readonly ACTION_DURATION = 1.1;
	private onActionComplete: (() => void) | null = null;

	// Optional eyelid blink state (3.2s..5.5s, 70ms close, 110ms open, 20% double blink)
	private nextBlinkAt = performance.now() + 3400;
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
					spine2: this.findBoneBySuffix(this.modelRoot, 'Spine_2'),
					leftLimb: this.findBoneBySuffix(this.modelRoot, '0_Left_Limb_0'),
					rightLimb: this.findBoneBySuffix(this.modelRoot, '0_Right_Limb_0'),
					eyeL: this.findOptionalNode(this.modelRoot, 'DuckEye_L'),
					eyeR: this.findOptionalNode(this.modelRoot, 'DuckEye_R'),
					eyelidL: this.findOptionalNode(this.modelRoot, 'DuckEyelid_L'),
					eyelidR: this.findOptionalNode(this.modelRoot, 'DuckEyelid_R'),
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

	private updateBlink(now: number): void {
		const { eyelidL, eyelidR } = this.bones;
		if (!eyelidL && !eyelidR) return;

		let scaleFactor = 1;

		if (this.blinkState === 'idle') {
			if (now >= this.nextBlinkAt) {
				this.blinkState = 'closing';
				this.blinkPhaseStart = now;
				if (!this.doubleBlinkPending) {
					this.doubleBlinkPending = Math.random() < 0.2;
				} else {
					this.doubleBlinkPending = false;
				}
			}
		} else if (this.blinkState === 'closing') {
			const p = Math.min(1, (now - this.blinkPhaseStart) / 70);
			scaleFactor = 1 - p * 0.94;
			if (p >= 1) {
				this.blinkState = 'opening';
				this.blinkPhaseStart = now;
			}
		} else if (this.blinkState === 'opening') {
			const p = Math.min(1, (now - this.blinkPhaseStart) / 110);
			scaleFactor = 0.06 + p * 0.94;
			if (p >= 1) {
				this.blinkState = 'idle';
				scaleFactor = 1;
				this.nextBlinkAt = this.doubleBlinkPending
					? now + 130
					: now + 3200 + Math.random() * 2300;
			}
		}

		if (eyelidL) eyelidL.obj.scale.y = eyelidL.restScale.y * scaleFactor;
		if (eyelidR) eyelidR.obj.scale.y = eyelidR.restScale.y * scaleFactor;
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

		// Head tilt curioso (roll 5°..8° proporcional aos extremos horizontais)
		let headRollRad = -this.smoothNx * THREE.MathUtils.degToRad(6.5);

		// Respiração composta (~0.35 Hz): Spine_1 + abertura sutil das asas (±2.5°)
		const breathWave = Math.sin(t * Math.PI * 2 * 0.35);
		const breathPitch = breathWave * 0.032;
		const wingBreathRoll = (breathWave * 0.5 + 0.5) * THREE.MathUtils.degToRad(2.5);

		// Follow-through elástico do tronco e asas atrás do giro horizontal (±7°)
		const bodyYawRad = THREE.MathUtils.degToRad(this.bodySmoothNx * 7.0);
		this.applyWorldDelta(this.bones.spine1, breathPitch, bodyYawRad * 0.45, 0);
		this.applyWorldDelta(this.bones.spine2, breathPitch * 0.4, bodyYawRad * 0.55, 0);

		let leftWingPitch = 0;
		let leftWingRoll = -wingBreathRoll + this.bodySmoothNx * 0.04;
		let rightWingPitch = 0;
		let rightWingRoll = wingBreathRoll + this.bodySmoothNx * 0.04;

		// Gesto de "certinho" (~1.1s): duplo aceno afirmativo + asa direita erguida + leve head tilt
		if (this.actionActive) {
			const progress = (now - this.actionStart) / (this.ACTION_DURATION * 1000);
			if (progress >= 1) {
				this.actionActive = false;
				const cb = this.onActionComplete;
				this.onActionComplete = null;
				cb?.();
			} else {
				const envelope = Math.sin(progress * Math.PI);
				// Duplo aceno afirmativo
				pitchRad += Math.sin(progress * Math.PI * 4) * 0.16 * envelope;
				// Leve inclinação curiosa de aprovação
				headRollRad += 0.11 * envelope;
				// Erguida confiante da asa direita
				rightWingPitch += -0.42 * envelope;
				rightWingRoll += envelope * (0.85 + Math.sin(progress * Math.PI * 3) * 0.16);
				// Pequeno contrapeso da asa esquerda
				leftWingRoll -= 0.14 * envelope;
			}
		}

		this.applyWorldDelta(this.bones.leftLimb, leftWingPitch, bodyYawRad * 0.3, leftWingRoll);
		this.applyWorldDelta(this.bones.rightLimb, rightWingPitch, bodyYawRad * 0.3, rightWingRoll);

		// Head_0 (30%) + Head_1 (70% + tilt curioso)
		this.applyWorldDelta(this.bones.head0, pitchRad * 0.3, yawRad * 0.3, 0);
		this.applyWorldDelta(this.bones.head1, pitchRad * 0.7, yawRad * 0.7, headRollRad);

		// Olhos opcionais plug-and-play (DuckEye_L / DuckEye_R: ±18° H, ±12° V)
		if (this.bones.eyeL || this.bones.eyeR) {
			const eyeYaw = THREE.MathUtils.degToRad(this.eyeSmoothNx * 18);
			const eyePitch = THREE.MathUtils.degToRad(this.eyeSmoothNy * 12);
			this.applyWorldDelta(this.bones.eyeL, eyePitch, eyeYaw, 0);
			this.applyWorldDelta(this.bones.eyeR, eyePitch, eyeYaw, 0);
		}

		// Pálpebras opcionais (piscar orgânico)
		this.updateBlink(now);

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
