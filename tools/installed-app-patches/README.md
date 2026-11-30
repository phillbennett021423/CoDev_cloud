# Patching an installed Windows CoDev app

The Windows app on the owner's PC runs from `resources/app.asar`, which carries local
changes (the OpenAI provider) that aren't in this repo yet. These scripts put the proof
and schedule checks into that copy without touching anything else. Each one checks its
anchors and refuses to run if the file isn't the version it expects.

1. Back up `app.asar`, then extract it: `npx --yes @electron/asar extract app.asar work`
2. `python patch_proof.py work/www/index.html`
3. `python patch_slate.py work/www/index.html`
4. `python patch_outlier_installed.py work/bundle/agents/outlier/index.js`
5. Copy `mobile/www/agent-ui/proof-gate.js` and `mobile/www/agent-ui/slate-check.js` into `work/www/agent-ui/`
6. Repack with the same packed and unpacked files as before, close CoDev, swap `app.asar`, start CoDev.
