# Third-party software

Watch Together itself is under the MIT License. It uses the work below, under each project's own license.

## FFmpeg (GPL-3.0)

The downloads include the separate programs `ffmpeg` and `ffprobe`, unchanged. They are not part of this repository;
`build/ffmpeg.js` fetches them. Source code and build scripts:

- Mac: Jellyfin's FFmpeg 8.1.4-1, https://github.com/jellyfin/jellyfin-ffmpeg/tree/v8.1.4-1
- Windows: FFmpeg 6.1.1 "essentials" by gyan.dev, https://www.gyan.dev/ffmpeg/builds/ and https://ffmpeg.org/releases/ffmpeg-6.1.1.tar.xz

## Electron (MIT) and Chromium (BSD and others)

https://github.com/electron/electron. Their full license texts come with every download.

## EFF short word list (CC BY 3.0 US)

`src/words.js` is a shortened version of the list by the Electronic Frontier Foundation, https://www.eff.org/dice.
License: https://creativecommons.org/licenses/by/3.0/us/

## PeerJS 1.5.5 (MIT)

`src/peerjs.min.js`, https://github.com/peers/peerjs. It contains eventemitter3 (MIT, Copyright (c) 2014 Arnout Kazemier),
peerjs-js-binarypack (MIT), @msgpack/msgpack (ISC) and webrtc-adapter (BSD-3-Clause, below).

    Copyright (c) 2015 Michelle Bu and Eric Zhang, http://peerjs.com

    (The MIT License)

    Permission is hereby granted, free of charge, to any person obtaining
    a copy of this software and associated documentation files (the
    "Software"), to deal in the Software without restriction, including
    without limitation the rights to use, copy, modify, merge, publish,
    distribute, sublicense, and/or sell copies of the Software, and to
    permit persons to whom the Software is furnished to do so, subject to
    the following conditions:

    The above copyright notice and this permission notice shall be
    included in all copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
    EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
    MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
    NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
    LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
    OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
    WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## webrtc-adapter (BSD-3-Clause)

    Copyright (c) 2014, The WebRTC project authors. All rights reserved.
    Copyright (c) 2018, The adapter.js project authors. All rights reserved.

    Redistribution and use in source and binary forms, with or without
    modification, are permitted provided that the following conditions are
    met:

      * Redistributions of source code must retain the above copyright
        notice, this list of conditions and the following disclaimer.

      * Redistributions in binary form must reproduce the above copyright
        notice, this list of conditions and the following disclaimer in
        the documentation and/or other materials provided with the
        distribution.

      * Neither the name of Google nor the names of its contributors may
        be used to endorse or promote products derived from this software
        without specific prior written permission.

    THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
    "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
    LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
    A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
    HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
    SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
    LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
    DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
    THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
    (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
    OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
