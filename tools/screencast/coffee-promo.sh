#!/usr/bin/env bash
# Encode the frames coffee-promo.mjs captured into out-promo/coffee-promo.mp4 (1920x1080, 60 fps, H.264).
# The capture ran at 1/K speed (K in coffee-promo.mjs), so every video second has >=60 real frames;
# setpts puts it back at full speed and fps=60 picks the nearest frame, with no interpolation.
set -euo pipefail
K="${K:-2}"
cd "$(dirname "$0")/out-promo"
ffmpeg -y -f concat -safe 0 -i frames.txt -vf "setpts=PTS/$K,fps=60,format=yuv420p" \
  -c:v libx264 -preset slow -crf 16 -r 60 -movflags +faststart coffee-promo.mp4 >/dev/null 2>&1
ffprobe -v error -select_streams v -show_entries stream=width,height,r_frame_rate:format=duration -of default=nw=1 coffee-promo.mp4
echo "$PWD/coffee-promo.mp4 ($(du -h coffee-promo.mp4 | cut -f1))"
