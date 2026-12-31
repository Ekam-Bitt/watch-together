const $ = id => document.getElementById(id)
const { Host, Member } = globalThis.Sync
const { Movie } = globalThis.Movies
const PROTOCOL = 3
const PREFIX = 'watch-together-'
const MAX_PEOPLE = 4
const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }]
native.relays().then(relays => ICE.push(...relays))
const now = () => performance.now() / 1000
const text = (value, max) => (typeof value === 'string' ? value : '').replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, max)
const clock = s => {
  s = Math.max(0, Math.floor(s || 0))
  const m = String(Math.floor(s / 60) % 60)
  return (s >= 3600 ? Math.floor(s / 3600) + ':' + m.padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0')
}

let room = null            // everything that lasts as long as one visit to a room
const log = []             // recent events, for the test report
const media = { mic: false, cam: false, micTrack: null, camTrack: null }

function note (line) {
  log.push(new Date().toISOString().slice(11, 19) + ' ' + line)
  if (log.length > 60) log.shift()
}
function toast (message, record = true) {
  if (record) note(message)              // chat never goes into the test report
  $('toast').textContent = message
  $('toast').classList.add('show')
  clearTimeout(toast.timer)
  toast.timer = setTimeout(() => $('toast').classList.remove('show'), 5000)
}

// ---------------------------------------------------------------- camera and microphone

// A silent microphone and a black picture stand in when yours are off, so that turning
// them on later only swaps a track and never needs a new call.
const audio = new AudioContext()
const silence = audio.createMediaStreamDestination().stream.getAudioTracks()[0]
const black = (() => {
  const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 180 })
  canvas.getContext('2d').fillRect(0, 0, 320, 180)
  return canvas.captureStream(1).getVideoTracks()[0]
})()
const outgoing = new MediaStream([silence, black])

// Only when it changes: replacing an icon while the mouse button is down loses the click.
const setIcon = (button, name) => {
  const use = button.querySelector('use')
  if (use.getAttribute('href') !== '#i-' + name) use.setAttribute('href', '#i-' + name)
}

async function swap (kind, track) {
  for (const old of outgoing.getTracks()) if (old.kind === kind && old !== track) outgoing.removeTrack(old)
  if (!outgoing.getTracks().includes(track)) outgoing.addTrack(track)
  for (const person of room?.people.values() || []) {
    const sender = person.call?.peerConnection?.getSenders().find(s => s.track?.kind === kind)
    await sender?.replaceTrack(track)
  }
}

async function setMedia (kind, on) {
  const isMic = kind === 'mic'
  const slot = isMic ? 'micTrack' : 'camTrack'
  const label = isMic ? 'microphone' : 'camera'
  if (on) {
    try {
      if (!await native.allow(label)) throw Object.assign(new Error(), { name: 'NotAllowedError' })
      const stream = await navigator.mediaDevices.getUserMedia(isMic
        ? { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }
        : { video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24, max: 30 } } })
      const track = stream.getTracks()[0]
      if (!room) return track.stop()
      media[slot]?.stop()
      media[slot] = track
      track.onended = () => { if (media[slot] === track) { toast(`Your ${label} was disconnected`); setMedia(kind, false) } }
      await swap(track.kind, track)
      if (isMic) room.self.meter = meter(stream)
    } catch (error) {
      const settings = native.platform === 'darwin' ? 'System Settings > Privacy & Security' : 'Settings > Privacy & security'
      toast(error.name === 'NotAllowedError' ? `Allow the ${label} for this app in ${settings}, then try again`
        : error.name === 'NotFoundError' ? `No ${label} found` : `Couldn't start the ${label}: ${error.message}`)
      on = false
    }
  }
  if (!on) {
    await swap(isMic ? 'audio' : 'video', isMic ? silence : black)
    media[slot]?.stop()
    media[slot] = null
    if (isMic && room) room.self.meter = null
  }
  media[kind] = on
  const button = $(kind + '-btn')
  button.classList.toggle('off', !on)
  button.setAttribute('aria-pressed', on)
  button.title = `Turn ${label} ${on ? 'off' : 'on'}`
  setIcon(button, on ? kind : kind + '-off')
  if (room) {
    room.self.mic = media.mic
    room.self.cam = media.cam
    if (media.cam) room.self.video.srcObject = new MediaStream([media.camTrack])
    drawPerson(room.self)
    sendAll(hello())
  }
}

