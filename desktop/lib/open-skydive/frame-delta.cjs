// Derived from Valen Team's Open Skydive 0.6.7 (Apache-2.0). See LICENSE and README.md.
// Heron: keep the stateless comparison only, export for CommonJS.
// Exact comparison deliberately favors a larger payload over overlooking
// changed text or controls. Comparison is not evidence for approving actions.
const MAX_PIXELS = 16 * 1024 * 1024
function validate(frame) {
  const { width, height, pixels } = frame ?? {}
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width * height > MAX_PIXELS || !Buffer.isBuffer(pixels) || pixels.length !== width * height * 4) {
    throw Error('Invalid RGBA frame')
  }
}
const full = (reason) => ({ kind: 'full', reason, rects: [] })

function diffFrame(previous, frame, { tileSize = 64, maxAreaRatio = 0.4, maxRects = 24 } = {}) {
  validate(frame)
  if (!Number.isInteger(tileSize) || tileSize < 1 || !Number.isFinite(maxAreaRatio) ||
      maxAreaRatio <= 0 || maxAreaRatio > 1 || !Number.isInteger(maxRects) || maxRects < 1) {
    throw Error('Invalid delta limits')
  }
  if (!previous) return full('no-base')
  validate(previous)
  const { width, height, pixels } = frame
  if (width !== previous.width || height !== previous.height) return full('geometry-changed')
  if (pixels.equals(previous.pixels)) return { kind: 'unchanged', rects: [] }
  const rects = []
  let area = 0
  let active = new Map()
  for (let y = 0; y < height; y += tileSize) {
    const h = Math.min(tileSize, height - y)
    const next = new Map()
    let start = -1
    const flush = (end) => {
      if (start < 0) return
      const w = end - start
      const key = start + ':' + w
      const old = active.get(key)
      if (old) {
        old.height += h
        next.set(key, old)
      } else {
        const rect = { x: start, y, width: w, height: h }
        rects.push(rect)
        next.set(key, rect)
      }
      area += w * h
      start = -1
    }
    for (let x = 0; x < width; x += tileSize) {
      const w = Math.min(tileSize, width - x)
      let changed = false
      for (let dy = 0; dy < h; dy++) {
        const offset = ((y + dy) * width + x) * 4
        if (!pixels.subarray(offset, offset + w * 4).equals(previous.pixels.subarray(offset, offset + w * 4))) {
          changed = true
          break
        }
      }
      if (changed && start < 0) start = x
      if (!changed) flush(x)
    }
    flush(width)
    if (area > width * height * maxAreaRatio || rects.length > maxRects) return full('large-change')
    active = next
  }
  return { kind: 'delta', rects }
}

module.exports = { diffFrame };
