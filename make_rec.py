# Packs the recording lines into the REC_LINES env value for the server, and prints each group's private link.
# Usage: python3 make_rec.py            -> writes rec-env.txt (gitignored) and prints links
import json, gzip, base64, hashlib, os, sys
D = os.path.dirname(os.path.abspath(__file__))
LINES = json.load(open('/tmp/claude-0/-home-user/75013a9a-a2b3-50c1-9129-4b933358ceb3/scratchpad/xmas/lines.json'))
cfg = json.load(open(os.path.join(D, 'phone-config.json')))
url = os.environ.get('OSC_PHONE_URL', cfg['url']).rstrip('/')
DUE = 'Sunday, December 20'
pick = lambda pre: {k: {'note': v.get('note', ''), 'text': v['text']} for k, v in LINES.items() if k[0] in pre}
groups = {
 'gary':  {'title': 'Gary the Elf', 'who': 'Gary', 'file': 'Gary', 'due': DUE, 'intro': "You are Gary: Santa's nervous, over-excited assistant to the assistant. Seventy short lines, one at a time. Big, silly and fast is perfect.", 'lines': pick('G')},
 'santa': {'title': 'Santa and the Announcer', 'who': 'SantaAnnouncer', 'file': 'Santa-Announcer', 'due': DUE, 'intro': "Ten lines: six as the deep movie-trailer Announcer (A), four as a jolly Santa (S).", 'lines': pick('AS')},
}
blob = base64.b64encode(gzip.compress(json.dumps({'groups': groups}, ensure_ascii=False).encode('utf-8'), 9)).decode()
open(os.path.join(D, 'rec-env.txt'), 'w').write(blob)
tok = hashlib.sha256(('rec:' + cfg['key']).encode()).hexdigest()[:10]
print('REC_LINES bytes', len(blob))
for g in groups: print(g, f'{url}/rec/{tok}/{g}', len(groups[g]['lines']), 'lines')