function meter (stream) {
  const analyser = audio.createAnalyser()
  analyser.fftSize = 512
  audio.createMediaStreamSource(stream).connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  return () => {
    analyser.getFloatTimeDomainData(samples)
    return Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length)
  }
}

// ---------------------------------------------------------------- people

function addPerson (id, name, self = false) {
  const tile = document.createElement('div')
  const video = document.createElement('video')
  const avatar = document.createElement('div')
  const who = document.createElement('div')
  tile.className = 'tile' + (self ? ' self' : '')
  avatar.className = 'avatar'
  who.className = 'who'
  video.autoplay = true
  video.playsInline = true
  video.muted = true                               // voices play in their own element, below
  avatar.append(document.createElement('span'))
  tile.append(video, avatar, who)
  $('tiles').append(tile)
  const person = { id, name: text(name, 24) || 'Guest', self, tile, video, sound: new Audio(), avatar, who, mic: false, cam: false, duration: 0, rtt: 0, seen: now(), stats: '' }
  drawPerson(person)
  return person
}

function drawPerson (p) {
  p.tile.classList.toggle('no-cam', !p.cam)
  p.avatar.firstChild.textContent = [...p.name][0].toUpperCase()
  p.who.textContent = p.name + (p.self ? ' (you)' : '') + (p.mic ? '' : ' · muted') + (p.self || p.duration ? '' : ' · no movie open')
  layout()
}

function hello () {
  return { t: 'hello', mic: media.mic, cam: media.cam, duration: room.duration }
}
function sendTo (person, message) { if (person.data?.open) person.data.send(message) }
function sendAll (message) { for (const p of room.people.values()) sendTo(p, message) }
function sayInChat (who, message) {
  const line = document.createElement('div')
  if (who) {
    const b = document.createElement('b')
    b.textContent = who
    line.append(b)
  } else line.className = 'note'
  line.append(message)
  const box = $('messages')
  const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40
  box.append(line)
  while (box.childElementCount > 500) box.firstChild.remove()
  if (atEnd) box.scrollTop = box.scrollHeight
  if (who && $('chat-panel').hidden) {
    $('chat-btn').classList.add('unread')
    toast(`${who}: ${message}`, false)
  }
}

// ---------------------------------------------------------------- the room

const options = data => ({ reliable: true, serialization: 'json', metadata: data })

function enter (code, hosting) {
  const name = text($('name').value.trim(), 24)
  if (!name) { $('name').focus(); return }
  localStorage.setItem('name', name)
  busy(true)
  const settings = { config: { iceServers: ICE } }
  const peer = hosting ? new Peer(PREFIX + code, settings) : new Peer(settings)
  const current = room = {
    code, hosting, peer, name, people: new Map(), waiting: new Map(), duration: 0, hostId: PREFIX + code, entered: false, timers: []
  }
  room.timeout = setTimeout(() => fail(room.self
    ? "The room exists, but your two networks don't allow a direct connection. Try another network, such as a phone hotspot."
    : 'Could not connect. Check your internet connection.'), 25000)

  peer.on('open', id => {
    if (room !== current || current.entered || current.self) return
    room.self = addPerson(id, name, true)
    room.member = new Member({
      id, now, order: o => film.order(o), say: announceAction,
      toHost: m => hosting ? room?.host.receive(id, m) : sendTo(room?.people.get(room.hostId) || {}, m)
    })
    if (hosting) {
      room.host = new Host({ now, broadcast: m => { room?.member.state(m); if (room) sendAll(m) } })
      entered()
    } else connect(room.hostId, 'Host')
  })
  peer.on('connection', data => {
    if (room !== current || !current.entered) return data.close()
    const about = data.metadata || {}
    const refuse = why => { data.on('open', () => { data.send({ t: 'refused', why }); setTimeout(() => data.close(), 1000) }) }
    if (about.protocol !== PROTOCOL) return refuse('You have different versions of the app. Everyone needs the same one.')
    if (hosting && room.people.size >= MAX_PEOPLE - 1) return refuse(`This room is full (${MAX_PEOPLE} people).`)
    if (room.people.has(data.peer)) return data.close()
    attach(data, about.name)
  })
  peer.on('call', call => {
    if (room !== current) return
    const person = room.people.get(call.peer)
    if (person) answer(person, call)
    else room.waiting.set(call.peer, call)          // the call overtook the data connection
  })
  peer.on('disconnected', () => {                   // only the introduction service; calls carry on
    if (room === current) setTimeout(() => { if (room === current && peer.disconnected && !peer.destroyed) peer.reconnect() }, 3000)
  })
  peer.on('error', error => {
    if (room !== current) return
    note('peer error: ' + error.type)
    if (error.type === 'peer-unavailable') { if (!current.entered) fail('No room with that code. Is the person who created it still in the room?') }
    else if (!current.entered) fail('Could not connect: ' + error.message)
  })
}

