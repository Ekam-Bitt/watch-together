// Reads movies with FFmpeg: lists their tracks, and turns any file into a stream the app can play.
// Video is passed through untouched where possible, and sound is unpacked to lossless FLAC,
// so nothing is degraded. Only old video formats the app cannot show are converted.
const { spawn, execFile } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const COPY = new Set(['h264', 'hevc', 'av1', 'vp9'])
const TEXT_SUBS = new Set(['subrip', 'ass', 'ssa', 'webvtt', 'mov_text', 'text'])
const SUB_FILES = ['.srt', '.ass', '.ssa', '.vtt']
const AUDIO_FILES = ['.mka', '.m4a', '.mp3', '.aac', '.ac3', '.eac3', '.dts', '.flac', '.ogg', '.opus', '.wav']

class Media {
  constructor (folder) {
    const exe = process.platform === 'win32' ? '.exe' : ''
    this.ffmpeg = path.join(folder, 'ffmpeg' + exe)
    this.ffprobe = path.join(folder, 'ffprobe' + exe)
    this.movie = null
    this.running = null
  }

  async open (file) {
    if (typeof file !== 'string' || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error('That is not a file')
    file = path.resolve(file)
    const output = await run(this.ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', '-i', 'file:' + file])
      .catch(() => { throw new Error("That file isn't a video this app can read") })
    const { streams = [], format = {} } = JSON.parse(output)
    const video = streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic)
    const duration = Number(format.duration || video?.duration)
    if (!video || !(duration > 0)) throw new Error("That file isn't a video this app can read")
    const describe = s => ({ index: s.index, codec: s.codec_name, language: s.tags?.language || '', title: s.tags?.title || '', chosen: s.disposition?.default === 1 })
    const beside = path.parse(file)
    const nearby = extensions => fs.readdirSync(beside.dir).filter(f => f.startsWith(beside.name) && extensions.includes(path.extname(f).toLowerCase())).slice(0, 20)
    this.stop()
    this.movie = {
      file, duration, name: beside.base,
      loose: /mpeg/.test(format.format_name),
      video: { index: video.index, codec: video.codec_name, width: video.width, height: video.height },
      audio: [
        ...streams.filter(s => s.codec_type === 'audio').map(s => ({ ...describe(s), channels: s.channels })),
        ...nearby(AUDIO_FILES).map(f => ({ file: path.join(beside.dir, f), title: f, language: '' }))
      ],
      subtitles: [
        ...streams.filter(s => s.codec_type === 'subtitle').map(s => ({ ...describe(s), readable: TEXT_SUBS.has(s.codec_name) })),
        ...nearby(SUB_FILES).map(f => ({ file: path.join(beside.dir, f), title: f, language: '', readable: true }))
      ]
    }
    return this.describe()
  }

  // What the window may know: never where files are on this computer.
  describe () {
    const { file, loose, subtitles, audio, ...rest } = this.movie
    const hide = list => list.map(({ file, ...s }) => s)
    return { ...rest, copy: COPY.has(rest.video.codec), audio: hide(audio), subtitles: hide(subtitles) }
  }

  addSubtitles (file) {
    this.movie.subtitles.push({ file, title: path.basename(file), language: '', readable: true })
    return this.describe()
  }

  async addAudio (file) {
    const kinds = await run(this.ffprobe, ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', '-i', 'file:' + file]).catch(() => '')
    if (!kinds.includes('audio')) throw new Error('There is no sound in that file')
    this.movie.audio.push({ file, title: path.basename(file), language: '' })
    return this.describe()
  }

  // `delay` moves the sound later (or earlier, if negative) by that many seconds.
  // A fragmented MP4 from `start` seconds on, keeping the movie's own timestamps.
  stream ({ start = 0, audio = 0, delay = 0, encode = false }) {
    this.stop()
    const { file, video, loose, audio: tracks } = this.movie
    if (loose) start = Math.max(0, start - 15)       // jumps in .ts and .mpg files can land late, past the picture we need
    const args = ['-v', 'error', '-nostdin', '-copyts', '-start_at_zero']
    if (start > 0) args.push('-ss', String(start))
    args.push('-i', 'file:' + file)
    const track = tracks[audio]
    const apart = track && (track.file || delay)          // sound from another file, or moved in time, is read separately
    if (apart) {
      const from = Math.max(0, start - delay)
      if (from > 0) args.push('-ss', String(from))
      args.push('-itsoffset', String(delay), '-i', 'file:' + (track.file || file))
    }
    args.push('-map', '0:' + video.index)
    if (track) args.push('-map', (apart ? '1:' : '0:') + (track.file ? 'a:0' : track.index))
    if (encode) {
      const encoder = process.platform === 'darwin' ? ['h264_videotoolbox', '-b:v', '30M'] : ['libx264', '-preset', 'veryfast', '-crf', '14']
      args.push('-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p', '-c:v', ...encoder, '-g', '48', '-bf', '0')
    } else {
      args.push('-c:v', 'copy')
      if (video.codec === 'hevc') args.push('-tag:v', 'hvc1')
    }
    args.push('-c:a', 'flac', '-strict', '-2', '-compression_level', '3', '-sn', '-dn', '-map_chapters', '-1', '-max_muxing_queue_size', '4096',
      '-f', 'mp4', '-movflags', 'delay_moov+default_base_moof+frag_discont+negative_cts_offsets', '-frag_duration', '500000', 'pipe:1')
    const proc = this.running = spawn(this.ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    proc.problem = ''
    proc.stderr.on('data', d => { proc.problem = (proc.problem + d).slice(-500) })
    proc.on('error', e => { proc.problem = e.message })
    return proc
  }

  subtitles (n) {
    const track = this.movie.subtitles[n]
    if (!track?.readable) throw new Error('These subtitles are pictures, which this version cannot show')
    const input = track.file ? ['-i', 'file:' + track.file, '-map', '0:s:0'] : ['-i', 'file:' + this.movie.file, '-map', '0:' + track.index]
    return run(this.ffmpeg, ['-v', 'error', '-nostdin', ...input, '-f', 'webvtt', 'pipe:1'])
  }

  close () {
    this.stop()
    this.movie = null
  }

  stop () {
    this.running?.kill('SIGKILL')
    this.running = null
  }
}

function run (program, args) {
  return new Promise((resolve, reject) => execFile(program, args, { maxBuffer: 64 * 1024 * 1024, windowsHide: true, cwd: os.tmpdir() },
    (error, stdout) => error ? reject(error) : resolve(stdout)))
}

module.exports = { Media, SUB_FILES, AUDIO_FILES }
