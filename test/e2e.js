// Two or three complete copies of the app on this computer, in a real room over the internet, with
// fake cameras and microphones. Run: MOVIE=/path/to/video node test/e2e.js [relay] [path to app]
const { spawn } = require('node:child_process')
const { setTimeout: sleep } = require('node:timers/promises')
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path')
const relay = process.argv.includes('relay')
const defaultApp = require.main === module ? process.argv.slice(2).find(a => a !== 'relay') : undefined

const base = relay ? 9430 : 9330
let fails = 0
const apps = []
const check = (name, ok, info = '') => { if (!ok) fails++; console.log(ok ? 'PASS' : 'FAIL', name, info) }

class App {
  static async start (name, i, appPath = defaultApp) {
    const a = new App(); apps.push(a); a.errors = []; a.name = name
    a.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-e2e-'))
    const port = base + i
    if (process.env.RELAY_JSON) fs.writeFileSync(path.join(a.dir, 'relay.json'), process.env.RELAY_JSON)
    a.proc = spawn(appPath || require('electron'), [...(appPath ? [] : [path.join(__dirname, '..')]), `--remote-debugging-port=${port}`, `--user-data-dir=${a.dir}`, '--use-fake-device-for-media-stream', '--mute-audio'], { stdio: ['ignore', 'ignore', 'pipe'] })
    a.proc.stderr.on('data', d => { if (/Uncaught|TypeError|ReferenceError/.test(d)) a.errors.push(String(d)) })
    let page
    for (let n = 0; n < 100 && !page; n++) { await sleep(150); page = await fetch(`http://127.0.0.1:${port}/json`).then(r => r.json()).then(l => l.find(t => t.type === 'page' && t.url.startsWith('file:'))).catch(() => null) }
    a.ws = new WebSocket(page.webSocketDebuggerUrl); a.n = 0; a.wait = new Map()
    a.ws.onmessage = e => {
      const m = JSON.parse(e.data)
      if (m.id) { a.wait.get(m.id)?.(m.result); a.wait.delete(m.id) } else if (m.method === 'Runtime.exceptionThrown') a.errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text)
    }
    await new Promise(resolve => { a.ws.onopen = resolve })
    await a.cdp('Runtime.enable')
    await a.until(`document.readyState === 'complete' && typeof enter === 'function'`)
    await a.js(`$('name').value = ${JSON.stringify(name)}`)
    if (relay) await a.js(`{ const P = RTCPeerConnection; window.RTCPeerConnection = class extends P { constructor (c) { super({ ...c, iceTransportPolicy: 'relay' }) } } }`)
    return a
  }

  cdp (method, params = {}) { return new Promise(resolve => { const id = ++this.n; this.wait.set(id, resolve); this.ws.send(JSON.stringify({ id, method, params })) }) }
  async js (expression) {
    const r = await this.cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
    if (r.exceptionDetails) throw new Error(this.name + ': ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text))
    return r.result.value
  }

  async until (expression, seconds = 20) { for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(200)) if (await this.js(expression)) return true; return false }
  async drop (file) {               // a real file dropped on the window
    await this.js(`{ const i = document.createElement('input'); i.type = 'file'; i.id = 'test-file'; i.hidden = true; document.body.append(i) }`)
    const { root } = await this.cdp('DOM.getDocument'); const { nodeId } = await this.cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '#test-file' })
    await this.cdp('DOM.setFileInputFiles', { nodeId, files: [file] })
    await this.js(`{ const t = new DataTransfer(), i = $('test-file'); t.items.add(i.files[0]); dispatchEvent(new DragEvent('drop', { dataTransfer: t, cancelable: true })); i.remove() }`)
  }

  state () { return this.js(`({ pos: film.video.currentTime, at: Date.now() / 1000, paused: film.video.paused })`) }     // what is really on screen
  async shot (file) { fs.writeFileSync(file, Buffer.from((await this.cdp('Page.captureScreenshot')).data, 'base64')) }
  async stop () { this.ws?.close(); this.proc.kill(); await sleep(800); if (this.proc.exitCode === null) this.proc.kill('SIGKILL'); fs.rmSync(this.dir, { recursive: true, force: true }) }
}
const gap = async (...apps) => { const s = await Promise.all(apps.map(a => a.state())); const p = s.map(x => x.pos - (x.paused ? 0 : x.at - s[0].at)); return { gap: +(Math.max(...p) - Math.min(...p)).toFixed(2), pos: +p[0].toFixed(1), paused: s.map(x => x.paused) } }