function connect (id, name) {
  attach(room.peer.connect(id, options({ protocol: PROTOCOL, name: room.name })), name, true)
}

function attach (data, name, calling = false) {
  const current = room
  const person = addPerson(data.peer, name)
  person.data = data
  room.people.set(person.id, person)
  data.on('open', () => {
    if (room !== current) return
    person.seen = now()
    sendTo(person, hello())
    if (calling) answer(person, room.peer.call(person.id, outgoing), true)
    if (room.hosting) {
      const others = [...room.people.values()].filter(p => p !== person && p.data.open).map(p => ({ id: p.id, name: p.name }))
      sendTo(person, { t: 'welcome', name: room.name, others })
    }
    if (!calling) sayInChat(null, person.name + ' joined')
  })
  data.on('data', message => {
    if (room !== current || !message || typeof message !== 'object') return
    person.seen = now()
    receive(person, message)
  })
  data.on('close', () => { if (room === current) removePerson(person) })
  data.on('error', error => note('data error: ' + error.type))
  const call = room.waiting.get(person.id)
  if (call) { room.waiting.delete(person.id); answer(person, call) }
}

function answer (person, call, outgoingCall = false) {
  person.call = call
  if (!outgoingCall) call.answer(outgoing)
  call.on('stream', stream => {
    if (person.video.srcObject === stream) return
    person.video.srcObject = stream
    // A video element stays silent until its first picture, which never comes while the
    // camera is off. So the voice gets a player of its own that has no picture to wait for.
    person.sound.srcObject = new MediaStream(stream.getAudioTracks())
    person.sound.play().catch(error => note('voice: ' + error.message))
    person.meter = meter(stream)
  })
  call.on('error', error => note('call error: ' + error.type))
}

function receive (person, m) {
  const isHost = person.id === room.hostId
  if (m.t === 'hello') {
    person.mic = m.mic === true
    person.cam = m.cam === true
    const duration = Number.isFinite(m.duration) ? m.duration : 0
    if (duration !== person.duration) { person.duration = duration; compare(person) }
    if (!duration) room.host?.closed(person.id)
    drawPerson(person)
  } else if (m.t === 'chat') sayInChat(person.name, text(m.text, 1000))
  else if (m.t === 'ping') sendTo(person, { t: 'pong', at: m.at })
  else if (m.t === 'pong' && Number.isFinite(m.at)) {
    const rtt = now() - m.at
    if (rtt >= 0 && rtt < 10) person.rtt = person.rtt ? person.rtt * 0.8 + rtt * 0.2 : rtt
  } else if (m.t === 'state' && isHost && !room.hosting) room.member.state(m, person.rtt / 2)
  else if ((m.t === 'act' || m.t === 'report') && room.hosting) room.host.receive(person.id, m, person.rtt / 2)
  else if (m.t === 'welcome' && isHost && !room.entered) {
    person.name = text(m.name, 24) || 'Host'
    drawPerson(person)
    entered()
    for (const other of Array.isArray(m.others) ? m.others.slice(0, MAX_PEOPLE - 2) : []) {
      if (typeof other?.id === 'string' && !room.people.has(other.id)) connect(other.id, text(other.name, 24))
    }
  } else if (m.t === 'refused' && isHost && !room.entered) fail(text(m.why, 200))
}

