// Keeps everyone's player together. One member hosts the room's clock; the host's own player goes
// through the same path as everyone else's. Members send actions and position reports; the host
// answers with the room state once a second and after every action.
(function (root) {
  const SEEK = 1          // smaller jumps are not worth announcing
  const REWIND = 2        // this far ahead of the room: jump back
  const SLOW = 0.25       // this far ahead: play at SLOW_RATE until caught up
  const SLOW_RATE = 0.92
  const finite = v => typeof v === 'number' && Number.isFinite(v)

  class Host {
    constructor ({ now, broadcast }) {
      Object.assign(this, { now, broadcast, acks: {}, reports: new Map(), limit: Infinity })
      this.room = { paused: true, pos: 0, at: now(), by: null, seek: false, speed: 1, rev: 0 }
    }

    clock () { return this.room.paused ? this.room.pos : Math.min(this.room.pos + (this.now() - this.room.at) * this.room.speed, this.limit) }

    receive (from, m, delay = 0) {
      if (!finite(m.pos) || m.pos < 0 || typeof m.paused !== 'boolean') return
      const speed = finite(m.speed) ? Math.min(2, Math.max(0.5, m.speed)) : this.room.speed
      const pos = m.pos + (m.paused ? 0 : delay * speed)
      if (m.t === 'act' && finite(m.id)) {
        this.room = { paused: m.paused, pos, at: this.now(), by: from, seek: Boolean(m.seek), speed, respeed: speed !== this.room.speed, rev: this.room.rev + 1 }
        this.acks[from] = m.id
        if (!this.reports.has(from)) this.reports.set(from, { rev: -1, eof: false, pos, at: this.now(), duration: 0 })
        this.send()
      } else if (m.t === 'report') {
        this.reports.set(from, { rev: m.rev, eof: Boolean(m.eof), pos, at: this.now(), duration: finite(m.duration) ? m.duration : 0 })
      }
    }

    // Someone closed their movie. When nobody has one open, the room waits where it was.
    closed (from) {
      this.reports.delete(from)
      if (this.reports.size || this.room.paused) return
      this.room = { ...this.room, pos: this.clock(), paused: true, at: this.now(), by: from, seek: false, respeed: false, rev: this.room.rev + 1 }
      this.send()
    }

    remove (from) { this.reports.delete(from); delete this.acks[from] }

    tick () {
      const reports = [...this.reports.values()]
      this.limit = Math.max(0, ...reports.map(r => r.duration)) || Infinity
      if (!this.room.paused) {
        // Follow whoever is furthest behind. Reports from before the latest action don't count.
        const live = reports.filter(r => r.rev === this.room.rev && !r.eof && this.now() - r.at < 3)
        const pos = live.length ? Math.min(...live.map(r => r.pos + (this.now() - r.at) * this.room.speed)) : this.clock()
        Object.assign(this.room, { pos, at: this.now() })
      }
      this.send()
    }

    send () { this.broadcast({ t: 'state', ...this.room, at: undefined, pos: this.clock(), acks: { ...this.acks } }) }
  }

  class Member {
    // order({seek, paused, speed}) controls the local player; toHost(message) reaches the Host.
    constructor ({ id, now, order, toHost, gen = 0, say = () => {} }) {
      Object.assign(this, { id, now, toHost, say, sendOrder: order, gen, actions: 0, pending: 0 })
      this.room = null
      this.player = { loaded: false, paused: true, pos: 0, duration: 0, eof: false, at: 0, fresh: false }
      this.slow = false
      this.speed = 1            // what the player was last told
    }

    clock () {
      if (!this.room) return 0
      return this.room.paused ? this.room.pos : this.room.pos + (this.now() - this.room.at) * this.room.speed
    }

    position () {
      const p = this.player
      return p.paused || p.eof ? p.pos : p.pos + (this.now() - p.at) * this.speed
    }

    order (o) {
      if (o.seek !== undefined) o.seek = Math.max(0, o.seek)
      this.sendOrder({ ...o, gen: ++this.gen })
      const p = this.player
      p.pos = o.seek ?? this.position()
      p.at = this.now()
      p.fresh = false
      if (o.seek !== undefined) p.eof = false
      if (o.paused !== undefined) p.paused = o.paused
      if (o.speed !== undefined) this.speed = o.speed
    }

    status (s) {
      if (s.gen !== this.gen && s.loaded) return              // from before our latest order
      Object.assign(this.player, {
        loaded: s.loaded, paused: s.paused, pos: s.pos, duration: s.duration, eof: s.eof, at: this.now(), fresh: !s.moving
      })
    }

    // The player opened a file. `fresh` means it is something new that nobody else has open.
    loaded (duration, fresh) {
      Object.assign(this.player, { loaded: true, paused: true, pos: 0, eof: false, duration, at: this.now(), fresh: false })
      this.slow = false
      if (this.room) this.order({ seek: this.clock(), paused: this.room.paused, speed: this.room.speed })
      if (fresh) this.act({ paused: true, pos: 0 })
    }

    closed () { this.player.loaded = false }

    // Back after losing the host: what we did meanwhile is forgotten, and the room's word counts as the first.
    rejoin () { this.pending = 0; this.rev = undefined }

    // The viewer did something in the player window.
    user ({ paused, pos, seek }) {
      Object.assign(this.player, { paused, pos, at: this.now() })
      if (!this.room) return
      const jumped = seek && Math.abs(pos - this.clock()) > SEEK
      if (paused !== this.room.paused || jumped) this.announce(paused, pos, jumped)
    }

    // The viewer pressed a button in the app.
    act ({ paused = this.player.paused, pos, speed = this.room?.speed ?? 1 }) {
      if (!this.player.loaded) return false
      const target = Math.min(Math.max(0, pos ?? this.position()), Math.max(0, this.player.duration - 0.5) || Infinity)
      this.slow = false
      this.announce(paused, target, pos !== undefined, speed)       // tell the room first, then the player
      this.order({ paused, speed, ...(pos === undefined ? {} : { seek: target }) })
      return true
    }

    announce (paused, pos, seek, speed = this.room?.speed ?? 1) {
      this.room = { ...this.room, paused, pos, speed, at: this.now() }
      this.pending = ++this.actions
      this.toHost({ t: 'act', id: this.actions, paused, pos, seek, speed })
    }

    state (s, delay = 0) {
      if (!finite(s.pos) || typeof s.paused !== 'boolean' || !finite(s.rev) || !(s.speed >= 0.5 && s.speed <= 2)) return
      const ack = s.acks?.[this.id] || 0
      if (this.pending && ack < this.pending) return          // sent before the host saw our action
      this.pending = 0
      const isNew = !this.room || this.rev !== s.rev
      const mine = s.by === this.id
      const first = this.rev === undefined
      this.rev = s.rev
      this.room = { paused: s.paused, pos: s.pos + (s.paused ? 0 : delay * s.speed), speed: s.speed, at: this.now() }
      if (isNew && !first && !mine) this.say(s)
      const p = this.player
      if (!p.loaded) return
      if (first) return this.order({ seek: this.clock(), paused: s.paused, speed: s.speed })
      const ahead = this.position() - this.clock()
      const o = {}
      if (p.paused !== s.paused && !(p.eof && !s.paused)) o.paused = s.paused
      if (isNew && !mine) {
        if (Math.abs(ahead) > (s.seek ? 0.3 : s.paused ? 0.05 : 1)) o.seek = this.clock()
      } else if (ahead > REWIND && p.fresh) o.seek = this.clock()
      if (this.slow && (s.paused || o.seek !== undefined || ahead < 0.1)) this.slow = false
      else if (!this.slow && !s.paused && p.fresh && o.seek === undefined && ahead > SLOW) this.slow = true
      const speed = s.speed * (this.slow ? SLOW_RATE : 1)
      if (speed !== this.speed) o.speed = speed
      if (Object.keys(o).length) this.order(o)
    }

    report () {
      const p = this.player
      if (!p.loaded || !p.fresh || this.pending || this.rev === undefined) return
      this.toHost({ t: 'report', rev: this.rev, pos: this.position(), paused: p.paused, eof: p.eof, duration: p.duration })
    }
  }

  const api = { Host, Member }
  if (typeof module !== 'undefined') module.exports = api
  else root.Sync = api
})(globalThis)
