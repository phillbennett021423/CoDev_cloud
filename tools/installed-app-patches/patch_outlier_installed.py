# The installed app's Outlier agent (its claim() already waits up to 3 minutes): a job with
# no progress for 2 minutes is taken over (its browser closed), and a finished old job can
# no longer free the browser out from under a newer one.
import sys, re
p = sys.argv[1]
raw = open(p, encoding='utf8', newline='').read()
crlf = '\r\n' in raw
s = raw.replace('\r\n', '\n')
if 'STALE_BUSY_MS' in s: print('already patched'); sys.exit(0)
def rep(old, new):
    global s
    assert s.count(old) == 1, (s.count(old), old[:80]); s = s.replace(old, new)
rep("""    const state = { busy: null, signedIn: null, lastError: null, lastRun: null, signInContext: null, propsUrl: null, progress: null, cooldownUntil: 0, analysisError: null };
""", """    const state = { busy: null, signedIn: null, lastError: null, lastRun: null, signInContext: null, propsUrl: null, progress: null, cooldownUntil: 0, analysisError: null };
    // Every step a read reports (state.progress) is a heartbeat. A job with no heartbeat for
    // this long is stuck (a hung page, or a read cut off when CoDev restarted): the next call
    // closes its browser and takes over instead of failing with "busy" until a restart.
    const STALE_BUSY_MS = 2 * 60 * 1000;
    let progressText = null;
    let busyBeat = 0;
    let lease = 0;
    Object.defineProperty(state, 'progress', { enumerable: true, get: () => progressText, set: value => { progressText = value; busyBeat = Date.now(); } });
""")
rep("""            if (state.busySince && Date.now() - state.busySince > 360000) {
                log(`[Outlier] Releasing a stuck ${state.busy} job (held over 6 minutes).`);
                state.busy = null;
                state.progress = null;
                break;
            }""", """            if (Date.now() - busyBeat > STALE_BUSY_MS) {
                log(`[Outlier] The browser was stuck on "${state.busy}" with no progress for ${Math.round((Date.now() - busyBeat) / 1000)}s; closing it and taking over.`);
                state.busy = null;
                progressText = null;
                closeShared();
                break;
            }""")
rep("""        state.busy = what;
        state.busySince = Date.now();
        state.lastError = null;
    }
""", """        state.busy = what;
        state.busySince = Date.now();
        busyBeat = Date.now();
        state.lastError = null;
        return ++lease;
    }

    // Frees the browser only if no newer job has taken it over since.
    function release(held) {
        if (held !== lease) return;
        state.busy = null;
        progressText = null;
    }
""")
lines = s.split('\n'); out = []; cur = False; nc = nr = 0
for line in lines:
    m = re.match(r"^(\s*)await claim\('(\w+)'\);$", line)
    if m:
        line = f"{m.group(1)}const held = await claim('{m.group(2)}');"; cur = True; nc += 1
    elif cur and line.strip() == 'state.busy = null;':
        line = line.replace('state.busy = null;', 'release(held);'); nr += 1
    out.append(line)
s = '\n'.join(out)
assert nc == 6 and nr == 7, (nc, nr)
rep("""            release(held);
            state.progress = null;
""", """            release(held);
""")
if crlf: s = s.replace('\n', '\r\n')
open(p, 'w', encoding='utf8', newline='').write(s)
print('installed outlier patched')
