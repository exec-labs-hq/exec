#!/usr/bin/env bash
# Record real-microphone samples for training (the model fits your voice and room much better).
#   ./record.sh pos 25      say "Hey Exec" 25 times, one prompt each (varied: loud, quiet, far, fast)
#   ./record.sh neg 120     120 s of everything that must NOT wake it: talk, cough, laugh, type, shout
# Files land in recordings/pos and recordings/neg. Then: ./run.sh --extra recordings
# The first run asks macOS for microphone access for your terminal.
set -euo pipefail
cd "$(dirname "$0")"
kind="${1:?pos or neg}"; count="${2:?how many (pos) or seconds (neg)}"
dir="recordings/$kind"; mkdir -p "$dir"
rec() { ffmpeg -loglevel error -y -f avfoundation -i ":default" -ar 16000 -ac 1 -c:a pcm_s16le "$@"; }
stamp="$(date +%s)"
if [ "$kind" = pos ]; then
  for i in $(seq 1 "$count"); do
    afplay /System/Library/Sounds/Tink.aiff
    echo "[$i/$count] say: Hey Exec"
    rec -t 2.5 "$dir/$stamp-$i.wav"
  done
else
  afplay /System/Library/Sounds/Tink.aiff
  echo "Recording $count s. Talk normally, talk loudly, cough, laugh, type, clap. Do NOT say Hey Exec."
  rec -t "$count" -f segment -segment_time 4 "$dir/$stamp-%03d.wav"
fi
echo "saved to $dir"
