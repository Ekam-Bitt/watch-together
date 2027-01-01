// The whole page, several people at a time, over a simulated network that can be cut and repaired.
const test = require('node:test')
const assert = require('node:assert')
const { World, page } = require('./world')

const room = async (names, { opts = {}, movie = 7200 } = {}) => {
  const w = World.current = new World()
  const people = names.map(n => page(w, n, opts[n]))
  await w.run(300); people[0].create(); await w.run(1500)
  for (const p of people.slice(1)) { p.join(); await w.run(3000) }
  for (const p of people) p.open(movie)
  await w.run(2000); people[0].cmd('play'); await w.run(3000)
  return { w, people }
}
const calm = w => assert.deepEqual(w.errors || [], [])
const said = (p, what) => p.out.some(line => what.test(line))
const sees = p => [...p.people()].filter(name => !/not open/.test(name)).sort().join()
const inCall = (p, name) => p.js(`[...room.people.values()].find(x => x.name === '${name}')?.call?.peerConnection?.connectionState`)

test('two guests who lose each other find each other again', async () => {
  const { w, people: [host, ada, bo] } = await room(['Hana', 'Ada', 'Bo'])
  assert.equal(sees(ada), 'Bo,Hana')
  w.blocked.add('Ada,Bo'); await w.run(60000)
  assert.equal(sees(ada), 'Hana'); assert.equal(sees(bo), 'Hana'); assert.equal(sees(host), 'Ada,Bo')
  w.blocked.clear(); await w.run(60000)
  assert.equal(sees(ada), 'Bo,Hana'); assert.equal(sees(bo), 'Ada,Hana')
  assert.equal(inCall(ada, 'Bo'), 'connected'); assert.equal(inCall(bo, 'Ada'), 'connected'); calm(w)
})

test('a call that breaks off is made again', async () => {
  const { w, people: [host, ada] } = await room(['Hana', 'Ada'])
  ada.js('[...room.people.values()][0].call.close()'); host.js('[...room.people.values()][0].call.close()')
  await w.run(15000)
  assert.equal(inCall(ada, 'Hana'), 'connected'); assert.equal(inCall(host, 'Ada'), 'connected'); calm(w)
})

for (const seconds of [20, 45, 120, 150]) test(`the host is offline for ${seconds} s and everyone comes back`, async () => {
  const { w, people: [host, ada] } = await room(['Hana', 'Ada'])
  const line = host.ws
  host.online = false; w.at(2000, () => line.fail())
  await w.run(seconds * 1000); host.online = true; await w.run(40000)
  assert(ada.room(), 'thrown out: ' + ada.el['lobby-error']?.textContent)
  assert.equal(sees(ada), 'Hana'); assert.equal(sees(host), 'Ada')
  assert(Math.abs(ada.mpv.pos - host.mpv.pos) < 0.5, `${ada.mpv.pos} and ${host.mpv.pos}`); calm(w)
})

test('nobody calls a friend who has just timed out', async () => {
  const { w, people: [host, ada] } = await room(['Hana', 'Ada'])
  ada.js('globalThis.calls = 0; const call = room.peer.call.bind(room.peer); room.peer.call = (...a) => { calls++; return call(...a) }')
  w.blocked.add('Ada,Hana'); await w.run(40000); assert.equal(ada.js('calls'), 0)
  w.blocked.clear(); await w.run(60000); assert.equal(ada.js('calls'), 1); assert.equal(inCall(ada, 'Hana'), 'connected'); assert.equal(inCall(host, 'Ada'), 'connected'); calm(w)
})

test('quitting tells the room at once', async () => {
  const { w, people: [host, ada, bo] } = await room(['Hana', 'Ada', 'Bo'])
  bo.emit('closing'); await w.run(400); bo.online = false; await w.run(1000)
  assert(said(host, /Bo left/)); assert.equal(sees(ada), 'Hana')
  host.emit('closing'); await w.run(400); host.online = false; await w.run(1000)
  assert(!ada.room()); assert.match(ada.el['lobby-error'].textContent, /Hana has left/); assert(ada.mpv.pause)
})

test('a slow camera stays off once you have left or clicked again', async () => {
  const { w, people: [host, ada] } = await room(['Hana', 'Ada'], { opts: { Ada: { } } })
  ada.camDelay = 4000
  ada.cmd('cam'); await w.run(500); ada.js('leave()'); await w.run(500); ada.join(); await w.run(6000)
  const live = () => ada.tracks.filter(t => t.label === 'CAM' && t.readyState === 'live').length
  assert.equal(live(), 0); assert.equal(host.js('[...room.people.values()][0].cam'), false)
  ada.cmd('cam'); await w.run(500); ada.cmd('cam'); await w.run(6000); assert.equal(live(), 0)
  ada.cmd('cam'); await w.run(6000); assert.equal(live(), 1); assert.equal(host.js('[...room.people.values()][0].cam'), true); calm(w)
})

test('a wrong file halfway through leaves the room alone; the next episode starts at the beginning', async () => {
  const { w, people: [host, ada] } = await room(['Hana', 'Ada'])
  host.js('room.member.act({ pos: 3600 })'); await w.run(3000)
  ada.open(90); await w.run(3000); ada.open(7210); await w.run(5000)
  assert(host.mpv.pos > 3600 && !host.mpv.pause, 'host at ' + host.mpv.pos); assert(Math.abs(ada.mpv.pos - host.mpv.pos) < 0.5)
  host.js('room.member.act({ pos: 7000 })'); await w.run(3000)
  host.open(5000); await w.run(1000); ada.open(5000); await w.run(3000)
  assert(host.mpv.pos < 1 && host.mpv.pause, 'host at ' + host.mpv.pos); assert(ada.mpv.pos < 1); calm(w)
})

