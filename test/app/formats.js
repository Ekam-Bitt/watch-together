// Opens every sample, jumps about, runs off the end and starts again. FOLDER and FILES come from the command line.
run(async () => {
  $('name').value = 'Tester'; $('create').click(); await T.until('room', () => room?.entered); setVolume(0)
  const open = f => __TAURI__.core.invoke('test_open', { path: FOLDER + '/' + f })
  for (const f of FILES) {
    try {
      if (f === 'broken.mkv') { const was = film.info?.name; const e = await open(f).then(() => '', String); T.check(f + ' is turned away, the open movie stays', /isn't a video/.test(e) && film.info?.name === was && (await T.get('path')).endsWith(was), e); continue }
      await openMovie(open(f)); const bad = []; let slowest = 0
      for (const t of [0.5, 40.5, 22.25, 23.5, 55.5, 7.5]) {
        const from = performance.now(); room.member.act({ pos: t }); await T.until('jump to ' + t, () => !film.status().moving, 8)
        slowest = Math.max(slowest, performance.now() - from); const at = Number(await T.get('time-pos')); if (Math.abs(at - t) > 0.09) bad.push(`${t}: at ${at}`)
      }
      room.member.act({ pos: 57.5, paused: false }); await T.until('end', () => film.status().eof, 8)
      // What a friend's player is told when someone else rewinds: where to go, with no word about playing.
      film.order({ seek: 30 }); await T.sleep(1200); const rewound = film.status().pos; if (rewound < 30.4 || rewound > 32.5) bad.push('stuck after a rewind from the end at ' + rewound)
      room.member.act({ pos: 20, paused: false }); await T.sleep(1200); const again = film.status().pos; if (again < 20.4 || again > 22.5) bad.push('restart at ' + again)
      room.member.act({ paused: true })
      const sound = await T.get('audio-codec-name'); if (film.info.audio.length && !sound) bad.push('no sound')
      if (f === 'h264_aac.mp4') { chooseSubtitles(0); room.member.act({ pos: 10 }); await T.sleep(700); const s = await T.get('sub-text'); if (!/beside/.test(s)) bad.push('no subtitles: ' + s) }
      T.check(f, !bad.length, [film.info.video.codec, sound, film.last.decoder, 'slowest jump ' + Math.round(slowest) + ' ms', ...bad].join(', '))
    } catch (e) { T.check(f, false, String(e)) }
  }
  const [one, two] = FILES.filter(f => f !== 'broken.mkv'); let mixed = 0
  for (let i = 0; i < 10; i++) {
    let last; const go = f => open(f).then(info => { last = info.name })
    await Promise.all([go(one), T.sleep(i % 5).then(() => go(two))]); if (!(await T.get('path')).endsWith('/' + last)) mixed++
  }
  T.check('two movies opened at once: the page and the player agree', !mixed, mixed + ' of 10 mixed up')
})
