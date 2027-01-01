// Shared by the two sides of two.sh.
const quiet = () => { for (const p of room.people.values()) p.sound.volume = 0; setVolume(0) }
const begin = async hosting => {
  $('name').value = hosting ? 'Host' : 'Guest'
  if (hosting) $('create').click(); else { $('code').value = CODE; $('join').click() }
  await T.until('room', () => room?.entered, 50); quiet()
  await openMovie(__TAURI__.core.invoke('test_open', { path: MOVIE }))
  await setMedia('cam', true)
}
const friend = () => [...room.people.values()][0]
const color = video => {
  const c = Object.assign(document.createElement('canvas'), { width: 32, height: 18 }); const x = c.getContext('2d'); x.drawImage(video, 0, 0, 32, 18)
  return Math.max(...x.getImageData(0, 0, 32, 18).data.filter((_, i) => i % 4 < 3))
}
const checkCall = async when => {
  await T.until('friend', () => friend()?.meter && friend().opened, 30); quiet()
  let loud = 0; for (let i = 0; i < 40; i++) { loud = Math.max(loud, friend().meter()); await T.sleep(50) }
  T.check(when + ': hears friend', loud > 0.005 && !friend().sound.paused, loud.toFixed(3))
  await T.until('friend camera', () => friend().cam, 10).catch(() => {}); await T.sleep(1000)
  T.check(when + ': sees friend', friend().video.videoWidth > 0 && color(friend().video) > 30, friend().video.videoWidth + ' brightness ' + color(friend().video))
  const from = performance.now(); for (let i = 0; i < 4; i++) await T.sleep(50)
  const late = performance.now() - from > 1000        // macOS slows a window that is fully covered to one tick a second
  await T.sleep(1500); await T.log('    ' + friend().stats + (late || document.hidden ? ', WINDOW COVERED: timings mean little' : ''))
}
const sample = async seconds => { for (let i = 0; i < seconds * 4; i++) { const p = await T.get('time-pos/full') ?? await T.get('time-pos'); await T.log('S', Date.now(), p); await T.sleep(250) } }
