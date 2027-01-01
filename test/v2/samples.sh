#!/bin/bash
# samples.sh FOLDER: one minute of test picture in many formats, for formats.js. Needs ffmpeg.
mkdir -p "$1"; cd "$1" || exit 1
m () { ffmpeg -v error -nostdin -y "$@" || echo "could not make ${*: -1}"; }
m -f lavfi -i "testsrc2=s=640x360:r=24:d=60" -f lavfi -i sine=440:d=60 -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac h264_aac.mp4
printf '1\n00:00:01,000 --> 00:00:50,000\nHello from a file beside the movie\n' > h264_aac.srt
n () { m -i h264_aac.mp4 "$@"; }
(n -c:v copy -c:a ac3 h264_ac3.mkv; n -c:v libx264 -preset veryfast -bf 3 -c:a copy -output_ts_offset 500 h264_bframes.ts; n -an -c:v copy silent.mp4; n -c:v copy -c:a flac -ac 6 surround.mkv; n -c:v copy -c:a truehd -strict -2 -ar 48000 truehd.mkv) &
(n -c:v libx265 -preset ultrafast -x265-params log-level=error -pix_fmt yuv420p10le -c:a dca -strict -2 hevc10_dts.mkv; n -c:v mpeg2video -q:v 2 -c:a mp2 -output_ts_offset 1000 offset_mpeg2.ts) &
(n -c:v mpeg4 -q:v 2 -c:a libmp3lame old_xvid.avi; n -c:v wmv2 -b:v 2M -c:a wmav2 old.wmv; n -c:v libvpx-vp9 -deadline realtime -cpu-used 8 -c:a libopus vp9_opus.webm; n -c:v prores_ks -profile:v 0 -c:a pcm_s16le prores.mov) &
wait; echo "not a movie" > broken.mkv
