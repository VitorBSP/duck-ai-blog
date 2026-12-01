/**
 * CALIBRAÇÃO RÁPIDA (estilo Pouterby)
 * O frame 0 (`center`) é a pose frontal neutra.
 * O loop 360° contínuo varre apenas a faixa [LOOP_START, LOOP_END] (frames 34..150),
 * evitando atravessar os frames 0..33 durante o giro entre 0° e 45°.
 */
export const LOOP_START = 34;
export const LOOP_END = 150;
export const LOOP_LEN = LOOP_END - LOOP_START + 1; // 117 frames

export const ANGLE_MAP = {
	center: 0,
	0: 34,
	45: 147,
	90: 141,
	135: 134,
	180: 114,
	225: 74,
	270: 64,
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

/**
 * Converte ângulo (em graus) para posição contínua dentro do loop [0, LOOP_LEN).
 */
export function angleDegToLoopPos(deg: number): number {
	const a = normalizeDeg(deg);
	const sector = Math.floor(a / 45) % 8;
	const nextSector = (sector + 1) % 8;
	const a0 = CALIBRATED_ANGLES[sector];
	const a1 = CALIBRATED_ANGLES[nextSector];
	const t = (a - a0) / 45;
	const p0 = ANGLE_MAP[a0] - LOOP_START;
	const p1 = ANGLE_MAP[a1] - LOOP_START;
	const delta = shortestCircularDelta(p0, p1, LOOP_LEN);
	return ((p0 + delta * t) % LOOP_LEN + LOOP_LEN) % LOOP_LEN;
}

export function loopPosToFrameIndex(loopPos: number): number {
	const norm = ((loopPos % LOOP_LEN) + LOOP_LEN) % LOOP_LEN;
	return LOOP_START + norm;
}

/**
 * Interpola na faixa do loop 360° normalizada por dtSec (independente de 60/120/144Hz).
 */
export function stepTowardLoop(
	currentPos: number,
	targetPos: number,
	dtSec: number
): { nextPos: number; delta: number } {
	const delta = shortestCircularDelta(currentPos, targetPos, LOOP_LEN);
	const alpha = 1 - Math.exp(-8.8 * dtSec);
	const maxStep = 270 * dtSec; // ~4.5 frames/tick @ 60fps
	const step = Math.max(-maxStep, Math.min(maxStep, delta * alpha));
	const nextPos = ((currentPos + step) % LOOP_LEN + LOOP_LEN) % LOOP_LEN;
	return { nextPos, delta };
}