function removePerson (person) {
  if (!room.people.delete(person.id)) return
  person.call?.close()
  person.data.close()
  person.tile.remove()
  layout()
  room.host?.remove(person.id)
  if (person.id === room.hostId) {
    if (!room.entered) return fail('Could not reach that room.')
    leave(`${person.name} hosts this room and has left or lost connection. Join again with the same code once they are back.`)
  } else sayInChat(null, person.name + ' left')
}

function entered () {
  room.entered = true
  clearTimeout(room.timeout)
  busy(false)
  $('lobby').hidden = true
  $('room').hidden = false
  $('messages').textContent = ''
  $('code-text').textContent = room.code
  sayInChat(null, room.hosting ? 'Send your friend the room code, using the button at the top. The room lasts as long as you stay in it.' : 'You joined the room. Open your copy of the movie to start.')
  room.timers.push(
    setInterval(everySecond, 1000),
    setInterval(showSpeaking, 150),
    setInterval(tellStatus, 250),
    setInterval(measure, 2000))
  setMedia('mic', true)
  if (film.loaded) movieLoaded(film.info.duration)
  drawMovie()
  wake()
}

function everySecond () {
  room.member.report()
  room.host?.tick()
  sendAll({ t: 'ping', at: now() })
  for (const person of [...room.people.values()]) {
    if (now() - person.seen > 15) { note(person.name + ' timed out'); removePerson(person) }
    if (!room) return
  }
}

function fail (message) {
  leave(message)
}

function leave (message = '') {
  const old = room
  if (!old) return
  room = null
  clearTimeout(old.timeout)
  old.timers.forEach(clearInterval)
  old.peer.destroy()
  $('tiles').textContent = ''
  setMedia('mic', false)
  setMedia('cam', false)
  busy(false)
  $('room').hidden = true
  showSettings(false)
  $('lobby').hidden = false
  $('lobby-error').textContent = message
  if (film.loaded) film.order({ paused: true, speed: 1 })
  native.windowButtons(true)
  if (message) note(message)
}

function busy (on) {
  $('create').disabled = $('join').disabled = on
  if (on) $('lobby-error').textContent = 'Connecting…'
  else if ($('lobby-error').textContent === 'Connecting…') $('lobby-error').textContent = ''
}

// ---------------------------------------------------------------- the movie

const film = new Movie($('film'), $('subtitles'), { problem: toast })
let dragging = false
let subtitles = -1

function tellStatus () {
  if (!room) return
  room.member.status({ gen: room.member.gen, ...film.status() })
  drawMovie()
}

async function openMovie (opening) {
  try {
    const info = await opening
    if (!info) return
    film.load(info)
    note(`opened ${info.video.codec} ${info.video.width}x${info.video.height}`)
    if (room?.entered) movieLoaded(info.duration)
    // Subtitles on from the start when the sound isn't in this computer's language but they are.
    const mine = tag => tag.slice(0, 2).toLowerCase() === navigator.language.slice(0, 2).toLowerCase()
    const spoken = info.audio[film.audio]?.language || ''
    await chooseSubtitles(spoken && !mine(spoken) ? info.subtitles.findIndex(s => s.readable && mine(s.language)) : -1)
  } catch (error) { toast(plain(error)) }
}
const plain = error => error.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '')

async function chooseSubtitles (n) {
  subtitles = n
  try { await film.setSubtitles(n) } catch (error) { subtitles = -1; toast(plain(error)) }
  drawSettings()
}

// Only for this viewer: friends keep watching, and opening the movie again rejoins them.
function closeMovie () {
  film.close()
  subtitles = -1
  native.closeMovie()
  showSettings(false)
  $('room').classList.remove('collapsed', 'idle')
  room.member.closed()
  room.duration = 0
  sendAll(hello())
  room.host?.closed(room.self.id)
  tellStatus()
  wake()
}

// ---------------------------------------------------------------- settings

function trackLabel (track, i) {
  let language = ''
  try { language = track.language && track.language !== 'und' ? new Intl.DisplayNames([navigator.language], { type: 'language' }).of(track.language) : '' } catch {}
  return text([language, track.title].filter(Boolean).join(' – '), 80) || 'Track ' + (i + 1)
}

