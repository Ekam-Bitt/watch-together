run(async () => {
  await begin(false); await T.until('friend', () => friend()?.meter && friend().opened, 20); quiet()
  await T.until('play', () => !room.member.player.paused, 30); await T.sleep(3000)
  while (!room.member.player.paused) { await T.log('S', Date.now(), await T.get('time-pos/full') ?? await T.get('time-pos')); await T.sleep(250) }
  await T.sleep(700); await T.log('2.0 stopped at', Number(await T.get('time-pos')).toFixed(2), '| dropped', film.last.dropped, '| decoder', film.last.decoder)
  await T.log('2.0 sees 1.0.0:', friend().stats, 'brightness', color(friend().video))
})
