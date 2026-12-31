// Derived from Valen Team's Open Skydive 0.6.7 (Apache-2.0). See LICENSE and README.md.
// Heron: combine windows.mjs and privacy-windows.mjs for one foreground process only.
function foregroundApi(lib) {
  const owner = lib.func('uint32_t GetWindowThreadProcessId(uintptr_t, _Out_ uint32_t *)')
  return {
    current: lib.func('uintptr_t GetForegroundWindow()'),
    owner(hwnd) {
      const pid = [0]
      return owner(hwnd, pid) ? pid[0] : 0
    },
  }
}
function normalizeAppId(platform, raw) {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (platform === 'win32') return trimmed.replace(/\//g, '\\').toLowerCase()
  if (platform === 'darwin') return trimmed.toLowerCase()
  return trimmed.toLowerCase()
}

function basenameOfPath(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return ''
  return filePath.trim().split(/[\\/]/).pop() || ''
}

function openForeground(koffi) {
  const api = foregroundApi(koffi.load('user32.dll'))
  const kernel32 = koffi.load('kernel32.dll')
  const WIN_PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
  const openProcess = kernel32.func('void *OpenProcess(uint32_t, int, uint32_t)')
  const queryFullName = kernel32.func('int QueryFullProcessImageNameW(void *, uint32_t, void *, _Inout_ uint32_t *)')
  const closeHandle = kernel32.func('int CloseHandle(void *)')
  const pathBuf = Buffer.alloc(65536)
  const readExe = (pid) => {
    if (!Number.isInteger(pid) || pid <= 0) return ''
    let exePath = ''
    const handle = openProcess(WIN_PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
    if (handle) {
      try {
        const size = [pathBuf.length / 2]
        if (queryFullName(handle, 0, pathBuf, size) && size[0] > 0) {
          exePath = pathBuf.toString('utf16le', 0, size[0] * 2)
        }
      } finally {
        closeHandle(handle)
      }
    }
    pathBuf.fill(0)
    return exePath
  }
  return () => {
    const hwnd = api.current()
    const pid = hwnd && api.owner(hwnd)
    if (!pid || pid === process.pid) return null
    const app = basenameOfPath(normalizeAppId('win32', readExe(pid)))
    if (!app || api.current() !== hwnd || api.owner(hwnd) !== pid) return null
    return { hwnd, pid, app }
  }
}

module.exports = { openForeground, basenameOfPath, normalizeAppId };
