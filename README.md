<p align="center"><img src="src/icon.svg" width="112" alt=""></p>
<h1 align="center">Watch Together</h1>
<p align="center">Watch a movie in sync with friends while you talk, each from your own copy.<br>For Mac and Windows. Free and open source.</p>

![Two friends on a video call above the movie, with the playback controls below](docs/screenshot.png)

- **In sync.** Anyone can play, pause or jump, and everyone follows. If one computer falls behind, the others wait for it.
- **Original quality.** Each person plays their own file, so nothing is streamed or squeezed. The movie never leaves your computer.
- **On a call.** Video, voice and chat for up to four people, in the same window as the movie.
- **Easy to join.** A room code is three short words, like `cake-kiwi-jeep`. No account.
- **The usual player settings.** Audio tracks, subtitles, delays, speed, and separate audio or subtitle files.

## Download

Get the latest version from the [Releases page](https://github.com/Ekam-Bitt/watch-together/releases/latest). Everyone in a room needs the same version.

| | File | Needs |
|---|---|---|
| Mac | `…-Mac.dmg` | Apple Silicon (M1 or newer), macOS 13 or later |
| Windows | `…-Windows-Setup.exe`, or `…-Windows.zip` to run it without installing | 64-bit Windows 10 or 11 |

The app isn't signed by a registered developer, so the first time you open it:

- **Mac:** close the warning, then go to System Settings > Privacy & Security and click **Open Anyway**.
- **Windows:** click **More info**, then **Run anyway**.

## How to use it

1. One person clicks **Create Room** and shares the code at the top.
2. The others enter the code and click **Join**.
3. Everyone clicks **Open Movie** and picks their own copy.

Keys: Space plays or pauses, ← and → jump 10 seconds, F is full screen, M mutes you, H hides the controls.

## Privacy

Video, voice, chat and sync go directly between the people in the room, encrypted. To find each other, the apps use the free public
[PeerJS](https://peerjs.com) server, which sees the room code and your internet address, and address lookup servers run by Google and Cloudflare.
Anyone who has the room code can join while the room is open, so share it only with friends. There are no accounts and no tracking.

## If you can't connect

Some networks block direct calls. Trying another network, such as a phone hotspot, often helps. The lasting fix is a TURN relay:
put its details in a file called `relay.json` in the app's data folder (`~/Library/Application Support/Watch Together` or `%APPDATA%\Watch Together`).
It is enough for one person to have it.

```json
[{ "urls": "turn:relay.example.com:3478", "username": "name", "credential": "password" }]
```

## Development

You need Node.js 22 or later. The first start downloads FFmpeg.

```sh
npm install
npm start
```

| Command | What it does |
|---|---|
| `npm test` | Tests the sync logic |
| `MOVIE=/path/to/movie node test/e2e.js` | Runs copies of the app that call each other and watch a movie. Uses the internet. |
| `node test/samples.js FOLDER`, then `node test/formats.js FOLDER` | Tests many file formats (on a Mac) |
| `npm run build` | Makes the downloads in `dist/` (on a Mac; the Windows installer also needs `brew install makensis`) |
| `npm run icons` | Redraws the app icons from `src/icon.svg` (on a Mac) |

How it fits together, all in `src/`:

- `main.js` is the desktop side: window, menus and files. `preload.js` is the narrow bridge to the page.
- `app.js` is the page: rooms, calls, chat and layout.
- `sync.js` keeps everyone together. The person who created the room keeps the clock.
- `media.js` runs FFmpeg. H.264, HEVC, AV1 and VP9 pictures pass through untouched and sound becomes lossless FLAC. Older formats are converted.
- `movie.js` feeds that to the player.

## License

[MIT](LICENSE). The app includes FFmpeg (GPL-3.0) as a separate program, along with other open source work listed in [THIRD-PARTY.md](THIRD-PARTY.md).
