const { app, BrowserWindow, Menu, dialog, ipcMain, powerSaveBlocker, protocol, screen, session, systemPreferences, clipboard } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Readable } = require('node:stream')
const { Media, SUB_FILES, AUDIO_FILES } = require('./media')

const mac = process.platform === 'darwin'
const media = new Media(app.isPackaged ? path.join(process.resourcesPath, mac ? 'mac' : 'windows') : path.join(__dirname, '..', 'vendor', mac ? 'mac' : 'windows'))
const VIDEO = ['mkv', 'mp4', 'm4v', 'mov', 'avi', 'webm', 'wmv', 'flv', 'ts', 'm2ts', 'mpg', 'mpeg', 'ogv']
let window

// One copy at a time: opening the app again brings its window forward.
if (!app.requestSingleInstanceLock()) app.exit()
app.on('second-instance', () => { if (window?.isMinimized()) window.restore(); window?.focus() })

// The window asks for the open movie through this private address; nothing outside the app can reach it.
protocol.registerSchemesAsPrivileged([{ scheme: 'movie', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }])
async function serve (request) {
  const url = new URL(request.url)
  const headers = { 'access-control-allow-origin': '*' }
  const number = name => Number(url.searchParams.get(name)) || 0
  try {
    if (!media.movie) throw new Error('No movie is open')
    if (url.pathname === '/subtitles') return new Response(await media.subtitles(number('track')), { headers })
    if (url.pathname !== '/stream') return new Response('', { status: 404, headers })
    const proc = media.stream({ start: number('start'), audio: number('audio'), delay: number('delay'), encode: number('encode') === 1 })
    request.signal.addEventListener('abort', () => proc.kill('SIGKILL'))
    return new Response(Readable.toWeb(proc.stdout), { headers })
  } catch (error) {
    return new Response(error.message, { status: 500, headers })
  }
}

async function choose (title, name, extensions) {
  const result = await dialog.showOpenDialog(window, { title, properties: ['openFile'], filters: [{ name, extensions }, { name: 'All files', extensions: ['*'] }] })
  return result.canceled ? null : result.filePaths[0]
}
ipcMain.handle('open', (_, file) => media.open(file))
ipcMain.handle('choose', async () => {
  const file = await choose('Open your copy of the movie', 'Video', VIDEO)
  return file && media.open(file)
})
ipcMain.handle('choose-subtitles', async () => {
  const file = media.movie && await choose('Open a subtitle file', 'Subtitles', SUB_FILES.map(e => e.slice(1)))
  return file ? media.addSubtitles(file) : null
})
ipcMain.handle('choose-audio', async () => {
  const file = media.movie && await choose('Open an audio file for this movie', 'Audio', AUDIO_FILES.map(e => e.slice(1)))
  return file ? media.addAudio(file) : null
})
ipcMain.handle('close-movie', () => media.close())
ipcMain.handle('copy', (_, text) => clipboard.writeText(String(text)))
ipcMain.on('full-screen', (_, on) => window.setFullScreen(on ?? !window.isFullScreen()))
ipcMain.on('window-buttons', (_, on) => { if (mac) window.setWindowButtonVisibility(Boolean(on) || window.isFullScreen()) })
ipcMain.handle('allow', async (_, kind) => mac ? systemPreferences.askForMediaAccess(kind) : true)
// Optional: relay.json in the app's data folder, a list like
// [{"urls": "turn:relay.example.com:3478", "username": "…", "credential": "…"}]
ipcMain.handle('relays', () => {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'relay.json'), 'utf8'))
    return Array.isArray(list) ? list : []
  } catch { return [] }
})
ipcMain.handle('about', () => ({
  app: app.getVersion(), system: `${process.platform} ${process.getSystemVersion()} ${process.arch}`,
  cpu: os.cpus()[0]?.model
}))

// The window opens where it was last time, unless that screen is gone.
const placeFile = () => path.join(app.getPath('userData'), 'window.json')
function lastPlace () {
  try {
    const { x, y, width, height } = JSON.parse(fs.readFileSync(placeFile(), 'utf8'))
    if (![x, y, width, height].every(Number.isInteger)) return {}
    const area = screen.getDisplayMatching({ x, y, width, height }).workArea
    const visible = x < area.x + area.width - 100 && x + width > area.x + 100 && y >= area.y && y < area.y + area.height - 100
    return visible ? { x, y, width, height } : {}
  } catch { return {} }
}
function savePlace () {
  try { fs.writeFileSync(placeFile(), JSON.stringify(window.getNormalBounds())) } catch {}
}

function menus () {
  const item = (label, name, accelerator) => ({ label, accelerator, click: () => window.webContents.send('menu', name) })
  return Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [item('Open Movie…', 'open', 'CmdOrCtrl+O'), item('Close Movie', 'close', 'Shift+CmdOrCtrl+W'), { type: 'separator' }, { role: mac ? 'close' : 'quit' }] },
    { role: 'editMenu' },
    { label: 'Playback', submenu: [item('Play or Pause', 'play', 'CmdOrCtrl+P'), item('Back 10 Seconds', 'back', 'CmdOrCtrl+Left'), item('Forward 10 Seconds', 'forward', 'CmdOrCtrl+Right'), { type: 'separator' }, item('Playback Settings…', 'settings', 'CmdOrCtrl+,')] },
    { label: 'Room', submenu: [item('Copy Room Code', 'code', 'Shift+CmdOrCtrl+C'), { type: 'separator' }, item('Microphone On or Off', 'mic', 'CmdOrCtrl+D'), item('Camera On or Off', 'cam', 'CmdOrCtrl+E'), { type: 'separator' }, item('Leave Room', 'leave')] },
    { label: 'View', submenu: [item('Show or Hide Controls', 'collapse', 'Shift+CmdOrCtrl+H'), item('Show or Hide Faces', 'people', 'Shift+CmdOrCtrl+F'), item('Show or Hide Chat', 'chat', 'Shift+CmdOrCtrl+M'), { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [...(mac ? [] : [{ role: 'about' }]), item('Copy Test Report', 'report', 'Shift+CmdOrCtrl+R')] }
  ])
}

app.whenReady().then(() => {
  protocol.handle('movie', serve)
  powerSaveBlocker.start('prevent-display-sleep')
  const allowed = new Set(['media', 'speaker-selection', 'fullscreen'])
  session.defaultSession.setPermissionRequestHandler((_, permission, done) => done(allowed.has(permission)))
  session.defaultSession.setPermissionCheckHandler((_, permission) => allowed.has(permission))
  app.setAboutPanelOptions({
    applicationName: 'Watch Together', applicationVersion: app.getVersion(), version: '',
    copyright: 'Open source, MIT License', credits: 'Plays movies with FFmpeg (GPL-3.0). Calls use PeerJS (MIT).'
  })
  Menu.setApplicationMenu(menus())
  window = new BrowserWindow({
    width: 1180, height: 760, ...lastPlace(), acceptFirstMouse: true, show: false, minWidth: 640, minHeight: 420, backgroundColor: '#161617', title: 'Watch Together',
    titleBarStyle: mac ? 'hiddenInset' : 'hidden', titleBarOverlay: mac ? false : { color: '#00000000', symbolColor: '#ffffff', height: 40 },
    // The room must keep running while other windows cover this one.
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.loadFile(path.join(__dirname, 'index.html'))
  window.once('ready-to-show', () => window.show())
  window.on('close', savePlace)
  window.on('closed', () => app.quit())
})
app.on('window-all-closed', () => app.quit())
app.on('will-quit', () => media.stop())
