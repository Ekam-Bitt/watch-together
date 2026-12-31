// Simulated rooms: fake players, fake clock, real sync logic, delayed messages.
const test = require('node:test')
const assert = require('node:assert')
const { Host, Member } = require('../src/sync')

class World {
  constructor (delays) {
    this.time = 100
    this.queue = []
    const now = () => this.time
    this.host = new Host({ now, broadcast: m => { m = JSON.stringify(m); for (const u of this.users) this.later(u.delay, () => u.member.state(JSON.parse(m), u.delay)) } })
    this.users = delays.map((delay, i) => {
      const u = { delay, pos: 0, paused: true, speed: 1, gen: 0, loaded: false, rate: 1, seekTime: 0, busy: 0, duration: 7000 }
      u.member = new Member({
        id: 'u' + i, now,
        order: o => this.later(0.005, () => {
          u.gen = o.gen
          if (o.seek !== undefined) { u.pos = o.seek; u.busy = this.time + u.seekTime }
          if (o.paused !== undefined) u.paused = o.paused
          if (o.speed !== undefined) u.speed = o.speed
        }),
        toHost: m => { m = JSON.stringify(m); this.later(delay, () => this.host.receive('u' + i, JSON.parse(m), delay)) }
      })
      return u
    })
  }

  later (delay, fn) { this.queue.push({ at: this.time + delay, fn, n: this.n = (this.n || 0) + 1 }) }
  load (u, fresh = false) { u.loaded = true; u.paused = true; u.pos = 0; u.member.loaded(u.duration, fresh) }
  press (u, paused) { u.paused = paused; u.member.user({ paused, pos: u.pos, seek: false }) }
  jump (u, pos) { u.pos = pos; u.member.user({ paused: u.paused, pos, seek: true }) }
  run (seconds) {
    for (const end = this.time + seconds; this.time < end;) {
      this.time += 0.01
      const due = this.queue.filter(e => e.at <= this.time).sort((a, b) => a.at - b.at || a.n - b.n)
      this.queue = this.queue.filter(e => e.at > this.time)
      due.forEach(e => e.fn())
      const step = Math.round(this.time * 100)
      for (const u of this.users) {
        if (u.loaded && !u.paused && this.time >= u.busy) u.pos += 0.01 * u.speed * u.rate
        if (step % 25 === 0) u.member.status({ gen: u.gen, loaded: u.loaded, paused: u.paused, pos: u.pos, duration: u.duration, eof: false, moving: this.time < u.busy })
        if (step % 100 === 0) u.member.report()
      }
      if (step % 100 === 0) this.host.tick()
    }
  }

  gap () { const p = this.users.filter(u => u.loaded).map(u => u.pos); return Math.max(...p) - Math.min(...p) }
}
const start = delays => { const w = new World(delays); w.run(1.5); w.users.forEach(u => w.load(u)); w.run(1.5); return w }

