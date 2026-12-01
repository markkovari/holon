#!/usr/bin/env bash
set -euo pipefail
K="${K:-2}"
ROOT="$(cd "$(dirname "$0")/out" && pwd)"

for name in customer owner admin; do
  cd "$ROOT/$name"
  out="$ROOT/cf-coffee-$name.mp4"
  ffmpeg -y -f concat -safe 0 -i frames.txt -vf "setpts=PTS/$K,fps=60,format=yuv420p" \
    -c:v libx264 -preset slow -crf 16 -r 60 -movflags +faststart "$out" >/dev/null 2>&1
  ffprobe -v error -select_streams v -show_entries stream=width,height,r_frame_rate:format=duration -of default=nw=1 "$out"
  echo "$out ($(du -h "$out" | cut -f1))"
done