function drawSettings () {
  if (!film.loaded) return
  const fill = (select, options, value) => {
    select.replaceChildren(...options.map(([value, label, disabled = false]) => Object.assign(document.createElement('option'), { value, textContent: label, disabled })))
    select.value = value
  }
  const { audio, subtitles: subs } = film.info
  fill($('audio-track'), [...(audio.length ? audio.map((t, i) => [i, trackLabel(t, i)]) : [['none', 'No sound']]), ['file', 'Open Audio File…']], audio.length ? film.audio : 'none')
  fill($('subtitle-track'), [[-1, 'Off'], ...subs.map((t, i) => [i, trackLabel(t, i) + (t.readable ? '' : ' (picture subtitles, not supported)'), !t.readable]), ['file', 'Open Subtitle File…']], subtitles)
  const delay = s => (s > 0 ? '+' : s < 0 ? '−' : '') + Math.abs(s).toFixed(1) + ' s'
  $('audio-delay').querySelector('output').textContent = delay(film.audioDelay)
  $('subtitle-delay').querySelector('output').textContent = delay(film.subtitleDelay)
}

function showSettings (show) {
  $('settings').hidden = !show
  $('settings-btn').setAttribute('aria-expanded', show)
  if (!show) return
  drawSettings()
  const stage = $('stage').getBoundingClientRect()
  const gear = $('settings-btn').getBoundingClientRect()
  $('settings').style.left = Math.max(12, Math.min(stage.width - 312, gear.left + gear.width / 2 - stage.left - 150)) + 'px'
}

$('audio-track').onchange = async () => {
  try {
    if ($('audio-track').value === 'file') {
      const info = await native.chooseAudio()
      if (info) { film.info.audio = info.audio; film.setAudio(info.audio.length - 1, 0) }
    } else film.setAudio(Number($('audio-track').value))
  } catch (error) { toast(plain(error)) }
  drawSettings()
}
$('subtitle-track').onchange = async () => {
  if ($('subtitle-track').value !== 'file') return chooseSubtitles(Number($('subtitle-track').value))
  const info = await native.chooseSubtitles()
  if (!info) return drawSettings()
  film.info.subtitles = info.subtitles
  await chooseSubtitles(info.subtitles.length - 1)
}
const step = (value, button) => Math.max(-30, Math.min(30, Math.round((value + Number(button.dataset.by)) * 10) / 10))
for (const button of document.querySelectorAll('#audio-delay button')) {
  button.onclick = () => {
    film.audioDelay = step(film.audioDelay, button)
    drawSettings()
    clearTimeout(step.timer)                    // wait for the last of several quick clicks
    step.timer = setTimeout(() => { if (film.loaded && film.info.audio.length) film.setAudio(film.audio) }, 400)
  }
}
for (const button of document.querySelectorAll('#subtitle-delay button')) {
  button.onclick = () => { film.setSubtitleDelay(step(film.subtitleDelay, button)); drawSettings() }
}
const setSubtitleSize = size => { $('subtitle-size').value = size; $('subtitles').style.setProperty('--subtitle-size', $('subtitle-size').value || 1); localStorage.setItem('subtitle-size', size) }
$('subtitle-size').onchange = () => setSubtitleSize($('subtitle-size').value)
setSubtitleSize(localStorage.getItem('subtitle-size') || '1')
$('faces').value = localStorage.getItem('faces') || 'auto'
$('faces').onchange = () => { localStorage.setItem('faces', $('faces').value); layout() }
$('speed').onchange = () => { room.member.act({ speed: Number($('speed').value) }); $('speed').blur(); drawMovie() }
addEventListener('pointerdown', event => {
  if (!$('settings').hidden && !event.target.closest('#settings, #settings-btn')) showSettings(false)
})

function movieLoaded (duration) {
  const changed = room.lastDuration && Math.abs(room.lastDuration - duration) > 1
  const shared = [...room.people.values()].some(p => Math.abs(p.duration - duration) <= 2)
  room.duration = room.lastDuration = duration
  room.member.loaded(duration, Boolean(changed && !shared))
  sendAll(hello())
  for (const person of room.people.values()) compare(person)
}