for (const lag of [0.001, 0.12, 0.4]) {
  test(`play, pause, jump, with ${lag * 1000} ms each way`, () => {
    const w = start([0, lag, lag])
    const [host, a, b] = w.users
    w.press(a, false); w.run(5)
    assert(w.users.every(u => !u.paused)); assert(w.gap() < 0.8, 'gap ' + w.gap())
    w.jump(b, 3600); w.run(4)
    assert(w.users.every(u => u.pos > 3600 && u.pos < 3606)); assert(w.gap() < 0.8, 'gap ' + w.gap())
    w.press(host, true); w.run(3)
    assert(w.users.every(u => u.paused)); assert(w.gap() < 0.1, 'gap ' + w.gap())
    w.jump(a, 50); w.run(lag / 2 + 0.01); w.jump(a, 300); w.run(3)
    assert(w.users.every(u => Math.abs(u.pos - 300) < 0.1), 'quick second jump kept')
    a.member.act({ paused: false }); w.run(0.05); b.member.act({ pos: 1000 }); w.run(4)
    assert(w.users.every(u => u.paused === host.paused)); assert(w.gap() < 0.8)
  })
}
test('slow jumps in the player never pull anyone back', () => {
  const w = start([0, 0.1])
  w.users[1].seekTime = 1.5
  w.press(w.users[0], false); w.run(2)
  for (const pos of [3600, 100, 5000]) { w.jump(w.users[0], pos); w.run(6); assert(w.users.every(u => u.pos >= pos && u.pos < pos + 7)); w.run(15); assert(w.gap() < 0.5, 'gap ' + w.gap()) }
})
test('the room follows a computer that cannot keep up', () => {
  const w = start([0, 0.05])
  w.press(w.users[0], false); w.run(2); w.users[1].rate = 0.9; w.run(60)
  assert(w.gap() < 2.5, 'gap ' + w.gap())
  w.users[1].rate = 1; w.run(20)
  assert(w.gap() < 0.8, 'gap ' + w.gap())
})
test('late joiner lands mid-movie; new movie starts at 0', () => {
  const w = new World([0, 0.1]); const [a, b] = w.users
  w.run(1.5); w.load(a); w.run(1); w.jump(a, 2000); w.run(1); w.press(a, false); w.run(5)
  w.load(b); w.run(3)
  assert(!b.paused && b.pos > 2000 && w.gap() < 0.8, 'gap ' + w.gap())
  w.load(a, true); w.run(3)
  assert(a.paused && b.paused && a.pos < 0.1 && b.pos < 0.1)
})
test('speed is shared, survives lag and late joining', () => {
  const w = new World([0, 0.2, 0.1]); const [a, b, c] = w.users
  w.run(1.5); w.load(a); w.load(b); w.run(1); w.press(a, false); w.run(2)
  b.member.act({ speed: 1.5 }); w.run(2)
  assert.deepEqual([a.speed, b.speed], [1.5, 1.5]); const from = a.pos; w.run(20)
  assert(a.pos - from > 28.5 && a.pos - from < 30.5, 'moved ' + (a.pos - from)); assert(w.gap() < 0.5, 'gap ' + w.gap())
  w.load(c); w.run(12); assert.equal(c.speed, 1.5); assert(w.gap() < 0.5, 'gap ' + w.gap())
  w.jump(c, 3000); w.run(8); assert(w.gap() < 0.5); w.press(a, true); w.run(2); assert(w.gap() < 0.1); assert(w.users.every(u => u.paused))
  a.member.act({ speed: 1, paused: false }); w.run(8); assert(w.users.every(u => u.speed === 1)); assert(w.gap() < 0.5)
  w.host.receive('u1', { t: 'act', id: 99, pos: 1, paused: true, speed: 50 }); assert(w.host.room.speed <= 2)
})
test('closing the movie: friends play on; when all close, the room waits', () => {
  const w = start([0, 0.1]); const [a, b] = w.users
  const close = (u, id) => { u.loaded = false; u.paused = true; u.member.closed(); w.later(u.delay, () => w.host.closed(id)) }
  w.press(a, false); w.run(5); close(a, 'u0'); w.run(5); assert(!b.paused && b.pos > 9)
  w.load(a); w.run(3); assert(!a.paused && w.gap() < 0.5, 'rejoins')
  close(a, 'u0'); close(b, 'u1'); w.run(2); assert(w.host.room.paused); const at = w.host.room.pos; w.run(60); assert.equal(w.host.room.pos, at)
  w.load(b); w.run(0.2); b.member.act({ paused: false }); w.run(3); assert(!b.paused && b.pos > at + 2 && b.pos < at + 4, 'continues where it was')
})
test('nonsense messages are ignored', () => {
  const w = start([0, 0.05])
  for (const m of [{ t: 'act' }, { t: 'act', id: 1, pos: 'x', paused: false }, { t: 'act', id: 1, pos: -5, paused: false }, { t: 'act', id: 1, pos: 1, paused: 'yes' }, { t: 'state' }]) w.host.receive('u1', m)
  w.users[1].member.state({ pos: null, paused: 1, rev: {} })
  w.run(1); assert(w.users.every(u => u.paused && u.pos === 0))
})
