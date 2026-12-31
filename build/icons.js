// Draws src/icon.svg at every size the Mac and Windows icons need. Run on a Mac after changing it: npm run icons
const { app, BrowserWindow } = require('electron')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const svg = fs.readFileSync(path.join(__dirname, '../src/icon.svg'), 'utf8')

app.whenReady().then(async () => {
  const page = new BrowserWindow({ show: false })
  await page.loadURL('data:text/html,<canvas>')
  // Mac icons keep an empty margin with a soft shadow in it; Windows icons fill the square.
  const draw = async (size, mac) => Buffer.from(await page.webContents.executeJavaScript(`(async () => {
    const image = new Image()
    image.src = 'data:image/svg+xml;base64,${Buffer.from(svg.replace('<svg ', '<svg width="1024" height="1024" ')).toString('base64')}'
    await image.decode()
    const canvas = Object.assign(document.createElement('canvas'), { width: ${size}, height: ${size} })
    const c = canvas.getContext('2d'), edge = ${mac ? `${size} * 100 / 1024` : 0}
    c.imageSmoothingQuality = 'high'
    if (${mac}) { c.shadowColor = 'rgba(0,0,0,.3)'; c.shadowBlur = ${size} * 20 / 1024; c.shadowOffsetY = ${size} * 10 / 1024 }
    c.drawImage(image, edge, edge, ${size} - 2 * edge, ${size} - 2 * edge)
    return canvas.toDataURL('image/png').split(',')[1]
  })()`), 'base64')

  const set = fs.mkdtempSync(path.join(os.tmpdir(), 'icons-')) + '/icon.iconset'
  fs.mkdirSync(set)
  for (const size of [16, 32, 128, 256, 512]) {
    fs.writeFileSync(`${set}/icon_${size}x${size}.png`, await draw(size, true))
    fs.writeFileSync(`${set}/icon_${size}x${size}@2x.png`, await draw(size * 2, true))
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(__dirname, 'icon.icns')])

  // An .ico file is a short directory followed by the pictures.
  const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
  const pictures = await Promise.all(sizes.map(size => draw(size, false)))
  const head = Buffer.alloc(6 + 16 * sizes.length)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(sizes.length, 4)
  let offset = head.length
  sizes.forEach((size, i) => {
    const at = 6 + 16 * i
    head[at] = head[at + 1] = size % 256          // 256 is written as 0
    head.writeUInt16LE(1, at + 4)
    head.writeUInt16LE(32, at + 6)
    head.writeUInt32LE(pictures[i].length, at + 8)
    head.writeUInt32LE(offset, at + 12)
    offset += pictures[i].length
  })
  fs.writeFileSync(path.join(__dirname, 'icon.ico'), Buffer.concat([head, ...pictures]))
  app.quit()
}).catch(error => { console.error(error); app.exit(1) })
