// The movie player inside the window. Feeds the stream from media.js into a <video> element.
(function (root) {
  const AHEAD = 40          // seconds to keep ready
  const BEHIND = 60
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  const once = (target, name) => new Promise(resolve => target.addEventListener(name, resolve, { once: true }))

  // The browser needs to be told exactly which kind of video is coming; the MP4 header says.
  function codecOf (bytes) {
    const find = name => {
      const c = [...name].map(x => x.charCodeAt(0))
      for (let i = 0; i < bytes.length - 24; i++) if (c.every((x, j) => bytes[i + j] === x)) return bytes.subarray(i + 4)
    }
    const hex = n => n.toString(16).padStart(2, '0')
    const two = n => String(n).padStart(2, '0')
    let b
    if ((b = find('avcC'))) return 'avc1.' + hex(b[1]) + hex(b[2]) + hex(b[3])
    if ((b = find('av1C'))) return `av01.${b[1] >> 5}.${two(b[1] & 31)}${b[2] & 128 ? 'H' : 'M'}.${b[2] & 64 ? (b[2] & 32 ? 12 : 10) : '08'}`
    if ((b = find('vpcC'))) return `vp09.${two(b[4])}.${two(b[5])}.${two(b[6] >> 4)}`
    if ((b = find('hvcC'))) {
      let flags = (b[2] << 24 | b[3] << 16 | b[4] << 8 | b[5]) >>> 0
      let reversed = 0
      for (let i = 0; i < 32; i++, flags >>>= 1) reversed = (reversed << 1 | flags & 1) >>> 0
      const limits = [...b.subarray(6, 12)]
      while (limits.length && !limits.at(-1)) limits.pop()
      return `hvc1.${['', 'A', 'B', 'C'][b[1] >> 6]}${b[1] & 31}.${reversed.toString(16)}.${b[1] & 32 ? 'H' : 'L'}${b[12]}` + limits.map(x => '.' + x.toString(16)).join('')
    }
  }

  // Length of everything up to and including the "moov" header, or 0 if it has not all arrived.
  function headerLength (bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
    for (let at = 0; at + 8 <= bytes.length;) {
      const size = view.getUint32(at)
      const isMoov = view.getUint32(at + 4) === 0x6d6f6f76
      if (size < 8) return 0
      at += size
      if (isMoov) return at <= bytes.length ? at : 0
    }
    return 0
  }

  class Movie {
    constructor (video, lines, { problem }) {
      Object.assign(this, { video, lines, problem, info: null, want: true, turn: 0, audio: 0, audioDelay: 0, subtitleDelay: 0, encode: false, work: Promise.resolve(), abort: null })
      video.addEventListener('error', () => {
        if (!this.info || !video.error) return
        this.recover('error ' + video.error.message)
      })
    }

    get loaded () { return Boolean(this.info) }

    status () {
      const v = this.video
      return {
        loaded: this.loaded, paused: this.want, pos: this.target ?? v.currentTime, duration: this.info?.duration || 0,
        eof: v.ended, moving: v.seeking || v.readyState < 3 || this.target !== undefined
      }
    }

    load (info) {
      this.info = info
      this.want = true
      this.encode = !info.copy
      this.audio = Math.max(0, info.audio.findIndex(a => a.chosen))
      this.audioDelay = this.subtitleDelay = 0
      this.fresh = true
      this.video.pause()
      this.start(0)
    }

    close () {
      const turn = ++this.turn
      this.abort?.abort()
      this.info = null
      this.target = undefined
      this.want = true
      this.video.pause()
      this.setSubtitles(-1)
      this.work = this.work.then(() => {             // once the last stream has let go of the player
        if (turn !== this.turn) return
        URL.revokeObjectURL(this.video.src)
        this.video.removeAttribute('src')
        this.video.load()
      })
    }

    order ({ seek, paused, speed }) {
      if (!this.loaded) return
      if (speed !== undefined) this.video.defaultPlaybackRate = this.video.playbackRate = speed    // the default survives a change of source
      if (paused !== undefined) this.want = paused
      if (seek !== undefined) this.seek(seek)
      this.follow()
    }

    follow () {
      if (this.want) this.video.pause()
      else if (this.video.paused && !this.video.ended) this.video.play().catch(() => {})
    }

    ready (at) {
      const b = this.video.buffered
      for (let i = 0; i < b.length; i++) if (at >= b.start(i) && at < b.end(i) - 0.1) return true
      return false
    }

    seek (at) {
      at = Math.min(at, Math.max(0, this.info.duration - 0.2))
      if (this.target === undefined && this.ready(at)) this.video.currentTime = at
      else this.start(at)
    }

    setAudio (n, delay = this.audioDelay) {
      if (this.silent) this.fresh = true          // the stream gains a sound track, so the player starts over
      this.audioDelay = delay
      const at = this.target ?? this.video.currentTime
      this.audio = n
      this.start(at)
    }

    recover (why) {
      if (this.encode) return this.problem("This movie couldn't be played: " + why)
      this.encode = true                       // this computer can't show the original; convert it as we go
      this.fresh = true
      this.start(this.target ?? this.video.currentTime)
    }

    // Begin streaming from a new place. Only the latest call matters.
    start (at) {
      const turn = ++this.turn
      this.target = at
      this.abort?.abort()
      const abort = this.abort = new AbortController()
      this.work = this.work.then(() => turn === this.turn ? this.pump(turn, at, abort.signal) : null).catch(error => {
        if (turn === this.turn) this.problem('Playback problem: ' + error.message)
      })
    }

    async pump (turn, at, signal) {
      const current = () => turn === this.turn
      const { video } = this
      try {
        const query = new URLSearchParams({ start: Math.max(0, at - 1), audio: this.audio, delay: this.audioDelay, encode: this.encode ? 1 : 0 })
        const response = await fetch('movie://local/stream?' + query, { signal })
        if (!response.ok) throw new Error(await response.text())
        const reader = response.body.getReader()
        let head = new Uint8Array()
        let length = 0
        while (!length) {
          const { value, done } = await reader.read()
          if (!current()) return
          if (done) throw new Error(at > this.info.duration - 5 ? 'end' : 'the file could not be read')
          const joined = new Uint8Array(head.length + value.length)
          joined.set(head)
          joined.set(value, head.length)
          head = joined
          length = headerLength(head)
        }
        const type = `video/mp4; codecs="${[codecOf(head.subarray(0, length)), ...(this.info.audio.length ? ['flac'] : [])].join(', ')}"`
        if (!MediaSource.isTypeSupported(type)) return this.recover('unsupported ' + type)
        this.type = type
        this.silent = !this.info.audio.length

        if (this.fresh) {
          this.fresh = false
          this.source = new MediaSource()
          const opened = once(this.source, 'sourceopen')
          URL.revokeObjectURL(video.src)
          video.src = URL.createObjectURL(this.source)
          await opened
          this.buffer = this.source.addSourceBuffer(type)
          this.source.duration = this.info.duration
        } else {
          if (this.source.readyState === 'open') this.buffer.abort()
          this.buffer.changeType(type)
          await this.remove(0, Infinity)
          if (this.source.duration < this.info.duration) this.source.duration = this.info.duration
        }
        if (!current()) return
        video.currentTime = at
        this.target = undefined
        this.follow()

        await this.append(head)
        while (current()) {
          const { value, done } = await reader.read()
          if (!current()) return
          if (done) {
            if (response.headers.get('x-problem')) throw new Error(response.headers.get('x-problem'))
            if (this.source.readyState === 'open') this.source.endOfStream()
            return
          }
          await this.append(value)
          while (current() && this.ahead() > AHEAD) await sleep(250)
          if (video.buffered.length && video.currentTime - video.buffered.start(0) > BEHIND * 1.5) await this.remove(0, video.currentTime - BEHIND)
        }
      } catch (error) {
        if (current() && !signal.aborted) {
          this.target = undefined
          throw error
        }
      }
    }

    ahead () {
      const b = this.video.buffered
      return b.length ? b.end(b.length - 1) - this.video.currentTime : 0
    }

    async append (bytes) {
      const turn = this.turn
      while (turn === this.turn) {
        try {
          const done = once(this.buffer, 'updateend')
          this.buffer.appendBuffer(bytes)
          return await done
        } catch (error) {
          if (error.name !== 'QuotaExceededError') throw error
          const until = this.video.currentTime - 5              // full: drop what was watched, then wait
          if (this.video.buffered.length && until > this.video.buffered.start(0)) await this.remove(0, until)
          await sleep(300)
        }
      }
    }

    async remove (from, to) {
      const done = once(this.buffer, 'updateend')
      this.buffer.remove(from, to)
      await done
    }

    shiftCues (by) {
      const track = this.video.querySelector('track')?.track
      for (const cue of [...(track?.cues || [])]) { cue.endTime += by; cue.startTime += by }
      this.showCues()
    }

    setSubtitleDelay (delay) {
      this.shiftCues(delay - this.subtitleDelay)
      this.subtitleDelay = delay
    }

    showCues () {
      const cues = [...(this.video.querySelector('track')?.track.activeCues || [])]
      this.lines.replaceChildren(...cues.flatMap((cue, i) => i ? ['\n', cue.getCueAsHTML()] : [cue.getCueAsHTML()]))
    }

    async setSubtitles (n) {
      const turn = this.subtitleTurn = (this.subtitleTurn || 0) + 1
      this.video.querySelector('track')?.remove()
      this.showCues()
      if (n < 0) return
      const response = await fetch('movie://local/subtitles?track=' + n)
      const body = await response.text()
      if (turn !== this.subtitleTurn) return
      if (!response.ok) throw new Error(body)
      const track = document.createElement('track')
      track.src = URL.createObjectURL(new Blob([body], { type: 'text/vtt' }))
      track.addEventListener('load', () => { URL.revokeObjectURL(track.src); this.shiftCues(this.subtitleDelay) })
      this.video.append(track)
      track.track.mode = 'hidden'                 // drawn by the app, so the controls never cover them
      track.track.oncuechange = () => this.showCues()
    }
  }

  const api = { Movie, codecOf, headerLength }
  if (typeof module !== 'undefined') module.exports = api
  else root.Movies = api
})(globalThis)
