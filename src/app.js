const $ = id => document.getElementById(id)
const { Host, Member } = globalThis.Sync
const { Movie } = globalThis.Movies
const PROTOCOL = 3
const PREFIX = 'watch-together-'
const MAX_PEOPLE = 4
const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }]
native.relays().then(relays => ICE.push(...relays))
const now = () => performance.now() / 1000
const JOIN = 45            // seconds a new connection may take: relays and busy networks are slow to start
const SILENT = 15          // seconds without a word before a connection counts as lost
const GIVE_UP = 180        // seconds to keep trying to get back to the host
const text = (value, max) => (typeof value === 'string' ? value : '').replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, max)
const clock = s => {
  s = Math.max(0, Math.floor(s || 0))
  const m = String(Math.floor(s / 60) % 60)
  return (s >= 3600 ? Math.floor(s / 3600) + ':' + m.padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0')
}

let room = null            // everything that lasts as long as one visit to a room
const log = []             // recent events, for the test report
const media = { mic: false, cam: false, micTrack: null, camTrack: null, wanted: { mic: false, cam: false }, turn: { mic: 0, cam: 0 } }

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
    await sender?.replaceTrack(outgoing.getTracks().find(t => t.kind === kind))       // it may have changed again meanwhile
  }
}

// Cameras differ in what they offer, and Safari's engine turns some wishes down outright instead of
// coming close. So each request asks for less than the one before it.
async function openCamera () {
  const wishes = [{ width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 } }, { width: { ideal: 640 }, height: { ideal: 480 } }, true]
  for (const [i, video] of wishes.entries()) {
    try { return await navigator.mediaDevices.getUserMedia({ video }) } catch (error) {
      if (error.name === 'NotAllowedError' || error.name === 'NotFoundError' || i === wishes.length - 1) throw error
      note(`camera turned down request ${i + 1}: ${error.name} ${error.constraint || ''} ${error.message}`)
    }
  }
}

async function setMedia (kind, on) {
  const isMic = kind === 'mic'
  const slot = isMic ? 'micTrack' : 'camTrack'
  const label = isMic ? 'microphone' : 'camera'
  const current = room
  const turn = ++media.turn[kind]
  const outdated = () => room !== current || media.turn[kind] !== turn       // left the room or clicked again while the device was starting
  media.wanted[kind] = on
  if (on) {
    try {
      if (!await native.allow(label)) throw Object.assign(new Error(), { name: 'NotAllowedError' })
      const stream = isMic
        ? await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
        : await openCamera()
      const track = stream.getTracks()[0]
      if (!room || outdated()) return track.stop()
      media[slot]?.stop()
      media[slot] = track
      track.onended = () => { if (media[slot] === track) { toast(`Your ${label} was disconnected`); setMedia(kind, false) } }
      await swap(track.kind, track)
      if (outdated()) return
      if (isMic) { room.self.meter?.stop(); room.self.meter = meter(stream) }
    } catch (error) {
      if (outdated()) return
      const settings = native.platform === 'darwin' ? 'System Settings > Privacy & Security' : 'Settings > Privacy & security'
      toast(error.name === 'NotAllowedError' ? `Allow the ${label} for this app in ${settings}, then try again`
        : error.name === 'NotFoundError' ? `No ${label} found` : `Couldn't start the ${label}: ${error.message}`)
      on = media.wanted[kind] = false
    }
  }
  if (!on) {
    media[slot]?.stop()
    media[slot] = null
    if (isMic && room?.self) { room.self.meter?.stop(); room.self.meter = null }
    await swap(isMic ? 'audio' : 'video', isMic ? silence : black)
    if (media.turn[kind] !== turn) return
  }
  media[kind] = on
  const button = $(kind + '-btn')
  button.classList.toggle('off', !on)
  button.setAttribute('aria-pressed', on)
  button.title = `Turn ${label} ${on ? 'off' : 'on'}`
  setIcon(button, on ? kind : kind + '-off')
  if (room?.self) {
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
  const source = audio.createMediaStreamSource(stream)
  source.connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  const loudness = () => {
    analyser.getFloatTimeDomainData(samples)
    return Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length)
  }
  loudness.stop = () => source.disconnect()
  return loudness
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
  audio.resume()
  busy(true)
  const settings = { config: { iceServers: ICE } }
  const peer = hosting ? new Peer(PREFIX + code, settings) : new Peer(settings)
  const current = room = {
    code, hosting, peer, name, people: new Map(), waiting: new Map(), missing: new Map(), unsent: [], duration: 0, hostId: PREFIX + code, entered: false, timers: []
  }
  room.timeout = setTimeout(() => fail(room.self
    ? "The room exists, but your two networks don't allow a direct connection. Try another network, such as a phone hotspot."
    : 'Could not connect. Check your internet connection.'), JOIN * 1000)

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
    if (room.people.has(data.peer)) removePerson(room.people.get(data.peer), '')      // back before we noticed they were gone
    const stuck = [...room.people.values()].find(p => !p.opened && now() - p.seen > SILENT)
    if (hosting && stuck && room.people.size >= MAX_PEOPLE - 1) removePerson(stuck, '')     // a try that came to nothing shouldn't keep a seat
    if (hosting && room.people.size >= MAX_PEOPLE - 1) return refuse(`This room is full (${MAX_PEOPLE} people).`)
    attach(data, about.name, false, room.missing.has(data.peer))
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
    if (error.type === 'peer-unavailable') {
      if (!current.entered) return fail('No room with that code. Is the person who created it still in the room?')
      const person = [...current.people.values()].find(p => !p.opened && String(error.message).includes(p.id))
      if (current.missing.has(person?.id)) current.missing.get(person.id).next = now() + 20
      if (person) removePerson(person, '')           // no answer there yet, so this try is over; the next one comes soon
    }
    else if (!current.entered) leave('Could not connect: ' + error.message, 'could not connect')
  })
}

