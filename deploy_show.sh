#!/bin/bash
# Rebuilds the show and uploads it to the server's disk (the show page itself never goes in this public repo).
set -e
X=/tmp/claude-0/-home-user/75013a9a-a2b3-50c1-9129-4b933358ceb3/scratchpad/xmas
D=$(cd "$(dirname "$0")" && pwd)
URL=$(python3 -c "import json;print(json.load(open('$D/phone-config.json'))['url'])")
ADM=$(python3 -c "import json,hashlib;k=json.load(open('$D/phone-config.json'))['key'];print(hashlib.sha256(('admin:'+k).encode()).hexdigest()[:16])")
(cd "$X" && env -u OSC_PHONE_URL python3 build_v1.py)
grep -q localhost "$X/show.html" && { echo "show still points at localhost"; exit 1; }
curl -sf -X PUT --data-binary @"$X/show.html" "$URL/admin/$ADM/show-html"; echo
