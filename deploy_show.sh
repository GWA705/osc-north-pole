#!/bin/bash
# Rebuilds the show and uploads it to the server's disk (the show page itself never goes in this public repo).
set -e
X=/tmp/claude-0/-home-user/75013a9a-a2b3-50c1-9129-4b933358ceb3/scratchpad/xmas
D=$(cd "$(dirname "$0")" && pwd)
URL=$(python3 -c "import json;print(json.load(open('$D/phone-config.json'))['url'])")
ADM=$(python3 -c "import json,hashlib;k=json.load(open('$D/phone-config.json'))['key'];print(hashlib.sha256(('admin:'+k).encode()).hexdigest()[:16])")
(cd "$X" && env -u OSC_PHONE_URL python3 build_v1.py)
grep -q localhost "$X/show.html" && { echo "show still points at localhost"; exit 1; }
for i in 1 2 3 4 5; do
  if R=$(curl -sS -f -X PUT --data-binary @"$X/show.html" "$URL/admin/$ADM/show-html") && curl -sf "$URL/admin/$ADM/show/" | grep -q osc-main; then echo "uploaded: $R"
    # open the show once so it tells the server its photo slots, lines and answers (for the HQ "what's missing" board)
    node -e "const {chromium}=require('playwright');(async()=>{const b=await chromium.launch();const p=await b.newPage();await p.goto(process.argv[1]);await p.waitForTimeout(4000);await b.close();})()" "$URL/admin/$ADM/show/" && echo "show opened once: board checklist refreshed"
    exit 0; fi
  echo "upload try $i failed, retrying"; sleep 20
done
echo "UPLOAD FAILED"; exit 1