function connect (id, name, again = false) {
  attach(room.peer.connect(id, options({ protocol: PROTOCOL, name: room.name })), name, true, again)
}

function attach (data, name, calling = false, again = false) {
  const current = room
  const person = addPerson(data.peer, name)
  Object.assign(person, { data, calling, again })
  room.people.set(person.id, person)
  const inUse = () => room === current && room.people.get(person.id) === person
  data.on('open', () => {
    if (!inUse()) return
    person.seen = now()
    person.opened = true
    sendTo(person, hello())
    callAgain(person)
    if (room.hosting) {
      const others = [...room.people.values()].filter(p => p !== person && p.data.open).map(p => ({ id: p.id, name: p.name }))
      sendTo(person, { t: 'welcome', name: room.name, others })
    }
    if (room.missing.delete(person.id)) sayInChat(null, person.name + ' is back')
    else if (!calling) sayInChat(null, person.name + ' joined')
    layout()
  })
  data.on('data', message => {
    if (!inUse() || !message || typeof message !== 'object') return
    person.seen = now()
    receive(person, message)
  })
  data.on('close', () => { if (inUse()) removePerson(person) })
  data.on('error', error => note('data error: ' + error.type))
  const call = room.waiting.get(person.id)
  if (call) { room.waiting.delete(person.id); answer(person, call) }
}

// Voice and picture have a connection of their own, which can fail while the other one lives on. Whoever called first calls again.
function callAgain (person) {
  if (room.people.get(person.id) !== person || !person.calling || !person.opened || room.peer.disconnected || room.peer.destroyed) return
  const waited = now() - (person.called ?? -Infinity)
  const state = person.call?.peerConnection?.connectionState
  if (['new', 'connecting'].includes(state) ? waited < JOIN : state && state !== 'failed' && state !== 'closed') return
  if (waited < 5) return
  if (person.called) note('calling again')
  person.called = now()
  answer(person, room.peer.call(person.id, outgoing), true)
}

