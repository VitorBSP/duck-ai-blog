export type DuckFrame = ImageBitmap | HTMLImageElement;

export const LOOK_AROUND_COUNT = 157;
export const ACTION_COUNT = 89;

const LOOK_AROUND_PATH = (idx: number) =>
	`/frames/look-around/frame_${String(idx + 1).padStart(4, '0')}.webp`;
const ACTION_PATH = (idx: number) =>
	`/frames/action/frame_${String(idx + 1).padStart(4, '0')}.webp`;

type Listener = () => void;

class DuckFramesStore {
	private lookAround: Array<DuckFrame | null> = new Array(LOOK_AROUND_COUNT).fill(null);
	private action: Array<DuckFrame | null> = new Array(ACTION_COUNT).fill(null);
	private initialPromise: Promise<void> | null = null;
	private preloadStarted = false;
	private actionPromise: Promise<void> | null = null;
	private listeners = new Set<Listener>();
	private actionLoadedCount = 0;

	public subscribe(listener: Listener): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	private notify(): void {
		this.listeners.forEach((fn) => {
			try {
				fn();
			} catch {
				// Ignore subscriber errors
			}
		});
	}

	private async decodeFrame(url: string, priority: RequestPriority = 'low'): Promise<DuckFrame | null> {
		try {
			const res = await fetch(url, { priority });
			if (!res.ok) return null;
			const blob = await res.blob();
			if (typeof createImageBitmap === 'function') {
				return await createImageBitmap(blob);
			}
			return await new Promise<HTMLImageElement | null>((resolve) => {
				const img = new Image();
				const objUrl = URL.createObjectURL(blob);
				img.onload = () => {
					URL.revokeObjectURL(objUrl);
					resolve(img);
				};
				img.onerror = () => {
					URL.revokeObjectURL(objUrl);
					resolve(null);
				};
				img.src = objUrl;
			});
		} catch {
			return null;
		}
	}

