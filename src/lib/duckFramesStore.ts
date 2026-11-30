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

	private async decodeFrame(url: string): Promise<DuckFrame | null> {
		try {
			const res = await fetch(url, { priority: 'low' as RequestPriority });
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

	/**
	 * Fase 1: carrega apenas frame_0001.webp imediatamente para proteger o LCP.
	 * Fase 2: baixa e decodifica o restante em lotes assíncronos em segundo plano.
	 */
	public init(): Promise<void> {
		if (this.initialPromise) return this.initialPromise;

		this.initialPromise = (async () => {
			const first = await this.decodeFrame(LOOK_AROUND_PATH(0));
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

		const schedule = (fn: () => void) => {
			if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
				(window as Window & { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback(fn, { timeout: 300 });
			} else {
				setTimeout(fn, 16);
			}
		};

		const loadInBatches = async (
			indices: number[],
			loader: (idx: number) => Promise<void>,
			batchSize: number
		) => {
			for (let i = 0; i < indices.length; i += batchSize) {
				const slice = indices.slice(i, i + batchSize);
				await Promise.all(slice.map(loader));
				this.notify();
				await new Promise<void>((resolve) => schedule(resolve));
			}
		};

		schedule(async () => {
			// Carrega primeiro frames-chave espaçados (a cada 4) para resposta rápida 360°
			const keyIndices: number[] = [];
			const restIndices: number[] = [];
			for (let i = 1; i < LOOK_AROUND_COUNT; i++) {
				if (i % 4 === 0) keyIndices.push(i);
				else restIndices.push(i);
			}

			await loadInBatches(
				keyIndices,
				async (idx) => {
					if (!this.lookAround[idx]) {
						this.lookAround[idx] = await this.decodeFrame(LOOK_AROUND_PATH(idx));
					}
				},
				8
			);

			await loadInBatches(
				restIndices,
				async (idx) => {
					if (!this.lookAround[idx]) {
						this.lookAround[idx] = await this.decodeFrame(LOOK_AROUND_PATH(idx));
					}
				},
				10
			);

			const actionIndices = Array.from({ length: ACTION_COUNT }, (_, i) => i);
			await loadInBatches(
				actionIndices,
				async (idx) => {
					if (!this.action[idx]) {
						const bmp = await this.decodeFrame(ACTION_PATH(idx));
						if (bmp) {
							this.action[idx] = bmp;
							this.actionLoadedCount++;
						}
					}
				},
				8
			);
		});
	}

	public getLookAroundFrame(index: number): { frame: DuckFrame | null; resolvedIndex: number } {
		const norm = ((Math.round(index) % LOOK_AROUND_COUNT) + LOOK_AROUND_COUNT) % LOOK_AROUND_COUNT;
		const exact = this.lookAround[norm];
		if (exact) return { frame: exact, resolvedIndex: norm };

		// Fallback para o frame carregado mais próximo enquanto a Fase 2 termina
		for (let offset = 1; offset < LOOK_AROUND_COUNT; offset++) {
			const right = (norm + offset) % LOOK_AROUND_COUNT;
			if (this.lookAround[right]) return { frame: this.lookAround[right], resolvedIndex: right };
			const left = (norm - offset + LOOK_AROUND_COUNT) % LOOK_AROUND_COUNT;
			if (this.lookAround[left]) return { frame: this.lookAround[left], resolvedIndex: left };
		}
		return { frame: null, resolvedIndex: 0 };
	}

	public getActionFrame(index: number): DuckFrame | null {
		const clamped = Math.max(0, Math.min(ACTION_COUNT - 1, Math.round(index)));
		if (this.action[clamped]) return this.action[clamped];
		for (let offset = 1; offset < ACTION_COUNT; offset++) {
			if (clamped - offset >= 0 && this.action[clamped - offset]) return this.action[clamped - offset];
			if (clamped + offset < ACTION_COUNT && this.action[clamped + offset]) return this.action[clamped + offset];
		}
		return this.lookAround[0];
	}

	public isActionReady(): boolean {
		return this.actionLoadedCount >= Math.floor(ACTION_COUNT * 0.5);
	}
}

export const duckFramesStore = new DuckFramesStore();
