// What the page can ask of the app around it.
globalThis.native = (() => {
  const { core: { invoke }, event: { listen } } = globalThis.__TAURI__
  const ask = (name, args) => invoke(name, args).catch(error => { throw new Error(error.message || String(error)) })
  const quietly = (name, args) => { invoke(name, args).catch(error => console.error(name, error)) }
  return {
    platform: /Windows/.test(navigator.userAgent) ? 'win32' : 'darwin',
    choose: () => ask('choose'),
    chooseAudio: () => ask('choose_track', { kind: 'audio' }),
    chooseSubtitles: () => ask('choose_track', { kind: 'sub' }),
    openDropped: () => ask('open_dropped'),
    closeMovie: () => quietly('close_movie'),
    order: o => quietly('order', o),
    tune: (name, value) => quietly('tune', { name, value: String(value) }),
    place: (box, show) => quietly('place', { x: box.x, y: box.y, w: box.width, h: box.height, show }),
    copy: text => ask('copy', { text }),
    allow: kind => ask('allow', { kind }),
    fullScreen: on => quietly('full_screen', { on }),
    windowButtons: on => quietly('window_buttons', { on }),
    onMenu: fn => listen('menu', e => fn(e.payload)),
    onDropped: fn => listen('dropped', () => fn()),
    onPlayer: (status, failed) => { listen('player', e => status(e.payload)); listen('player-failed', e => failed(e.payload)) },
    onPlayerNote: fn => listen('player-note', e => fn(e.payload)),
    relays: () => ask('relays'),
    about: () => ask('about')
  }
})()