async function main () {
  const shots = process.env.SHOTS
  try {
    const [ann, bob] = await Promise.all(['Ann', 'Bob'].map((n, i) => App.start(n, i)))
    if (shots) await ann.shot(shots + '/lobby.png')
    await bob.js(`$('code').value = 'acid-acre-acts'; $('join').click()`)
    check('wrong code explained', await bob.until(`$('lobby-error').textContent.startsWith('No room')`))
    await ann.js(`$('create').click()`)
    check('room created', await ann.until(`room?.entered`))
    await bob.js(`$('code').value = ${JSON.stringify(await ann.js('room.code'))}.toUpperCase().replaceAll('-', ' '); $('join').click()`)
    check('friend joined with the code', await bob.until(`room?.entered`))
    const live = `[...room.people.values()].some(p => /connected, (direct|relayed)/.test(p.stats) && p.meter)`
    check('call connected both ways', await ann.until(live) && await bob.until(live), await ann.js(`$('link').textContent`))
    if (relay) check('call and data went through the relay', await ann.js(`[...room.people.values()][0].route === 'relayed'`))
    const heard = `[...room.people.values()][0].tile.classList.contains('speaking')`
    check('microphones heard both ways', await ann.until(heard, 8) && await bob.until(heard, 8))
    const plays = `(() => { const { sound } = [...room.people.values()][0]; return !sound.paused && !sound.muted && sound.volume === 1 && sound.currentTime > 1 })()`
    check('voices play before any camera is on', await ann.until(plays, 8) && await bob.until(plays, 8))
    await bob.js(`$('mic-btn').click()`); await sleep(1200)
    check('mute is silent and shown', await ann.js(`{ const p = [...room.people.values()][0]; p.meter() < 0.001 && p.who.textContent.includes('muted') }`))
    await bob.js(`$('mic-btn').click()`)
    await ann.js(`$('cam-btn').click()`); await bob.js(`$('cam-btn').click()`)
    const sees = `(() => { const p = [...room.people.values()][0]; if (!p.cam || p.video.videoWidth < 320) return false; const c = Object.assign(document.createElement('canvas'), { width: 32, height: 18 }).getContext('2d'); c.drawImage(p.video, 0, 0, 32, 18); return c.getImageData(0, 0, 32, 18).data.some((v, i) => i % 4 < 3 && v > 60) })()`
    check('cameras seen both ways', await ann.until(sees, 15) && await bob.until(sees, 15))
    await bob.js(`$('chat-input').value = 'hi <b>there</b>'; $('chat-form').requestSubmit()`)
    check('chat arrives as plain text', await ann.until(`$('messages').textContent.includes('hi <b>there</b>') && !$('messages').querySelector('div b b')`, 5))

    await Promise.all([ann, bob].map(a => a.drop(process.env.MOVIE)))
    check('movie opens in both players', await ann.until('film.loaded') && await bob.until('film.loaded'), await ann.js(`film.info.video.codec + (film.encode ? ' converted' : ' original')`))
    await sleep(1500); check('opens paused', (await gap(ann, bob)).paused.every(Boolean))
    await bob.js(`$('play-btn').click()`); await sleep(5000)
    let g = await gap(ann, bob); check('friend presses play', !g.paused[0] && !g.paused[1] && g.gap < 0.6 && g.pos > 2, JSON.stringify(g))
    await ann.js(`$('seek').value = 3600; $('seek').dispatchEvent(new Event('input')); $('seek').dispatchEvent(new Event('change'))`); await sleep(5000)
    g = await gap(ann, bob); check('jump to 1:00:00', g.gap < 0.6 && g.pos > 3600 && g.pos < 3608, JSON.stringify(g))
    let worst = 0; for (let i = 0; i < 12; i++) { await sleep(1000); worst = Math.max(worst, (await gap(ann, bob)).gap) }
    check('12 s of playing together', worst < 0.6, 'largest gap ' + worst)
    if (shots) { await ann.shot(shots + '/room.png') }
    await ann.js(`$('play-btn').click()`); await sleep(1500)
    g = await gap(ann, bob); check('pause', g.paused.every(Boolean) && g.gap < 0.15, JSON.stringify(g))
    if (!relay) {
      const cat = await App.start('Cat', 2)
      await cat.js(`$('code').value = ${JSON.stringify(await ann.js('room.code'))}; $('join').click()`)
      const two = `room?.people.size === 2 && [...room.people.values()].every(p => /connected, (direct|relayed)/.test(p.stats))`
      check('third person: everyone connected to everyone', await cat.until(two) && await ann.until(two) && await bob.until(two))
      await bob.js(`$('play-btn').click()`); await sleep(2000); await cat.drop(process.env.MOVIE); await cat.until('film.loaded'); await sleep(4000)
      g = await gap(ann, bob, cat); check('third person lands mid-movie in sync', g.gap < 0.6 && g.pos > 3600 && !g.paused.includes(true), JSON.stringify(g))
      if (shots) { await cat.js(`$('cam-btn').click()`); await sleep(2500); await ann.shot(shots + '/three.png') }
      await cat.js(`$('leave-btn').click()`)
      check('leaving is noticed', await ann.until(`room.people.size === 1 && $('messages').textContent.includes('Cat left')`, 8))
      await cat.js(`$('join').click()`); check('and can rejoin with the movie still open', await cat.until(`room?.entered`) && (await sleep(5000), g = await gap(ann, bob, cat), g.gap < 0.6 && !g.paused.includes(true)), JSON.stringify(g))
    }
    await ann.js(`report()`); await sleep(300)
    if (!relay && process.env.REPORT) console.log('--- report\n' + require('node:child_process').execSync('pbpaste') + '\n---')
    await ann.js(`$('leave-btn').click()`)
    check('host leaving is explained', await bob.until(`!room && $('lobby-error').textContent.includes('hosts this room')`, 8))
    check('no script errors', apps.every(a => !a.errors.length), apps.flatMap(a => a.errors).join('\n'))
  } catch (e) { fails++; console.log(e) }
  await Promise.all(apps.map(a => a.stop()))
  console.log('RESULT', relay ? 'relay' : 'direct', 'fails', fails); process.exit(fails ? 1 : 0)
}
module.exports = { App }
if (require.main === module) main()
