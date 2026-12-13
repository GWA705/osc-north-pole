# Builds public/phone.html from phone-src.html + the show's own drawn faces (mock_lib.js), so phones match the TV.
import os
D=os.path.dirname(os.path.abspath(__file__))
LIB='/tmp/claude-0/-home-user/75013a9a-a2b3-50c1-9129-4b933358ceb3/scratchpad/xmas/mock_lib.js'
lib=open(LIB).read(); lib=lib[:lib.index('function gary(')]
src=open(os.path.join(D,'phone-src.html')).read()
assert src.count('/*__FACE__*/')==1
open(os.path.join(D,'public','phone.html'),'w').write(src.replace('/*__FACE__*/',lib))
print('phone.html', len(src)+len(lib))
