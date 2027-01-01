// The page's view of the movie. mpv plays it in a layer underneath; this passes orders on and
// keeps track of where it is between reports.
(function (root) {
  class Movie {
    constructor ({ native, now, problem, shape = () => {} }) {
      Object.assign(this, { native, now, shape, info: null, want: true, audio: 0, audioDelay: 0, subtitleDelay: 0, serial: 0, speed: 1, target: undefined, last: null, at: 0, pos: 0 })
      native.onPlayer(s => {
        this.last = s
        this.at = now()
        if (s.loaded) this.pos = s.pos
        if (s.serial >= this.serial && !s.moving) this.target = undefined
        const v = this.info?.video
        if (v && s.aspect > 0 && Math.abs(s.aspect - v.width / v.height) > 0.01) { v.width = v.height * s.aspect; shape() }
      }, why => { if (this.info) problem("This movie couldn't be played: " + why) })
    }

    get loaded () { return Boolean(this.info) }

    status () {
      const s = this.last
      const current = s?.loaded && s.serial >= this.serial
      const passed = current && !s.paused && !s.moving && !s.eof ? Math.min(1, this.now() - this.at) * s.speed : 0
      return {
        loaded: this.loaded, paused: this.want, pos: this.target ?? this.pos + passed, duration: this.info?.duration || 0,
        eof: Boolean(current && s.eof), moving: !current || s.moving
      }
    }

    load (info) {
      Object.assign(this, { info, want: true, pos: 0, audioDelay: 0, subtitleDelay: 0, target: undefined, speed: 1, audio: Math.max(0, info.audio.findIndex(a => a.chosen)) })
      if (info.audio.length) this.native.tune('aid', info.audio[this.audio].id)
    }

    close () {
      Object.assign(this, { info: null, want: true, pos: 0, target: undefined, last: null })
      this.native.closeMovie()
    }

    order ({ seek, paused, speed }) {
      if (!this.loaded) return
      if (paused !== undefined) this.want = paused
      if (speed !== undefined) this.speed = speed
      if (seek !== undefined) this.target = seek = Math.min(seek, Math.max(0, this.info.duration - 0.2))
      this.native.order({ serial: ++this.serial, seek, paused, speed })
    }

    setAudio (n, delay = this.audioDelay) {
      this.audio = n
      this.audioDelay = delay
      this.native.tune('aid', this.info.audio[n].id)
      this.native.tune('audio-delay', delay)
    }

    setSubtitles (n) { this.native.tune('sid', n < 0 ? 'no' : this.info.subtitles[n].id) }
    setSubtitleDelay (delay) { this.subtitleDelay = delay; this.native.tune('sub-delay', delay) }
    setVolume (v) { this.native.tune('volume', Math.cbrt(v) * 100) }        // mpv's scale is cubic; the slider's is even
  }
  const api = { Movie }
  if (typeof module !== 'undefined') module.exports = api
  else root.Movies = api
})(globalThis)
