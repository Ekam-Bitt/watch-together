// Makes the sample files for formats.js: 90 seconds whose brightness counts the seconds, in many formats.
// Run on a Mac: node test/samples.js FOLDER
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { ffmpeg } = require('../build/ffmpeg')
const folder = process.argv[2]
if (!folder) { console.error('Usage: node test/samples.js FOLDER'); process.exit(1) }

ffmpeg('mac').then(tools => {
  fs.mkdirSync(folder, { recursive: true })
  const make = (name, input, output) => {
    execFileSync(path.join(tools, 'ffmpeg'), ['-v', 'error', '-y', ...input.split(' '), ...output.split(' '), path.join(folder, name)], { stdio: 'inherit' })
    console.log(name)
  }
  make('h264_aac.mp4', "-f lavfi -i color=black:s=640x360:r=24:d=90,geq=lum='16+2*floor(T)':cb=128:cr=128 -f lavfi -i sine=440:d=90", '-c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac')
  const first = '-i ' + path.join(folder, 'h264_aac.mp4')
  make('h264_ac3.mkv', first, '-c:v copy -c:a ac3')
  make('h264_bframes.ts', first, '-c:v libx264 -bf 3 -c:a copy -output_ts_offset 500')
  make('hevc10_dts.mkv', first, '-c:v libx265 -x265-params log-level=error -pix_fmt yuv420p10le -c:a dca -strict -2')
  make('offset_mpeg2.ts', first, '-c:v mpeg2video -q:v 2 -c:a mp2 -output_ts_offset 1000')
  make('old_xvid.avi', first, '-c:v mpeg4 -q:v 2 -c:a libmp3lame')
  make('silent.mp4', first, '-an -c:v copy')
  make('surround.mkv', first, '-c:v copy -c:a flac -ac 6')
  make('vp9_opus.webm', first, '-c:v libvpx-vp9 -deadline realtime -cpu-used 8 -c:a libopus')
}).catch(error => { console.error(error.message); process.exit(1) })
