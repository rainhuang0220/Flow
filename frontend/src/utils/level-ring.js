// One flat arc. level 0 is an empty track; level 1 is a full ring.
// The caller already clamps RMS into 0..1. Values outside that range still cannot wrap.

export const LEVEL_RING_RADIUS = 6

export function levelRingGeometry(level, radius = LEVEL_RING_RADIUS) {
  const circumference = 2 * Math.PI * radius
  const clamped = Math.max(0, Math.min(1, finite(level) ? level : 0))
  return { clamped, circumference, dash: circumference * clamped }
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value)
}