function compare (person) {
  if (person.duration && room.duration && Math.abs(person.duration - room.duration) > 2) {
    const difference = clock(Math.abs(person.duration - room.duration))
    sayInChat(null, `${person.name}'s movie is ${difference} ${person.duration > room.duration ? 'longer' : 'shorter'} than yours. You may have different versions.`)
  }
}

function announceAction (state) {
  const who = room?.people.get(state.by)?.name || 'Someone'
  sayInChat(null, state.respeed ? `${who} changed the speed to ${state.speed}×` : state.seek ? `${who} jumped to ${clock(state.pos)}` : `${who} ${state.paused ? 'paused' : 'pressed play'} at ${clock(state.pos)}`)
}

function drawMovie () {
  if (!room?.member) return
  const p = room.member.player
  const at = dragging ? Number($('seek').value) : film.loaded ? room.member.position() : 0
  const length = film.info?.duration || 0
  $('room').classList.toggle('has-movie', film.loaded)
  setIcon($('play-btn'), p.paused ? 'play' : 'pause')
  $('play-btn').setAttribute('aria-label', p.paused ? 'Play' : 'Pause')
  $('play-btn').title = (p.paused ? 'Play' : 'Pause') + ' for everyone (Space)'
  $('spinner').hidden = !film.loaded || !film.status().moving || film.status().eof
  $('length').textContent = clock(length)
  $('time').textContent = clock(at)
  $('seek').max = Math.max(1, length)
  if (!dragging) $('seek').value = at
  $('seek').setAttribute('aria-valuetext', clock(at))
  $('seek').style.setProperty('--done', (length ? at / length * 100 : 0) + '%')
  if (document.activeElement !== $('speed')) $('speed').value = room.member.room?.speed ?? 1
  if (drawMovie.loaded !== film.loaded) { drawMovie.loaded = film.loaded; layout() }
}

// ---------------------------------------------------------------- layout

