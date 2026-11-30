import { LOOK_AROUND_COUNT } from './duckFramesStore';

/**
 * CALIBRAÇÃO RÁPIDA (estilo Pouterby)
 * Mapeia ângulos (0° = direita, 90° = baixo, 180° = esquerda, 270° = cima)
 * para os índices 0-based do array `look-around` (frame_0001.webp = índice 0).
 */
export const ANGLE_MAP = {
	center: 0,
	0: 24,
	45: 152,
	90: 145,
	135: 136,
	180: 124,
	225: 89,
	270: 74,
	315: 54,
} as const;

export const CALIBRATED_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315] as const;

export function normalizeDeg(deg: number): number {
	return ((deg % 360) + 360) % 360;
}

export function shortestCircularDelta(from: number, to: number, total: number): number {
	let diff = (to - from) % total;
	if (diff > total / 2) diff -= total;
	if (diff < -total / 2) diff += total;
	return diff;
}

export function angleDegToFrameIndex(deg: number): number {
	const a = normalizeDeg(deg);
	const sector = Math.floor(a / 45) % 8;
	const nextSector = (sector + 1) % 8;
	const a0 = CALIBRATED_ANGLES[sector];
	const a1 = CALIBRATED_ANGLES[nextSector];
	const t = (a - a0) / 45;
	const f0 = ANGLE_MAP[a0];
	const f1 = ANGLE_MAP[a1];
	const delta = shortestCircularDelta(f0, f1, LOOK_AROUND_COUNT);
	return ((f0 + delta * t) % LOOK_AROUND_COUNT + LOOK_AROUND_COUNT) % LOOK_AROUND_COUNT;
}
