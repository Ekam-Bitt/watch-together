// Runs inside the app before the page, in testing builds only.
const T = {
  sleep: ms => new Promise(r => setTimeout(r, ms)),
  log: (...a) => __TAURI__.core.invoke('test_log', { line: (/^S|^CODE|^ROWS/.test(a[0]) ? '' : (performance.now() / 1000).toFixed(1).padStart(6) + ' s  ') + a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ') }),
  done: () => __TAURI__.core.invoke('test_log', { line: 'DONE', done: true }),
  get: name => __TAURI__.core.invoke('test_get', { name }),
  photo: path => __TAURI__.core.invoke('test_photo', { path }),
  async until (what, test, seconds = 15) {
    const end = Date.now() + seconds * 1000
    while (Date.now() < end) { try { const v = await test(); if (v) return v } catch {} await T.sleep(50) }
    throw new Error('waited too long for ' + what)
  },
  check: (name, ok, extra = '') => T.log((ok ? 'pass ' : 'FAIL ') + name + (extra !== '' ? '  [' + extra + ']' : ''))
}
addEventListener('error', e => T.log('PAGE ERROR', e.message, e.filename, e.lineno))
addEventListener('unhandledrejection', e => T.log('PAGE REJECTION', String(e.reason?.stack || e.reason)))
const run = test => addEventListener('load', async () => { try { await test() } catch (e) { await T.log('FAIL', String(e)); await T.log(JSON.stringify(log), JSON.stringify([...document.getElementById('messages').children].map(x => x.textContent))) } await T.done() })
