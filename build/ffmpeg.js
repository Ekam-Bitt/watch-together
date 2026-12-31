// Downloads FFmpeg into vendor/ and checks it. Only builds that may be passed on are used (GPL, no "nonfree" parts).
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const JELLYFIN = 'https://github.com/jellyfin/jellyfin-ffmpeg/releases/download/v8.1.4-1/'
const STATIC = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/'
const PARTS = {
  mac: [
    { url: JELLYFIN + 'jellyfin-ffmpeg_8.1.4-1_portable_macarm64-gpl.tar.xz', file: 'ffmpeg.tar.xz', unpack: ['ffmpeg', 'ffprobe'], sha256: '351dd6c83ddf1645faf00e837160ee8f63f64b34722baf593aa10c84c6471d7f' }
  ],
  windows: [
    { url: STATIC + 'ffmpeg-win32-x64', file: 'ffmpeg.exe', sha256: '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00' },
    { url: STATIC + 'ffprobe-win32-x64', file: 'ffprobe.exe', sha256: '3a7e2dc003dc2cd1472827e4c7c4f056ae1ae0ae7c5bbc580c99b49827351ba4' }
  ]
}

async function ffmpeg (system) {
  const folder = path.join(__dirname, '../vendor', system)
  fs.mkdirSync(folder, { recursive: true })
  for (const { url, file, unpack, sha256 } of PARTS[system]) {
    const target = path.join(folder, file)
    if ((unpack || [file]).every(name => fs.existsSync(path.join(folder, name)))) continue
    console.log('Downloading', url)
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${url}: ${response.status}`)
    const data = Buffer.from(await response.arrayBuffer())
    if (createHash('sha256').update(data).digest('hex') !== sha256) throw new Error(url + ' does not match its checksum')
    fs.writeFileSync(target, data, { mode: 0o755 })
    if (unpack) {
      execFileSync('tar', ['-xf', target, '-C', folder, ...unpack])
      fs.rmSync(target)
    }
  }
  return folder
}

module.exports = { ffmpeg }
if (require.main === module) {
  ffmpeg(process.platform === 'darwin' ? 'mac' : 'windows').catch(error => { console.error(error.message); process.exit(1) })
}
