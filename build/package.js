// Builds the Mac (Apple Silicon) and Windows (64-bit) apps into dist/. Runs on a Mac: npm run build
const { packager } = require('@electron/packager')
const { execFile } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { promisify } = require('node:util')
const { ffmpeg } = require('./ffmpeg')
const run = promisify(execFile)
const root = path.join(__dirname, '..')
const { version, productName: name } = require('../package.json')

async function build (platform, arch, system, label) {
  const [made] = await packager({
    dir: root, name, platform, arch, out: path.join(root, 'dist'), overwrite: true, asar: true, prune: true, quiet: true,
    ignore: file => file !== '' && file !== '/package.json' && !/^\/src(\/|$)/.test(file),     // the app itself needs only src/
    extraResource: [await ffmpeg(system)],
    icon: path.join(__dirname, 'icon'),
    appBundleId: 'local.watch-together', appVersion: version, appCopyright: 'Open source, MIT License',
    appCategoryType: 'public.app-category.video',
    extendInfo: { LSMinimumSystemVersion: '13.0' },
    usageDescription: { Camera: 'So your friends can see you.', Microphone: 'So your friends can hear you.' },
    win32metadata: { CompanyName: name, FileDescription: name, ProductName: name }
  })
  const out = path.join(root, 'dist', label, name)          // the folder people see after unzipping
  fs.rmSync(path.dirname(out), { recursive: true, force: true })
  fs.mkdirSync(path.dirname(out))
  fs.renameSync(made, out)
  fs.copyFileSync(path.join(__dirname, 'friends.txt'), path.join(out, 'READ ME FIRST.txt'))
  const licenses = path.join(out, 'Licenses')
  fs.mkdirSync(licenses)
  fs.renameSync(path.join(out, 'LICENSE'), path.join(licenses, 'Electron.txt'))
  fs.renameSync(path.join(out, 'LICENSES.chromium.html'), path.join(licenses, 'Chromium.html'))
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(licenses, 'Watch Together.txt'))
  fs.copyFileSync(path.join(root, 'THIRD-PARTY.md'), path.join(licenses, 'Third party.txt'))
  fs.copyFileSync(path.join(__dirname, 'GPL-3.0.txt'), path.join(licenses, 'FFmpeg (GPL-3.0).txt'))
  fs.rmSync(path.join(out, 'version'), { force: true })
  if (platform === 'darwin') await run('codesign', ['--force', '--deep', '--sign', '-', path.join(out, name + '.app')])
  return out
}

const result = ending => {
  const file = path.join(root, 'dist', `Watch-Together-${version}-${ending}`)
  fs.rmSync(file, { force: true })
  return file
}
const done = file => console.log(path.relative(root, file), Math.round(fs.statSync(file).size / 1e6) + ' MB')

// A disk image: drag the app onto the Applications folder. build/dmg-layout is the .DS_Store file that places the icons.
async function mac () {
  const app = await build('darwin', 'arm64', 'mac', 'Mac')
  const image = result('Mac.dmg')
  fs.symlinkSync('/Applications', path.join(app, 'Applications'))
  fs.copyFileSync(path.join(__dirname, 'dmg-layout'), path.join(app, '.DS_Store'))
  await run('hdiutil', ['create', '-quiet', '-volname', name, '-srcfolder', app, '-fs', 'HFS+', '-format', 'ULFO', image])
  done(image)
}

// An installer, and a zip for people who would rather not install.
async function windows () {
  const app = await build('win32', 'x64', 'windows', 'Windows')
  const zip = result('Windows.zip')
  const setup = result('Windows-Setup.exe')
  await Promise.all([
    run('ditto', ['-c', '-k', '--keepParent', '--norsrc', '--noextattr', app, zip]).then(() => done(zip)),
    run('makensis', ['-V2', `-DVERSION=${version}`, `-DSOURCE=${app}`, `-DOUTPUT=${setup}`, path.join(__dirname, 'installer.nsi')]).then(() => done(setup), error => {
      if (error.code !== 'ENOENT') throw error
      console.warn('Skipped the Windows installer: it needs makensis (brew install makensis)')
    })
  ])
}

Promise.all([mac(), windows()]).catch(error => { console.error(error); process.exit(1) })
