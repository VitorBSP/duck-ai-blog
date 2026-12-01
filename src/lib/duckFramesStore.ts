export type DuckFrame = ImageBitmap | HTMLImageElement;

export interface GridManifest {
	cols: number;
	rows: number;
	mirrored: boolean;
	startCol: number;
	yaw: [number, number];
	pitch: [number, number];
	width: number;
	height: number;
	frame: string;
}

const MANIFEST_URL = '/frames/grid/manifest.json';
const POSTER_URL = '/frames/grid/poster.webp';

type Listener = () => void;

class DuckFramesStore {
	private manifest: GridManifest | null = null;
	private poster: DuckFrame | null = null;
	private grid: Array<Array<DuckFrame | null>> = [];
	private initPromise: Promise<GridManifest | null> | null = null;
	private preloadStarted = false;
	private listeners = new Set<Listener>();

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
			).requestIdleCallback(fn, { timeout: 250 });
		} else {
			setTimeout(fn, 16);
		}
	}

	private formatFrameUrl(pattern: string, row: number, col: number): string {
		const rStr = String(row).padStart(2, '0');
		const cStr = String(col).padStart(2, '0');
		const filename = pattern
			.replace('{row:02d}', rStr)
			.replace('{col:02d}', cStr)
			.replace('{row}', String(row))
			.replace('{col}', String(col));
		return `/frames/grid/${filename}`;
	}

	private async loadInBatches(
		coords: Array<[number, number]>,
		batchSize: number
	): Promise<void> {
		if (!this.manifest) return;
		const pattern = this.manifest.frame;
		for (let i = 0; i < coords.length; i += batchSize) {
			const slice = coords.slice(i, i + batchSize);
			await Promise.all(
				slice.map(async ([r, c]) => {
					if (this.grid[r]?.[c]) return;
					const bmp = await this.decodeFrame(this.formatFrameUrl(pattern, r, c), 'low');
					if (bmp && this.grid[r]) {
						this.grid[r][c] = bmp;
					}
				})
			);
			this.notify();
			await new Promise<void>((resolve) => this.scheduleIdle(resolve));
		}
	}

	/**
	 * Fase 1: carrega /frames/grid/poster.webp (priority: 'high') + manifest.json para proteger o LCP.
	 * Fase 2: pré-carrega a grade em duas ondas ('low'): linha central primeiro, depois o restante.
	 */
	public init(): Promise<GridManifest | null> {
		if (this.initPromise) return this.initPromise;

		this.initPromise = (async () => {
			const [posterFrame, manifestData] = await Promise.all([
				this.decodeFrame(POSTER_URL, 'high'),
				fetch(MANIFEST_URL, { priority: 'high' })
					.then((r) => (r.ok ? (r.json() as Promise<GridManifest>) : null))
					.catch(() => null),
			]);

			if (posterFrame) {
				this.poster = posterFrame;
			}

			if (manifestData) {
				this.manifest = manifestData;
				this.grid = Array.from({ length: manifestData.rows }, () =>
					new Array<DuckFrame | null>(manifestData.cols).fill(null)
				);
				// Coloca poster na célula central provisoriamente até o frame exato chegar
				const centerR = Math.floor(manifestData.rows / 2);
				const centerC = Math.floor(manifestData.cols / 2);
				if (posterFrame) {
					this.grid[centerR][centerC] = posterFrame;
				}
				this.notify();
				this.startTwoWavePreload(manifestData);
			} else {
				this.notify();
			}

			return this.manifest;
		})();

		return this.initPromise;
	}

	private startTwoWavePreload(m: GridManifest): void {
		if (this.preloadStarted) return;
		this.preloadStarted = true;

		const centerRow = Math.floor(m.rows / 2);
		const centerCol = Math.floor(m.cols / 2);
		const minCol = m.mirrored ? m.startCol : 0;

		const wave1: Array<[number, number]> = [];
		const wave2: Array<[number, number]> = [];

		// Onda 1: linha central (do centro para fora)
		for (let c = minCol; c < m.cols; c++) {
			wave1.push([centerRow, c]);
		}
		wave1.sort((a, b) => Math.abs(a[1] - centerCol) - Math.abs(b[1] - centerCol));

		// Onda 2: linhas restantes (das mais próximas da linha central para as bordas)
		for (let r = 0; r < m.rows; r++) {
			if (r === centerRow) continue;
			for (let c = minCol; c < m.cols; c++) {
				wave2.push([r, c]);
			}
		}
		wave2.sort((a, b) => {
			const dr = Math.abs(a[0] - centerRow) - Math.abs(b[0] - centerRow);
			if (dr !== 0) return dr;
			return Math.abs(a[1] - centerCol) - Math.abs(b[1] - centerCol);
		});

		this.scheduleIdle(async () => {
			await this.loadInBatches(wave1, 6);
			await this.loadInBatches(wave2, 8);
		});
	}

	public getManifest(): GridManifest | null {
		return this.manifest;
	}

	public getPoster(): DuckFrame | null {
		return this.poster;
	}

	/**
	 * Retorna o frame inteiro da matriz 2D (sem cross-fade).
	 * Se manifest.mirrored === true e col < startCol, busca srcCol = (cols - 1) - col e marca mirrored: true.
	 */
	public getGridFrame(
		row: number,
		col: number
	): { frame: DuckFrame | null; mirrored: boolean; row: number; col: number } {
		const m = this.manifest;
		if (!m) {
			return { frame: this.poster, mirrored: false, row: 0, col: 0 };
		}

		const clampedRow = Math.max(0, Math.min(m.rows - 1, Math.round(row)));
		const clampedCol = Math.max(0, Math.min(m.cols - 1, Math.round(col)));

		let srcCol = clampedCol;
		let mirrored = false;
		if (m.mirrored && clampedCol < m.startCol) {
			srcCol = m.cols - 1 - clampedCol;
			mirrored = true;
		}

		const exact = this.grid[clampedRow]?.[srcCol];
		if (exact) {
			return { frame: exact, mirrored, row: clampedRow, col: clampedCol };
		}

		// Fallback para célula carregada mais próxima enquanto as ondas terminam
		let bestFrame: DuckFrame | null = this.poster;
		let bestDist = Infinity;
		const minCol = m.mirrored ? m.startCol : 0;
		for (let r = 0; r < m.rows; r++) {
			for (let c = minCol; c < m.cols; c++) {
				const candidate = this.grid[r]?.[c];
				if (!candidate) continue;
				const dist = Math.abs(r - clampedRow) * 2 + Math.abs(c - srcCol);
				if (dist < bestDist) {
					bestDist = dist;
					bestFrame = candidate;
				}
			}
		}

		return { frame: bestFrame, mirrored, row: clampedRow, col: clampedCol };
	}
}

export const duckFramesStore = new DuckFramesStore();
