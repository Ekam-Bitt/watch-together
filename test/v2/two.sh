#!/bin/bash
# Two copies of the testing build in one room, on this computer: call, sync, and coming back after a lost connection.
# two.sh "<movie file>" [folder for logs]
set -u
cd "$(dirname "$0")/../.."
app="dist/WT2 Test.app/Contents/MacOS/Watch Together 2"; out="${2:-$(mktemp -d)}"; mkdir -p "$out"
start () { cat test/v2/kit.js <(echo "const MOVIE = $(printf '%s' "$movie" | python3 -I -c 'import json,sys; print(json.dumps(sys.stdin.read()))'), CODE = '$2'") test/v2/pair.js test/v2/$1.js > "$out/$1.js"; WT_PRETEND=1 WT_TEST="$out/$1.js" "$app" > "$out/$1.log" 2>&1 & }
movie="$1"
start host ''; host=$!
for i in $(seq 100); do code=$(sed -n 's/^CODE //p' "$out/host.log"); [ -n "$code" ] && break; sleep .1; done
start guest "$code"; guest=$!
for i in $(seq 260); do kill -0 $guest 2>/dev/null || break; sleep .5; done; sleep 1
kill $host $guest 2>/dev/null; wait 2>/dev/null
for side in host guest; do echo "--- $side"; grep -v '^S ' "$out/$side.log"; done
python3 -I - "$out" <<'P'
import sys
def read(side): return [tuple(map(float,l.split()[1:3])) for l in open(f'{sys.argv[1]}/{side}.log') if l.startswith('S ')]
h,g=read('host'),read('guest'); gaps=[]
for t,p in g:
    near=[x for x in h if abs(x[0]-t)<400]
    if near: a=min(near,key=lambda x:abs(x[0]-t)); gaps.append((p-(a[1]+(t-a[0])/1000))*1000)
gaps.sort(key=abs)
if gaps: print(f"sync: {len(gaps)} samples, typical difference {abs(gaps[len(gaps)//2]):.0f} ms, worst {abs(gaps[-1]):.0f} ms")
P