test('a movie that breaks is closed, and the friend watches on', async () => {
  const { w, people: [host, ada] } = await room(['Hana', 'Ada'])
  ada.mpv.loaded = false; ada.emit('player-failed', 'gone'); await w.run(3000)
  assert.equal(ada.js('film.loaded'), false); assert(!host.mpv.pause && host.mpv.pos > 5); calm(w)
})

test('going back from the end plays on for everyone', async () => {
  const { w, people } = await room(['Hana', 'Ada', 'Bo'], { movie: 20 })
  await w.run(25000); assert(people.every(p => p.mpv.eof))
  people[1].js('room.member.act({ pos: 5 })'); await w.run(5000)
  for (const p of people) assert(p.mpv.pos > 8 && p.mpv.pos < 11, p.name + ' at ' + p.mpv.pos)
})

test('chat typed while reconnecting arrives afterwards, once', async () => {
  const { w, people: [host, ada] } = await room(['Hana', 'Ada'])
  w.blocked.add('Ada,Hana'); await w.run(20000)
  ada.js(`$('chat-input').value = 'hello there'; $('chat-form').onsubmit({ preventDefault () {} })`)
  await w.run(5000); w.blocked.clear(); await w.run(60000)
  assert.equal(host.out.filter(line => /hello there/.test(line)).length, 1); calm(w)
})

test('test reports name nobody, and reconnecting leaves nothing running', async () => {
  const { w, people: [host, ada] } = await room(['Hana', 'Ada'])
  for (let i = 0; i < 3; i++) { w.blocked.add('Ada,Hana'); await w.run(20000); w.blocked.clear(); await w.run(60000) }
  assert(ada.sources <= 2 && host.sources <= 2, `${ada.sources} ${host.sources}`)
  host.js('leave()'); await w.run(2000)
  for (const p of [host, ada]) assert.doesNotMatch(p.js('log.join()'), /Hana|Ada/); calm(w)
})

test('Automatic is the same layout as in version 1, whatever was dragged before; Top and Right keep the dragged size', () => {
  const { readFileSync } = require('node:fs'); const { join } = require('node:path')
  const then = readFileSync(join(__dirname, 'layout-1.0.0.txt'), 'utf8')
  const today = readFileSync(join(__dirname, '../src/app.js'), 'utf8').match(/^function layout[\s\S]*?^}/m)[0]
  const run = (code, W, H, ratio, n, side, faceSize) => {
    const els = {}; const $ = id => els[id] ??= { style: {}, clientWidth: W, clientHeight: H, value: side, getAttribute: () => 'true' }
    const people = Array.from({ length: n }, () => ({ cam: true, opened: true, tile: { style: {} } }))
    const room = { self: people[0], people: new Map(people.slice(1).map((p, i) => [i, p])) }
    new Function('$', 'room', 'film', 'faceSize', 'requestAnimationFrame', 'showPicture', code + ';layout()')($, room, { loaded: true, info: { video: { width: ratio, height: 1 } } }, faceSize, () => {}, 0)
    return JSON.stringify([els.screen.style, els.tiles.style, els.tiles.className, people.map(p => p.tile.style)])
  }
  let sizes = 0
  for (const W of [360, 640, 900, 1180, 1440, 1920, 2560]) for (const H of [420, 560, 760, 900, 1080, 1440]) for (const ratio of [4 / 3, 16 / 9, 1.85, 2.4]) for (const n of [1, 2, 3, 4]) {
    assert.equal(run(today, W, H, ratio, n, 'auto', { row: 300, column: 500 }), run(then, W, H, ratio, n, 'auto')); sizes++
    for (const side of ['top', 'right']) assert.equal(run(today, W, H, ratio, n, side, { row: 0, column: 0 }), run(then, W, H, ratio, n, side))
  }
  assert.equal(sizes, 672)
  assert.match(run(today, 1180, 760, 16 / 9, 2, 'top', { row: 250, column: 0 }), /"height":"250px"/)
  assert.match(run(today, 1180, 760, 16 / 9, 2, 'right', { row: 0, column: 400 }), /"width":"400px"/)
})

test('dragging in Automatic settles the side; choosing Automatic again undoes it', async () => {
  const { w, people: [host] } = await room(['Hana', 'Ada'])
  host.cmd('cam'); await w.run(1000)
  const at = () => JSON.stringify([host.el.screen.style, host.el.tiles.style].map(s => [s.left, s.top, s.width, s.height]))
  const before = at(); const across = host.el.divider.className === 'across'
  host.js(`$('divider').hasPointerCapture = () => true; $('divider').onpointermove({ pointerId: 1, clientX: 800, clientY: 300 }); $('divider').onpointerup()`)
  assert.equal(host.el.faces.value, across ? 'top' : 'right'); const dragged = at(); assert.notEqual(dragged, before)
  host.js(`$('faces').value = 'auto'; $('faces').onchange()`); assert.equal(at(), before)
  host.js(`$('faces').value = '${across ? 'top' : 'right'}'; $('faces').onchange()`); assert.equal(at(), dragged); calm(w)
})
