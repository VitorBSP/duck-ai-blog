/**
 * Utilitários de mapeamento 2D contínuo (Modo A: Grade 2D Blender)
 * Substitui a antiga calibração 1D por atan2.
 */

export function clamp(val: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, val));
}

export function mapNormalizedToGrid(
	nx: number,
	ny: number,
	cols: number,
	rows: number
): { targetCol: number; targetRow: number } {
	const cx = clamp(nx, -1, 1);
	const cy = clamp(ny, -1, 1);
	const targetCol = (cx * 0.5 + 0.5) * Math.max(0, cols - 1);
	const targetRow = (cy * 0.5 + 0.5) * Math.max(0, rows - 1);
	return { targetCol, targetRow };
}

export function stepLinear(
	current: number,
	target: number,
	dtSec: number,
	speed = 11.5
): { next: number; delta: number } {
	const delta = target - current;
	const alpha = 1 - Math.exp(-speed * dtSec);
	const next = current + delta * alpha;
	return { next, delta };
}