// The movie gets the largest rectangle possible. Faces go wherever they cost it the least: in the
// letterbox space above it, or in a column beside it.
function layout () {
  if (!room?.self) return
  const { clientWidth: W, clientHeight: H } = $('stage')
  const hasMovie = film.loaded
  const people = [room.self, ...room.people.values()]
  const showFaces = $('people-btn').getAttribute('aria-pressed') === 'true'
  const shown = hasMovie ? (showFaces ? people.filter(p => p.cam) : []) : people
  for (const p of people) p.tile.hidden = !shown.includes(p)
  const tiles = $('tiles')
  const place = (element, x, y, w, h) => Object.assign(element.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' })
  const size = width => { for (const p of shown) Object.assign(p.tile.style, { width: Math.floor(width) + 'px', height: Math.floor(width * 9 / 16) + 'px' }) }
  $('screen').hidden = !hasMovie
  tiles.className = ''
  const n = shown.length
  if (!hasMovie) {
    tiles.className = 'grid'
    place(tiles, 16, 48, W - 32, H - 130)
    let best = 0
    for (let columns = 1; columns <= n; columns++) {
      const rows = Math.ceil(n / columns)
      best = Math.max(best, Math.min((W - 32 - 12 * (columns - 1)) / columns, ((H - 130 - 12 * (rows - 1)) / rows) * 16 / 9))
    }
    return size(best - 1)
  }
  if (!n) return place($('screen'), 0, 0, W, H)
  const ratio = film.info.video.width / film.info.video.height || 16 / 9
  const row = Math.min(Math.max(H - W / ratio, 96), 200, (W / n) * 9 / 16)
  const column = Math.min(Math.max(W - H * ratio, 150), 320, (H / n) * 16 / 9)
  const area = (w, h) => Math.min(w, h * ratio)
  const side = $('faces').value
  if (side === 'top' || (side !== 'right' && area(W, H - row) >= area(W - column, H))) {
    place($('screen'), 0, row, W, H - row)
    place(tiles, 0, 0, W, row)
    size((row - 8) * 16 / 9)
  } else {
    tiles.className = 'column'
    place($('screen'), 0, 0, W - column, H)
    place(tiles, W - column, 0, column, H)
    size(column - 8)
  }
}
new ResizeObserver(layout).observe($('stage'))

// Controls fade while the movie plays and the pointer rests.
function wake () {
  const idle = $('room').classList.contains('idle')
  $('room').classList.remove('idle')
  if (idle) native.windowButtons(true)
  clearTimeout(wake.timer)
  wake.timer = setTimeout(() => {
    if (!room || !film.loaded || film.want || dragging || document.querySelector('#bar :focus-visible, #bar:hover, #settings:not([hidden])')) return
    $('room').classList.add('idle')
    native.windowButtons(false)
  }, 2500)
}
for (const name of ['pointermove', 'pointerdown', 'keydown']) addEventListener(name, wake)

function showSpeaking () {
  const quiet = []
  for (const p of [room.self, ...room.people.values()]) {
    const on = p.mic && (p.meter?.() || 0) > 0.02
    p.tile.classList.toggle('speaking', on)
    if (on && p.tile.hidden && !p.self) quiet.push(p.name)
  }
  const names = quiet.join('\n')
  if (names === showSpeaking.last) return
  showSpeaking.last = names
  $('speaking').replaceChildren(...quiet.map(name => Object.assign(document.createElement('span'), { textContent: name })))
}

// ---------------------------------------------------------------- connection quality and report

async function measure () {
  const current = room
  for (const person of room.people.values()) {
    const pc = person.call?.peerConnection
    if (!pc) continue
    const stats = [...(await pc.getStats()).values()]
    if (room !== current) return
    const byId = id => stats.find(s => s.id === id)
    const pair = byId(stats.find(s => s.type === 'transport')?.selectedCandidatePairId)
    const video = stats.find(s => s.type === 'inbound-rtp' && s.kind === 'video')
    const sound = stats.find(s => s.type === 'inbound-rtp' && s.kind === 'audio')
    person.route = !pair ? pc.connectionState : [byId(pair.localCandidateId), byId(pair.remoteCandidateId)].some(c => c?.candidateType === 'relay') ? 'relayed' : 'direct'
    person.stats = `call ${pc.connectionState}, ${person.route}, round trip ${Math.round(person.rtt * 1000)} ms, ` +
      `video ${video?.frameWidth || 0}x${video?.frameHeight || 0} at ${video?.framesPerSecond || 0} fps, ` +
      `audio packets ${sound?.packetsReceived || 0} (${sound?.packetsLost || 0} lost)`
  }
  const people = [...room.people.values()]
  $('link').textContent = people.length
    ? people.map(p => `${p.name}: ${p.route || 'connecting'}, ${Math.round(p.rtt * 1000)} ms`).join('  ·  ')
    : 'Waiting for someone to join'
}

async function report () {
  const about = await native.about()
  const m = room.member
  const lines = [
    `Watch Together ${about.app} on ${about.system} (${about.cpu})`,
    `Movie: ${film.loaded ? `${film.info.video.codec} ${film.info.video.width}x${film.info.video.height}, ${film.encode ? 'converted' : 'original quality'}, ${film.type}, dropped frames ${film.video.getVideoPlaybackQuality().droppedVideoFrames}` : 'not open'}`,
    `Role: ${room.hosting ? 'host' : 'guest'}. Mic ${media.mic ? 'on' : 'off'}, camera ${media.cam ? 'on' : 'off'}. Distance from room: ${film.loaded ? (m.position() - m.clock()).toFixed(2) + ' s' : 'n/a'}`,
    ...[...room.people.values()].map((p, i) => `Friend ${i + 1}: ${p.stats || 'no call'}`),
    'Recent events:', ...log.slice(-20)
  ]
  await native.copy(lines.join('\n'))
  toast('Test report copied. Paste it into a message.')
}

// ---------------------------------------------------------------- buttons

function newCode () {
  const words = []
  while (words.length < 3) {
    const n = crypto.getRandomValues(new Uint16Array(1))[0]
    if (n < 65536 - 65536 % WORDS.length) words.push(WORDS[n % WORDS.length])      // every word equally likely
  }
  return words.join('-')
}
function join () {
  const words = $('code').value.toLowerCase().split(/[^a-z]+/).filter(Boolean)     // spaces, commas or dashes all work
  const unknown = words.find(word => !WORDS.includes(word))
  if (words.length !== 3) $('lobby-error').textContent = 'A room code is three words, like ' + newCode() + '.'
  else if (unknown) $('lobby-error').textContent = `“${unknown}” isn't a room code word. Check the spelling.`
  else enter(words.join('-'), false)
}

$('name').value = localStorage.getItem('name') || ''
native.about().then(about => { $('version').textContent = 'Version ' + about.app })
$('start').onsubmit = event => { event.preventDefault(); if ($('code').value.trim()) join(); else enter(newCode(), true) }
$('create').onclick = event => { event.preventDefault(); enter(newCode(), true) }
$('join').onclick = join
const playPause = () => { room.member.act({ paused: !room.member.player.paused }); drawMovie(); wake() }
const jump = by => { room.member.act({ pos: room.member.position() + by }); drawMovie(); wake() }
const commands = {
  open: () => openMovie(native.choose()),
  close: () => film.loaded && closeMovie(),
  play: () => film.loaded && playPause(),
  back: () => film.loaded && jump(-10),
  forward: () => film.loaded && jump(10),
  settings: () => film.loaded && showSettings($('settings').hidden),
  mic: () => setMedia('mic', !media.mic),
  cam: () => setMedia('cam', !media.cam),
  people () {
    $('people-btn').setAttribute('aria-pressed', $('people-btn').getAttribute('aria-pressed') !== 'true')
    layout()
  },
  chat () {
    const show = $('chat-panel').hidden
    $('chat-panel').hidden = !show
    $('chat-btn').classList.remove('unread')
    $('chat-btn').setAttribute('aria-pressed', show)
    if (show) { $('messages').scrollTop = $('messages').scrollHeight; $('chat-input').focus() }
  },
  full: () => native.fullScreen(),
  collapse: () => { showSettings(false); $('room').classList.toggle('collapsed', film.loaded && !$('room').classList.contains('collapsed')); wake() },
  leave: () => leave(),
  report,
  async code () { await native.copy(room.code); toast('Room code copied. Send it to your friend.') }
}
const perform = name => { if (room?.entered) commands[name]?.() }
native.onMenu(perform)
for (const name of ['open', 'close', 'play', 'back', 'forward', 'settings', 'mic', 'cam', 'people', 'chat', 'full', 'leave', 'collapse']) $(name + '-btn').onclick = () => perform(name)
$('expand-btn').onclick = () => perform('collapse')
$('copy-code').onclick = () => perform('code')
$('film').ondblclick = () => perform('full')
addEventListener('keydown', event => {
  if (!room?.entered || event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key === 'Escape') { if ($('settings').hidden) native.fullScreen(false); else { showSettings(false); $('settings-btn').focus() } return }
  if (event.target.matches('input, select') || (event.key === ' ' && event.target.matches('button:focus-visible'))) return
  const name = { ' ': 'play', ArrowLeft: 'back', ArrowRight: 'forward', f: 'full', m: 'mic', h: 'collapse' }[event.key]
  if (name) { event.preventDefault(); if (!event.repeat || name === 'back' || name === 'forward') perform(name) }
})
for (const [action, paused] of [['play', false], ['pause', true]]) {
  navigator.mediaSession.setActionHandler(action, () => { if (room?.entered && film.loaded) room.member.act({ paused }) })
}
$('chat-form').onsubmit = event => {
  event.preventDefault()
  const message = text($('chat-input').value.trim(), 1000)
  if (!message) return
  sendAll({ t: 'chat', text: message })
  sayInChat(room.name, message)
  $('chat-input').value = ''
}
$('seek').oninput = () => { dragging = true; drawMovie() }
$('seek').onchange = () => { dragging = false; room.member.act({ pos: Number($('seek').value) }); drawMovie(); $('seek').blur() }
const setVolume = value => { film.video.volume = value; $('volume').value = value; $('volume').style.setProperty('--done', value * 100 + '%'); localStorage.setItem('volume', value) }
$('volume').oninput = () => setVolume(Number($('volume').value))
setVolume(Math.min(1, Math.max(0, Number(localStorage.getItem('volume') ?? 1))))
document.body.classList.add(native.platform === 'darwin' ? 'mac' : 'windows')
addEventListener('dragover', event => event.preventDefault())
addEventListener('drop', event => {
  event.preventDefault()
  const file = event.dataTransfer.files[0]
  if (file && room?.entered) openMovie(native.openDropped(file))
})