function answer (person, call, outgoingCall = false) {
  if (person.call && person.call !== call) person.call.close()
  person.call = call
  if (!outgoingCall) call.answer(outgoing)
  call.on('stream', stream => {
    if (person.call !== call || person.video.srcObject === stream) return
    person.video.srcObject = stream
    // A video element stays silent until its first picture, which never comes while the
    // camera is off. So the voice gets a player of its own that has no picture to wait for.
    person.sound.srcObject = new MediaStream(stream.getAudioTracks())
    person.sound.play().catch(error => note('voice: ' + error.message))
    person.meter?.stop()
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
  else if (m.t === 'bye') removePerson(person, ' left', true)
  else if (m.t === 'welcome' && isHost && (!room.entered || room.lost)) {
    person.name = text(m.name, 24) || 'Host'
    drawPerson(person)
    if (room.lost) returned()
    else entered()
    for (const other of Array.isArray(m.others) ? m.others.slice(0, MAX_PEOPLE - 2) : []) {
      if (typeof other?.id === 'string' && !room.people.has(other.id)) connect(other.id, text(other.name, 24))
    }
  } else if (m.t === 'refused' && isHost && (!room.entered || room.lost)) leave(text(m.why, 200), 'the host turned us away')
}

// `gone` means they said goodbye, so there is no point in waiting for them.
function removePerson (person, how = person.opened ? ' lost connection' : ' could not connect', gone = false) {
  if (!room.people.delete(person.id)) return
  person.call?.close()
  person.data.close()
  person.sound.srcObject = null
  person.meter?.stop()
  person.tile.remove()
  layout()
  room.host?.remove(person.id)
  if (person.id === room.hostId) {
    if (!room.entered) return fail('Could not reach that room.')
    if (gone) return leave(`${person.name} has left, so this room is closed. Ask them for a new room code.`, 'the host left')
    lose(person)
  } else if (gone) { room.missing.delete(person.id); sayInChat(null, person.name + how) }
  else if (how && !room.missing.has(person.id)) {
    sayInChat(null, person.name + how)
    if (!room.hosting) room.missing.set(person.id, { name: person.name, since: now(), next: 0 })
  }
}

// Two guests who lost each other keep trying while both are still in the room. One side does the calling, or they'd cross.
function findMissing () {
  for (const [id, friend] of room.missing) {
    if (now() - friend.since > GIVE_UP) room.missing.delete(id)
    else if (room.self.id < id && now() >= friend.next && !room.people.has(id) && !room.peer.disconnected) {
      friend.next = now() + 4
      connect(id, friend.name, true)
    }
  }
}

// The host went quiet: stay in the room, keep the movie as it is, and keep knocking.
function lose (host) {
  const current = room
  if (!room.lost) {
    room.lost = { name: host.name, since: now(), tries: 0 }
    sayInChat(null, `Lost the connection to ${host.name}. Reconnecting…`)
    note('reconnecting')
  }
  $('link').textContent = 'Reconnecting…'
  if (now() - room.lost.since > GIVE_UP) return leave(`Couldn't get back to ${host.name}'s room. They may have quit, or one of you is offline. If they are still in the room, the same code works.`, 'gave up reconnecting')
  clearTimeout(room.knock)
  room.knock = setTimeout(() => {
    if (room !== current || !room.lost || room.people.has(room.hostId)) return
    if (room.peer.disconnected && !room.peer.destroyed) { room.peer.reconnect(); return lose(host) }
    room.lost.tries++
    connect(room.hostId, host.name)
  }, 2000)
}

function returned () {
  note(`reconnected after ${Math.round(now() - room.lost.since)} s`)
  room.lost = null
  sayInChat(null, 'Reconnected.')
  for (const message of room.unsent.splice(0)) sendTo(room.people.get(room.hostId), { t: 'chat', text: message })
  room.member.rejoin()
  if (room.duration) sendAll(hello())
}

function entered () {
  room.entered = true
  native.awake(true)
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
    if (now() - person.seen > (person.opened ? SILENT : room.lost?.tries === 1 && person.id === room.hostId ? 20 : JOIN)) { note('a friend timed out'); removePerson(person) }
    if (!room) return
    callAgain(person)
  }
  if (!room.hosting) findMissing()
}

function fail (message) {
  leave(message)
}

// `logged` stands in for a message that names someone: test reports are for sharing.
function leave (message = '', logged = message) {
  const old = room
  if (!old) return
  for (const p of old.people.values()) sendTo(p, { t: 'bye' })
  room = null
  clearTimeout(old.knock)
  clearTimeout(old.timeout)
  old.timers.forEach(clearInterval)
  setTimeout(() => old.peer.destroy(), 300)        // long enough for the goodbye to go out
  for (const p of old.people.values()) { p.sound.srcObject = null; p.meter?.stop() }
  old.self?.meter?.stop()
  $('tiles').textContent = ''
  setMedia('mic', false)
  setMedia('cam', false)
  busy(false)
  $('room').hidden = true
  document.body.classList.remove('see-through')
  showPicture()
  showSettings(false)
  $('lobby').hidden = false
  $('lobby-error').textContent = message
  if (film.loaded) film.order({ paused: true, speed: 1 })
  native.windowButtons(true)
  native.awake(false)
  if (logged) note(logged)
}

function busy (on) {
  $('create').disabled = $('join').disabled = on
  if (on) $('lobby-error').textContent = 'Connecting…'
  else if ($('lobby-error').textContent === 'Connecting…') $('lobby-error').textContent = ''
}

// ---------------------------------------------------------------- the movie

native.closeMovie()          // after a reload the player may still be playing the last one
const film = new Movie({ native, now, shape: () => layout(), problem (why) { toast(why); if (room?.entered) closeMovie(); else film.close() } })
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
    chooseSubtitles(spoken && !mine(spoken) ? info.subtitles.findIndex(s => mine(s.language)) : -1)
  } catch (error) { toast(plain(error)) }
}
const plain = error => error.message

