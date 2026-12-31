// Opens every file in a folder of samples whose brightness counts the seconds, jumps around, and checks the picture.
// Run: node test/samples.js FOLDER, then: node test/formats.js FOLDER [path to app]
const fs = require('node:fs'); const path = require('node:path'); const { setTimeout: sleep } = require('node:timers/promises')
const { App } = require('./e2e')
const [folder, app] = process.argv.slice(2)
;(async () => {
  const a = await App.start('Ann', 7, app); let fails = 0
  await a.js(`$('create').click()`); await a.until('room?.entered')
  const lum = `(() => { const c = new OffscreenCanvas(8, 8).getContext('2d'); c.drawImage(film.video, 0, 0, 8, 8); return c.getImageData(4, 4, 1, 1).data[1] })()`
  // measured from the first file, so the colour conversion does not matter
  const table = []
  for (const f of fs.readdirSync(folder).filter(f => !f.endsWith('.srt')).sort((x, y) => (y === 'h264_aac.mp4') - (x === 'h264_aac.mp4'))) {
    try {
      await a.js('film.info = null; $("film").removeAttribute("src")'); await a.drop(path.join(folder, f)); await a.until('film.loaded'); await sleep(900)
      const bad = []; let slowest = 0
      for (const t of [0.5, 60.5, 33.5, 34.5, 85.5, 7.5]) {
        const from = Date.now(); await a.js(`room.member.act({ pos: ${t} })`); await sleep(60)
        if (!await a.until('!film.status().moving', 8)) { bad.push(t + ' stuck'); continue }
        slowest = Math.max(slowest, Date.now() - from); await sleep(250)
        const v = await a.js(lum); if (f === 'h264_aac.mp4') table[t] = v
        const at = await a.js('film.video.currentTime')
        if (Math.abs(v - table[t]) > 2 || Math.abs(at - t) > 0.1) bad.push(`${t}: at ${at}, brightness ${v} not ${table[t]}`)
      }
      await a.js(`room.member.act({ pos: 86, paused: false })`); const ended = await a.until('film.video.ended', 9)
      await a.js(`room.member.act({ pos: 20, paused: false })`); await sleep(1500); const again = await a.js('!film.video.paused && film.video.currentTime > 20.5 && film.video.currentTime < 23')
      await a.js(`room.member.act({ paused: true })`)
      const ok = !bad.length && ended && again; fails += !ok
      console.log(ok ? 'PASS' : 'FAIL', f, await a.js(`film.type + (film.encode ? ' CONVERTED' : ' original')`), `slowest jump ${slowest} ms`, bad.join('; '), ended ? '' : 'no end', again ? '' : 'no restart')
    } catch (e) { fails++; console.log('FAIL', f, e.message) }
  }
  console.log(new Set(Object.values(table)).size > 4 ? 'picture check is meaningful' : 'FAIL table', JSON.stringify(Object.entries(table)))
  if (a.errors.length) console.log('ERRORS', a.errors)
  console.log('RESULT formats fails', fails); await a.stop(); process.exit()
})()