	private scheduleIdle(fn: () => void): void {
		if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
			(
				window as Window & {
					requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number;
				}
			).requestIdleCallback(fn, { timeout: 300 });
		} else {
			setTimeout(fn, 16);
		}
	}

	private async loadInBatches(
		indices: number[],
		loader: (idx: number) => Promise<void>,
		batchSize: number
	): Promise<void> {
		for (let i = 0; i < indices.length; i += batchSize) {
			const slice = indices.slice(i, i + batchSize);
			await Promise.all(slice.map(loader));
			this.notify();
			await new Promise<void>((resolve) => this.scheduleIdle(resolve));
		}
	}

	/**
	 * Fase 1: carrega apenas frame_0001.webp com priority 'high' para proteger o LCP.
	 * Fase 2: baixa o restante do look-around em lotes assíncronos ('low').
	 * Em dispositivos pointer: coarse (mobile), carrega 1 a cada 2 frames para poupar VRAM.
	 */
	public init(): Promise<void> {
		if (this.initialPromise) return this.initialPromise;

		this.initialPromise = (async () => {
			const first = await this.decodeFrame(LOOK_AROUND_PATH(0), 'high');
			if (first) {
				this.lookAround[0] = first;
				this.notify();
			}
			this.startBackgroundPreload();
		})();

		return this.initialPromise;
	}

	private startBackgroundPreload(): void {
		if (this.preloadStarted) return;
		this.preloadStarted = true;

		const isCoarse =
			typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

		this.scheduleIdle(async () => {
			const keyIndices: number[] = [];
			const restIndices: number[] = [];
			for (let i = 1; i < LOOK_AROUND_COUNT; i++) {
				// Mobile (pointer: coarse): carrega apenas índices pares (1 a cada 2 frames)
				if (isCoarse && i % 2 !== 0) continue;
				if (i % 4 === 0) keyIndices.push(i);
				else restIndices.push(i);
			}

			await this.loadInBatches(
				keyIndices,
				async (idx) => {
					if (!this.lookAround[idx]) {
						this.lookAround[idx] = await this.decodeFrame(LOOK_AROUND_PATH(idx), 'low');
					}
				},
				8
			);

			await this.loadInBatches(
				restIndices,
				async (idx) => {
					if (!this.lookAround[idx]) {
						this.lookAround[idx] = await this.decodeFrame(LOOK_AROUND_PATH(idx), 'low');
					}
				},
				10
			);
		});
	}

	/**
	 * Lazy-load da sequência action: disparado apenas no hover/focus do botão
	 * "Deixar o Pato escolher" ou no primeiro clique/toque.
	 */
	public preloadAction(): Promise<void> {
		if (this.actionPromise) return this.actionPromise;

		this.actionPromise = (async () => {
			const isCoarse =
				typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
			const indices: number[] = [];
			for (let i = 0; i < ACTION_COUNT; i++) {
				if (isCoarse && i % 2 !== 0) continue;
				indices.push(i);
			}

			await this.loadInBatches(
				indices,
				async (idx) => {
					if (!this.action[idx]) {
						const bmp = await this.decodeFrame(ACTION_PATH(idx), 'high');
						if (bmp) {
							this.action[idx] = bmp;
							this.actionLoadedCount++;
						}
					}
				},
				10
			);
		})();

		return this.actionPromise;
	}

	public getLookAroundFrame(index: number): { frame: DuckFrame | null; resolvedIndex: number } {
		const norm = ((Math.round(index) % LOOK_AROUND_COUNT) + LOOK_AROUND_COUNT) % LOOK_AROUND_COUNT;
		const exact = this.lookAround[norm];
		if (exact) return { frame: exact, resolvedIndex: norm };

		for (let offset = 1; offset < LOOK_AROUND_COUNT; offset++) {
			const right = (norm + offset) % LOOK_AROUND_COUNT;
			if (this.lookAround[right]) return { frame: this.lookAround[right], resolvedIndex: right };
			const left = (norm - offset + LOOK_AROUND_COUNT) % LOOK_AROUND_COUNT;
			if (this.lookAround[left]) return { frame: this.lookAround[left], resolvedIndex: left };
		}
		return { frame: null, resolvedIndex: 0 };
	}

	/**
	 * Retorna par adjacente (fA, fB) com fração para blend suave apenas se ambos existirem em memória.
	 */
	public getLookAroundPair(
		exactIdx: number,
		loopStart: number,
		loopLen: number
	): {
		frameA: DuckFrame | null;
		frameB: DuckFrame | null;
		frac: number;
		indexA: number;
		indexB: number;
	} {
		const rel = ((exactIdx - loopStart) % loopLen + loopLen) % loopLen;
		const relA = Math.floor(rel);
		const relB = (relA + 1) % loopLen;
		const indexA = loopStart + relA;
		const indexB = loopStart + relB;
		const frac = rel - relA;

		const exactA = this.lookAround[indexA];
		const exactB = this.lookAround[indexB];
		if (exactA && exactB) {
			return { frameA: exactA, frameB: exactB, frac, indexA, indexB };
		}

		const fallback = this.getLookAroundFrame(indexA);
		return {
			frameA: fallback.frame,
			frameB: null,
			frac: 0,
			indexA: fallback.resolvedIndex,
			indexB: fallback.resolvedIndex,
		};
	}

	public getActionFrame(index: number): { frame: DuckFrame | null; resolvedIndex: number } {
		const clamped = Math.max(0, Math.min(ACTION_COUNT - 1, Math.round(index)));
		if (this.action[clamped]) return { frame: this.action[clamped], resolvedIndex: clamped };
		for (let offset = 1; offset < ACTION_COUNT; offset++) {
			if (clamped - offset >= 0 && this.action[clamped - offset]) {
				return { frame: this.action[clamped - offset], resolvedIndex: clamped - offset };
			}
			if (clamped + offset < ACTION_COUNT && this.action[clamped + offset]) {
				return { frame: this.action[clamped + offset], resolvedIndex: clamped + offset };
			}
		}
		return { frame: this.lookAround[0], resolvedIndex: -1 };
	}

	public isActionReady(): boolean {
		return this.actionLoadedCount >= 12;
	}
}

export const duckFramesStore = new DuckFramesStore();
