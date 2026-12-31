// Derived from Valen Team's Open Skydive 0.6.7 (Apache-2.0). See LICENSE and README.md.
// Heron: only retain recognition. Use a fixed local executable, no actions or cache.
const { execFile } = require('node:child_process')
// Tesseract reports pieces of a Chinese or Japanese run as separate words.
// Korean is left out because its spaces are part of the text.
const CJK = '[\\p{scx=Han}\\p{scx=Hira}\\p{scx=Kana}，：；！？（）]'
const spaceBetweenCjk = new RegExp(`(?<=${CJK})\\s+(?=${CJK})`, 'gu')


// Local OCR reduces a frame to labeled boxes. Nothing from the child process
// is persisted, and the model cannot supply a command or a file path.
function readBoxes(tsv) {
  let width = 0,
    height = 0
  const groups = new Map()
  for (const row of tsv.split(/\r?\n/)) {
    const fields = row.split('\t')
    const [level, , block, para, line, , x, y, w, h, confidence] = fields.slice(0, 11).map(Number)
    if (level === 1) {
      width = w
      height = h
    }
    if (
      level !== 5 ||
      confidence < 45 ||
      !fields[11]?.trim() ||
      ![x, y, w, h, confidence].every(Number.isFinite) ||
      x < 0 ||
      y < 0 ||
      w <= 0 ||
      h <= 0
    )
      continue
    const id = [block, para, line].join('/')
    const words = groups.get(id) ?? []
    words.push({ text: fields[11].trim(), x, y, w, h })
    groups.set(id, words)
  }
  if (![width, height].every((n) => Number.isFinite(n) && n > 0))
    throw Error('OCR did not return image dimensions')
  function box(words) {
    const left = Math.min(...words.map((o) => o.x)),
      top = Math.min(...words.map((o) => o.y))
    const right = Math.max(...words.map((o) => o.x + o.w)),
      bottom = Math.max(...words.map((o) => o.y + o.h))
    return {
      text: words
        .map((o) => o.text)
        .join(' ')
        .replace(spaceBetweenCjk, '')
        .slice(0, 128),
      x: Math.round(((left + right) * 500) / width),
      y: Math.round(((top + bottom) * 500) / height),
      width: Math.round(((right - left) * 1000) / width),
      height: Math.round(((bottom - top) * 1000) / height),
    }
  }
  const boxes = []
  for (const words of groups.values()) {
    let run = []
    for (const word of words) {
      const prev = run.at(-1)
      if (prev && word.x - prev.x - prev.w > Math.max(18, prev.h * 1.8)) {
        boxes.push(box(run))
        run = []
      }
      run.push(word)
    }
    if (run.length) boxes.push(box(run))
  }
  return boxes.slice(0, 160)
}

// Sparse text finds table cells and placeholders. Automatic page layout
// recovers labels that the sparse pass misses on solid-colour buttons.
// Both passes read the very same cropped frame. Never mix observations.
function mergeBoxes(sparse, page) {
  const overlaps = (a, b) =>
    Math.abs(a.x - b.x) * 2 < a.width + b.width && Math.abs(a.y - b.y) * 2 < a.height + b.height
  return [...sparse, ...page.filter((b) => !sparse.some((a) => overlaps(a, b)))].slice(0, 160)
}

const WINDOWS_ENV_KEYS = ['SystemRoot', 'WINDIR', 'PATHEXT', 'TEMP', 'TMP']

function readEnv(env, name, platform = process.platform) {
  if (!env || typeof env !== 'object') return undefined
  if (env[name] !== undefined) return env[name]
  if (platform !== 'win32') return undefined
  const lower = name.toLowerCase()
  const key = Object.keys(env).find((k) => k.toLowerCase() === lower && env[k] !== undefined)
  return key === undefined ? undefined : env[key]
}

function tesseractEnv(env = process.env, platform = process.platform, extra = {}) {
  const out = { ...extra }
  const keys =
    platform === 'win32'
      ? ['PATH', 'LD_LIBRARY_PATH', 'TESSDATA_PREFIX', ...WINDOWS_ENV_KEYS]
      : ['PATH', 'LD_LIBRARY_PATH', 'TESSDATA_PREFIX']
  for (const key of keys) {
    const value = readEnv(env, key, platform)
    if (value !== undefined) out[key] = value
  }
  return out
}

function decodeImage(image) {
  if (Buffer.isBuffer(image)) return image
  if (image instanceof Uint8Array) return Buffer.from(image.buffer, image.byteOffset, image.byteLength)
  return Buffer.from(image.slice(image.indexOf(',') + 1), 'base64')
}

function isOcrLanguage(language) {
  return typeof language === 'string' && /^[a-zA-Z0-9_+]{2,60}$/.test(language)
}

async function recognize(image, signal, language = 'eng', options = {}) {
  signal.throwIfAborted()
  if (!isOcrLanguage(language)) throw Error('Invalid OCR language')
  const payload = decodeImage(image)
  const [sparse, page] = await Promise.all(['11', '3'].map((mode) => scan(payload, signal, language, mode, options)))
  return mergeBoxes(sparse, page)
}
function scan(payload, signal, language, mode, { exec = execFile, env = process.env, platform = process.platform } = {}) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = exec(
      require('node:path').join(process.env.ProgramFiles, 'Tesseract-OCR', 'tesseract.exe'),
      ['stdin', 'stdout', '-l', language, '--psm', mode, 'tsv'],
      {
        signal,
        timeout: 6500,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        env: tesseractEnv(env, platform, { LANG: 'C.UTF-8', OMP_THREAD_LIMIT: '1' }),
      },
      (err, out) => {
        try {
          signal.throwIfAborted()
          if (err) throw Error('Local OCR unavailable. Install Tesseract and the configured language pack.')
          resolve(readBoxes(out))
        } catch (e) {
          reject(e)
        }
      },
    )
    child.stdin.on('error', () => {})
    child.stdin.end(payload)
  })
}

module.exports = { recognize, readBoxes };