function chooseSubtitles (n) {
  subtitles = n
  film.setSubtitles(n)
  drawSettings()
}

// Only for this viewer: friends keep watching, and opening the movie again rejoins them.
function closeMovie () {
  film.close()
  subtitles = -1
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
  fill($('subtitle-track'), [[-1, 'Off'], ...subs.map((t, i) => [i, trackLabel(t, i)]), ['file', 'Open Subtitle File…']], subtitles)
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
      if (info) { film.info.audio.push(info); film.setAudio(film.info.audio.length - 1, 0) }
    } else film.setAudio(Number($('audio-track').value))
  } catch (error) { toast(plain(error)) }
  drawSettings()
}
$('subtitle-track').onchange = async () => {
  if ($('subtitle-track').value !== 'file') return chooseSubtitles(Number($('subtitle-track').value))
  try {
    const info = await native.chooseSubtitles()
    if (!info) return drawSettings()
    film.info.subtitles.push(info)
    chooseSubtitles(film.info.subtitles.length - 1)
  } catch (error) { toast(plain(error)); drawSettings() }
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
const setSubtitleSize = size => { $('subtitle-size').value = size; native.tune('sub-scale', $('subtitle-size').value || 1); localStorage.setItem('subtitle-size', size) }
$('subtitle-size').onchange = () => setSubtitleSize($('subtitle-size').value)
setSubtitleSize(localStorage.getItem('subtitle-size') || '1')
$('faces').value = localStorage.getItem('faces') || 'auto'
const setFaces = side => { $('faces').value = side; localStorage.setItem('faces', side); layout() }
$('faces').onchange = () => setFaces($('faces').value)
$('speed').onchange = () => { room.member.act({ speed: Number($('speed').value) }); $('speed').blur(); drawMovie() }
addEventListener('pointerdown', event => {
  if (!$('settings').hidden && !event.target.closest('#settings, #settings-btn')) showSettings(false)
})

function movieLoaded (duration) {
  // A different movie starts the room from the beginning, but not when one person opens a wrong file halfway through.
  const changed = room.lastDuration && Math.abs(room.lastDuration - duration) > 1 &&
    (room.member.clock() > room.lastDuration * 0.9 || ![...room.people.values()].some(p => p.duration))
  const shared = [...room.people.values()].some(p => Math.abs(p.duration - duration) <= 2)
  room.duration = duration
  const fresh = Boolean(changed && !shared)
  if (fresh || shared || !room.lastDuration) room.lastDuration = duration          // what the room is watching
  room.member.loaded(duration, fresh)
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
  document.body.classList.toggle('see-through', film.loaded)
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
  const everyone = [room.self, ...room.people.values()]
  const people = everyone.filter(p => p.opened || !p.again)          // no flashing tiles while trying to get someone back
  const showFaces = $('people-btn').getAttribute('aria-pressed') === 'true'
  const shown = hasMovie ? (showFaces ? people.filter(p => p.cam) : []) : people
  for (const p of everyone) p.tile.hidden = !shown.includes(p)
  const tiles = $('tiles')
  const place = (element, x, y, w, h) => Object.assign(element.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' })
  const size = width => { for (const p of shown) Object.assign(p.tile.style, { width: Math.floor(width) + 'px', height: Math.floor(width * 9 / 16) + 'px' }) }
  $('screen').hidden = !hasMovie
  $('divider').hidden = true
  requestAnimationFrame(showPicture)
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
  const side = $('faces').value
  const own = side === 'auto' ? {} : faceSize                        // sizes chosen by dragging count for Top and Right only
  const row = Math.min(own.row ? Math.min(Math.max(own.row, 72), H * 0.45) : Math.min(Math.max(H - W / ratio, 96), 200), (W / n) * 9 / 16)
  const column = Math.min(own.column ? Math.min(Math.max(own.column, 110), W * 0.45) : Math.min(Math.max(W - H * ratio, 150), 320), (H / n) * 16 / 9)
  const area = (w, h) => Math.min(w, h * ratio)
  if (side === 'top' || (side !== 'right' && area(W, H - row) >= area(W - column, H))) {
    place($('screen'), 0, row, W, H - row)
    place(tiles, 0, 0, W, row)
    size((row - 8) * 16 / 9)
    $('divider').className = 'across'
    place($('divider'), 0, row - 5, W, 10)
  } else {
    tiles.className = 'column'
    place($('screen'), 0, 0, W - column, H)
    place(tiles, W - column, 0, column, H)
    size(column - 8)
    $('divider').className = 'down'
    place($('divider'), W - column - 5, 0, 10, H)
  }
  $('divider').hidden = false
}

// The picture is drawn by mpv underneath the page, so it has to be told where the hole is, and how far
// to lift the subtitles out from behind the controls.
function showPicture () {
  const show = Boolean(room?.entered && film.loaded && !$('screen').hidden)
  const box = $('screen').getBoundingClientRect()
  const key = [show, box.x, box.y, box.width, box.height, devicePixelRatio].join()
  if (key !== showPicture.last) { showPicture.last = key; native.place(box, show) }
  if (!show) return
  const controls = !$('room').classList.contains('idle') && !$('room').classList.contains('collapsed')
  const lift = controls ? Math.max(0, box.bottom - $('bar').offsetTop - $('stage').getBoundingClientRect().top + 4) / box.height * 100 : 0
  const position = Math.round(100 - lift)
  if (position !== showPicture.position) { showPicture.position = position; native.tune('sub-pos', position) }
}

// Dragging the line between the faces and the movie sizes the faces, which settles the side they are on too.
// Choosing Automatic, or a double-click on the line, hands both back to the app.
const faceSize = (() => { try { return { row: 0, column: 0, ...JSON.parse(localStorage.getItem('face-size')) } } catch { return { row: 0, column: 0 } } })()
const keepFaceSize = () => { localStorage.setItem('face-size', JSON.stringify(faceSize)); layout() }
$('divider').onpointerdown = event => { $('divider').setPointerCapture(event.pointerId); event.preventDefault() }
$('divider').onpointermove = event => {
  if (!$('divider').hasPointerCapture(event.pointerId)) return
  const stage = $('stage').getBoundingClientRect()
  if ($('faces').value === 'auto') setFaces($('divider').className === 'across' ? 'top' : 'right')
  if ($('divider').className === 'across') faceSize.row = Math.round(event.clientY - stage.top)
  else faceSize.column = Math.round(stage.right - event.clientX)
  layout()
}
$('divider').onpointerup = keepFaceSize
$('divider').ondblclick = () => { faceSize[$('divider').className === 'across' ? 'row' : 'column'] = 0; keepFaceSize(); setFaces('auto') }
new ResizeObserver(layout).observe($('stage'))
// Moving to a screen with another scale leaves the page's own sizes as they were.
const watchScale = () => matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => { showPicture(); watchScale() }, { once: true })
watchScale()

// Controls fade while the movie plays and the pointer rests.
function wake () {
  const idle = $('room').classList.contains('idle')
  $('room').classList.remove('idle')
  if (idle) native.windowButtons(true)
  requestAnimationFrame(showPicture)
  clearTimeout(wake.timer)
  wake.timer = setTimeout(() => {
    if (!room || !film.loaded || film.want || dragging || document.querySelector('#bar :focus-visible, #bar:hover, #settings:not([hidden])')) return
    $('room').classList.add('idle')
    showPicture()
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
  if (room.lost) return
  for (const person of room.people.values()) {
    const pc = person.call?.peerConnection
    if (!pc) { person.route = person.opened ? 'no call' : 'connecting'; person.stats = 'no call'; continue }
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
  const people = [...room.people.values()].filter(p => p.opened || !p.again)
  $('link').textContent = people.length
    ? people.map(p => `${p.name}: ${p.route || 'connecting'}, ${Math.round(p.rtt * 1000)} ms`).join('  ·  ')
    : 'Waiting for someone to join'
}

async function report () {
  const about = await native.about()
  const m = room.member
  const lines = [
    `Watch Together ${about.app} on ${about.system} (${about.cpu})`,
    `Movie: ${film.loaded ? `${film.info.video.codec} ${film.info.video.width}x${film.info.video.height}, ${film.last?.decoder && film.last.decoder !== 'no' ? 'graphics chip (' + film.last.decoder + ')' : 'processor'}, shown by ${film.last?.output || 'nothing'}, dropped frames ${film.last?.dropped || 0}` : 'not open'}`,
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
  mic: () => setMedia('mic', !media.wanted.mic),
  cam: () => setMedia('cam', !media.wanted.cam),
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
// On Windows there is no menu to carry the shortcuts.
const shortcuts = { o: 'open', W: 'close', p: 'play', arrowleft: 'back', arrowright: 'forward', ',': 'settings', C: 'code', d: 'mic', e: 'cam', H: 'collapse', F: 'people', M: 'chat', R: 'report' }
if (native.platform === 'win32') addEventListener('keydown', event => {
  if (['F3', 'F5', 'F7'].includes(event.code)) return event.preventDefault()         // Edge's own: find, reload, caret browsing
  if (!event.ctrlKey || event.altKey) return
  const key = event.key.toLowerCase()
  const name = shortcuts[event.shiftKey ? key.toUpperCase() : key]
  const moves = name === 'back' || name === 'forward'
  if (moves && event.target.matches('input:not([type=range])')) return               // there it moves by a word
  if (name || ['KeyR', 'KeyF', 'KeyG', 'KeyJ', 'KeyS', 'KeyU'].includes(event.code)) event.preventDefault()
  if (name && (!event.repeat || moves)) perform(name)
}, true)
addEventListener('contextmenu', event => { if (!event.target.matches('input:not([type=range])')) event.preventDefault() })      // it offers to reload the page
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
  if (room.lost) room.unsent.push(message)
  sayInChat(room.name, message)
  $('chat-input').value = ''
}
$('seek').oninput = () => { dragging = true; drawMovie() }
$('seek').onchange = () => { dragging = false; room.member.act({ pos: Number($('seek').value) }); drawMovie(); $('seek').blur() }
// Letting go where you started counts as no change, so the browser doesn't mention it.
for (const name of ['pointerup', 'pointercancel']) addEventListener(name, () => setTimeout(() => { if (dragging) { dragging = false; drawMovie() } }, 50))
const setVolume = value => { film.setVolume(value); $('volume').value = value; $('volume').style.setProperty('--done', value * 100 + '%'); localStorage.setItem('volume', value) }
$('volume').oninput = () => setVolume(Number($('volume').value))
setVolume(Math.min(1, Math.max(0, Number(localStorage.getItem('volume') ?? 1))))
document.body.classList.add(native.platform === 'darwin' ? 'mac' : 'windows')
addEventListener('dragover', event => event.preventDefault())
addEventListener('drop', event => {
  event.preventDefault()
})
const complaints = new Set()
native.onPlayerNote(line => { if (complaints.size < 12 && !complaints.has(line)) { complaints.add(line); note(text(line, 160)) } })
native.onClosing(() => leave())
native.onDropped(() => { if (room?.entered) openMovie(native.openDropped()) })
