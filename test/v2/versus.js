// Version 1 and version 2 in one room with the same movie: do they work together, and what does each cost to run?
// Run with version 1's own Node:  ELECTRON_RUN_AS_NODE=1 <version 1 program> test/v2/versus.js <movie> <folder>
const { spawn, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const [movie, out] = process.argv.slice(2)
const one = process.execPath; const two = 'dist/WT2 Test.app/Contents/MacOS/Watch Together 2'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
fs.mkdirSync(out, { recursive: true })
const webkit = () => execFileSync('ps', ['-axo', 'pid=,comm=']).toString().split('\n').filter(l => /com\.apple\.WebKit\./.test(l)).map(l => Number(l.trim().split(/\s+/)[0]))
const tree = root => { const all = execFileSync('ps', ['-axo', 'pid=,ppid=']).toString().trim().split('\n').map(l => l.trim().split(/\s+/).map(Number)); const set = new Set([root]); for (let n = 0; n !== set.size;) { n = set.size; for (const [p, q] of all) if (set.has(q)) set.add(p) } return [...set] }
const cpu = pids => execFileSync('ps', ['-o', 'time=', '-p', pids.join()]).toString().trim().split('\n').reduce((s, t) => s + t.trim().split(':').reduce((a, b) => a * 60 + Number(b), 0), 0)
const memory = pids => pids.reduce((s, p) => { try { const m = /Footprint: ([\d.]+) (KB|MB|GB)/.exec(execFileSync('footprint', ['-p', String(p)], { stdio: ['ignore', 'pipe', 'ignore'] }).toString()); return s + m[1] * { KB: 1 / 1024, MB: 1, GB: 1024 }[m[2]] } catch { return s } }, 0)
;(async () => {
  const a = spawn(one, [`--user-data-dir=${out}/v1`, '--remote-debugging-port=9351', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'], { env, stdio: 'ignore' })
  let page; for (let i = 0; i < 50 && !page; i++) { await sleep(200); page = await fetch('http://127.0.0.1:9351/json').then(r => r.json()).then(l => l.find(t => t.type === 'page')).catch(() => null) }
  const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r })
  let id = 0; const waiting = new Map(); ws.onmessage = e => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m.result) }
  const call = (method, params = {}) => new Promise(r => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
  const js = async expression => { const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value }
  const until = async (e, s = 20) => { for (let i = 0; i < s * 5; i++) { if (await js(e).catch(() => false)) return true; await sleep(200) } throw new Error('version 1 waited too long for ' + e) }
  let b
  try {
    await until('typeof commands === "object"')
    await js(`$('name').value = 'One'; $('create').click()`); await until('room?.entered')
    await js(`setVolume(0); globalThis.pick = Object.assign(document.createElement('input'), { type: 'file' }); 0`)
    const object = (await call('Runtime.evaluate', { expression: 'pick' })).result.objectId
    await call('DOM.setFileInputFiles', { files: [movie], objectId: object })
    await js('openMovie(native.openDropped(pick.files[0]))'); await js(`setMedia('cam', true)`)
    const before = new Set(webkit())
    const code = await js('room.code')
    const script = [fs.readFileSync('test/v2/kit.js', 'utf8'), `const MOVIE = ${JSON.stringify(movie)}, CODE = '${code}'`, fs.readFileSync('test/v2/pair.js', 'utf8'), fs.readFileSync('test/v2/versus-two.js', 'utf8')].join('\n')
    fs.writeFileSync(out + '/two.js', script)
    b = spawn(two, [], { env: { ...env, WT_PRETEND: '1', WT_TEST: out + '/two.js' }, stdio: ['ignore', 'pipe', 'ignore'] })
    let log = ''; b.stdout.on('data', d => { log += d })
    await until('[...room.people.values()][0]?.duration > 0', 30)
    await js(`for (const p of room.people.values()) p.sound.volume = 0`)
    await js('room.member.act({ paused: false, pos: 1500 })'); await sleep(5000)
    const ones = tree(a.pid); const twos = [b.pid, ...webkit().filter(p => !before.has(p))]
    const gaps = []; const c1 = cpu(ones); const c2 = cpu(twos); const t = Date.now()
    for (let i = 0; i < 20; i++) { await sleep(600); gaps.push(await js('[Date.now(), film.video.currentTime]')) }
    const seconds = (Date.now() - t) / 1000
    console.log(`1.0.0: processor ${((cpu(ones) - c1) / seconds * 100).toFixed(0)}% of one core, memory ${memory(ones).toFixed(0)} MB, ${ones.length} processes`)
    console.log(`2.0:   processor ${((cpu(twos) - c2) / seconds * 100).toFixed(0)}% of one core, memory ${memory(twos).toFixed(0)} MB, ${twos.length} processes`)
    console.log('1.0.0 sees 2.0:', await js(`measure().then(() => { const p = [...room.people.values()][0]; return p.stats + ', voice level ' + p.meter().toFixed(3) })`), '| dropped', await js('film.video.getVideoPlaybackQuality().droppedVideoFrames'))
    await js('room.member.act({ paused: true })'); await sleep(1500)
    const stopped = await js('film.video.currentTime')
    for (let i = 0; i < 40 && !/DONE/.test(log); i++) await sleep(250)
    console.log(log.split('\n').filter(l => l && !l.startsWith('S ')).join('\n'))
    const s = log.split('\n').filter(l => l.startsWith('S ')).map(l => l.split(' ').slice(1).map(Number))
    const d = gaps.map(([t, p]) => { const n = s.reduce((m, x) => Math.abs(x[0] - t) < Math.abs(m[0] - t) ? x : m); return Math.abs(n[0] - t) < 400 ? (n[1] + (t - n[0]) / 1000 - p) * 1000 : null }).filter(x => x !== null).sort((x, y) => Math.abs(x) - Math.abs(y))
    console.log(`sync between versions: typical ${Math.abs(d[d.length >> 1]).toFixed(0)} ms, worst ${Math.abs(d.at(-1)).toFixed(0)} ms (${d.length} samples); version 1 stopped at ${stopped.toFixed(2)}`)
  } catch (e) { console.log('FAIL', e.message) } finally { a.kill(); b?.kill(); process.exit(0) }
})()
