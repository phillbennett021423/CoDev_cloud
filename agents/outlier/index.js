// The Outlier pipeline as a server.js agent-tools service: read the signed-in
// Outlier pages, turn them into props (extract.js), score them and build 4- and
// 6-leg entries (tools/outlier-analytics/analyze.py), and tune the filters from
// the entries' results. The page drives it through the /outlier/ routes; agents
// only get a read-only tool for the latest entries.
//
// Unlike the agents' browsers, which start empty and are deleted, this pipeline
// keeps ONE browser profile of its own so the Outlier sign-in carries over. It
// lives in this user's app-data folder (never the repo) and no agent can drive it.
// When the browser service is running, that browser is its "@outlier" session:
// the user sees it in the live view and can browse or search in it for as long as
// they like. "Read this page" reads whatever the user has open without taking it
// over, and a scrape runs in a background tab while the user is browsing.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { collectPage, parseCollected, parseText, propId } = require('./extract');
const { createCapture } = require('./capture');
const { projectLeg, regressionFlag, gameContext, simulateTicket } = require('./forecast');
const { navigate, setFilters, sameName, onlyGame, openPlayer, readDetails, readCardTabs, readSubTabs, readBars, hitsAtLine, readAltLines, readWithout, cardNumbers, opportunityTrend, opportunityLine, legSummary, keepLegs, statWords, sameMarket, onTools, normWords, periodOf, sportPropsPath, scrollStep, scrollPlace, settleAfterScroll, placeOf, searchPlayer, clearSearch, markSearchBox, cardFor, cardStat, closeCard } = require('./navigate');
const { OUTLIER_PRIMER, OUTLIER_GUIDE } = require('./guide');
const { hitRateLegs, buildTickets, hitRatesText } = require('./hit-rates');
const { checkPage, advice, fixKnownAddress, resolveAddress } = require('../../desktop/browser/page-check');

// The signed-in browser's id in the shared browser service. Agents' ids never start with @.
const SESSION = '@outlier';

// Inside the Windows app's installer, Python reads the unpacked copy of the scripts
// (it can't read into app.asar).
const unpacked = file => file.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
const ANALYTICS = unpacked(path.join(__dirname, '..', '..', 'tools', 'outlier-analytics', 'analyze.py'));
const MARKET = unpacked(path.join(__dirname, '..', '..', 'tools', 'outlier-analytics', 'market_data.py'));
const DEFAULT_CONFIG = {
    signInUrl: 'https://app.outlier.bet/login',
    // kind: props (prop cards and boards), odds (odds boards), slips or history (settled entries).
    pages: [{ kind: 'props', url: 'https://app.outlier.bet/' }],
    // { row: 'css', fields: { player, market, line, odds, hitRates } } when the
    // generic parser misses something; see README.
    selectors: null,
    showBrowser: false,
    settleMs: 2500,
    // Most scroll steps per page; the scan stops sooner at the end of the board.
    scrolls: 40,
    // Free market odds (market_data.py) and public odds-comparison pages read
    // with a fresh, signed-out browser, cross-referenced into each scrape.
    market: true,
    publicBoards: [],
    // Every analysis writes the board (props, injuries, tickets, under legs) to this
    // file in the project folder ('' = off), and board JSON files saved in importDir
    // are read in and analyzed as they appear. Both are relative to the project folder.
    boardDump: 'downloads/new folder/outlier_live_board_dump.json',
    importDir: 'downloads/new folder',
    autoImport: true
};
const SIGN_IN_WAIT_MS = 10 * 60 * 1000;

// outlierbet.com, outlier.com, outlier.ai and look-alikes are other companies or parked domains,
// not Outlier's betting app: saved addresses on them go back to the real ones.
const OUTLIER_HOST = /(^|\.)outlier\.bet$/i;
function isWrongOutlierHost(value) {
    try {
        const host = new URL(value).hostname;
        return (/outlier/i.test(host) && !OUTLIER_HOST.test(host)) || fixKnownAddress(value) !== value;
    } catch { return false; }
}
function fixOutlierUrls(cfg) {
    if (isWrongOutlierHost(cfg.signInUrl)) cfg.signInUrl = DEFAULT_CONFIG.signInUrl;
    if (Array.isArray(cfg.pages)) cfg.pages = cfg.pages.map(p => (isWrongOutlierHost(p.url) ? { ...p, url: DEFAULT_CONFIG.pages[0].url } : p));
    return cfg;
}

function serverDataDir() {
    if (process.platform === 'win32' && process.env.APPDATA) return path.join(process.env.APPDATA, 'codev-server');
    return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'codev-server');
}

function loadPlaywright() {
    try { return require('playwright-core'); } catch (err) {
        if (err.code !== 'MODULE_NOT_FOUND') throw err;
        return null;
    }
}

function readJson(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2));
    fs.renameSync(`${file}.tmp`, file);
}

function isLoopback(host) {
    return host === 'localhost' || host === '[::1]' || host === '::1' || /^127\./.test(host) || host === '0.0.0.0';
}

// Runs analyze.py. CODEV_PYTHON wins; otherwise python3/python (py on Windows).
// env: extra environment for the script (keys go there, never on the command line).
function runPython(args, { python = process.env.CODEV_PYTHON, timeoutMs = 120000, script = ANALYTICS, env } = {}) {
    const candidates = python ? [python] : process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'];
    return new Promise((resolve, reject) => {
        const tryNext = i => {
            if (i >= candidates.length) return reject(new Error('Python was not found. Install Python 3 (python.org) or set CODEV_PYTHON to its path, then try again.'));
            const child = spawn(candidates[i], [script, ...args], { windowsHide: true, env: env ? { ...process.env, ...env } : process.env });
            let stderr = '';
            const timer = setTimeout(() => child.kill(), timeoutMs);
            child.stderr.on('data', d => { stderr += d; });
            child.on('error', err => { clearTimeout(timer); if (err.code === 'ENOENT') tryNext(i + 1); else reject(err); });
            child.on('close', code => {
                clearTimeout(timer);
                if (code === 0) resolve();
                // The Windows Store "python" stub exits 9009 when Python isn't really installed.
                else if (code === 9009) tryNext(i + 1);
                else reject(new Error(`${path.basename(script)} failed: ${stderr.trim().split('\n').slice(-3).join(' ') || `exit ${code}`}`));
            });
        };
        tryNext(0);
    });
}

function sameLeg(a, b) {
    const norm = v => String(v == null ? '' : v).toLowerCase().replace(/[^a-z0-9.]+/g, '');
    return norm(a.player) === norm(b.player) && Number(a.line) === Number(b.line) && (a.side || 'over') === (b.side || 'over')
        && (!a.market || !b.market || norm(a.market) === norm(b.market));
}

// getWorkspace: the project folder (board dump and import folder live there), or ''.
function createOutlierPipeline({ dataDir = path.join(serverDataDir(), 'outlier'), playwright = loadPlaywright(), python, oddsApiKey = process.env.ODDS_API_KEY,
    blockedPorts = [3000, Number(process.env.PORT) || 3000, 8787], shared = null, getWorkspace = () => '', log = console.log } = {}) {
    const files = {
        profile: path.join(dataDir, 'profile'),
        config: path.join(dataDir, 'config.json'),
        propsUrl: path.join(dataDir, 'props-url.txt'),
        cards: path.join(dataDir, 'cards.json'),
        scrape: path.join(dataDir, 'latest-scrape.json'),
        result: path.join(dataDir, 'latest-result.json'),
        history: path.join(dataDir, 'history.json'),
        weights: path.join(dataDir, 'weights.json'),
        learn: path.join(dataDir, 'learn-report.json'),
        // Every price seen for each prop, with times: line movement and closing line value.
        marketLog: path.join(dataDir, 'market-log.json'),
        // Free feeds + public boards, every quote with its book and time (SQLite).
        marketDb: path.join(dataDir, 'market.db'),
        marketConfig: path.join(dataDir, 'market.json'),
        boards: path.join(dataDir, 'public-boards.json'),
        marketSummary: path.join(dataDir, 'market-summary.json'),
        marketFetch: path.join(dataDir, 'market-fetch.json'),
        snapshots: path.join(dataDir, 'snapshots')
    };
    // busy: what the one browser is doing ('signin' | 'scrape' | 'snapshot'); the
    // profile can't be open twice. signedIn: what the last visit found (null = unknown).
    // propsUrl: the props board's address once reached, where the next visit starts (Outlier
    // itself reopens on +EV). progress: what a long read is on, for the Outlier tab.
    const state = { busy: null, signedIn: null, lastError: null, lastRun: null, signInContext: null, propsUrl: null, progress: null, cooldownUntil: 0, analysisError: null };
    // A read that hangs, or one whose page was closed while CoDev restarted, must never keep
    // the browser "busy" for good. Every step a read reports (state.progress) is a heartbeat;
    // when the browser has been busy this long with no heartbeat, the next call takes it over
    // (closing the stuck window) instead of failing with "busy" until CoDev is restarted.
    const STALE_BUSY_MS = 3 * 60 * 1000;
    let progressText = null;
    let busyBeat = 0;
    let lease = 0;
    Object.defineProperty(state, 'progress', { enumerable: true, get: () => progressText, set: value => { progressText = value; busyBeat = Date.now(); } });
    // After Outlier says 429 (too many requests), no tool opens Outlier again for this
    // long: agents get the reads already made instead of looping on a limited site.
    const COOLDOWN_MS = 10 * 60 * 1000;
    const coolDown = () => {
        const ms = Number.isFinite(config().cooldownMs) ? config().cooldownMs : COOLDOWN_MS;
        if (ms > 0) state.cooldownUntil = Math.max(state.cooldownUntil, Date.now() + ms);
    };
    // Throws while Outlier is cooling down, saying until when and what to do instead.
    const checkCooldown = () => {
        if (Date.now() >= state.cooldownUntil) return;
        const until = new Date(state.cooldownUntil).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
        const err = new Error(`Outlier rate-limited CoDev (429), so CoDev won't open Outlier again until ${until}. Don't call Outlier tools again before then: answer the user now with the reads already made (outlier_find_hit_rates with fresh false reuses the last board read).`);
        err.cooldown = true;
        throw err;
    };
    // Kept on disk too, so a restart (a new install) doesn't start on +EV again.
    const rememberProps = url => {
        state.propsUrl = url;
        try { fs.writeFileSync(files.propsUrl, url); } catch { /* the next visit finds it again */ }
    };
    const blocked = new Set(blockedPorts.map(String));
    // shared: { manager, live } from the browser service, when it's running.
    if (shared) shared.manager.registerProfile(SESSION, files.profile);
    const closeShared = () => (shared ? shared.manager.close(SESSION).catch(() => false) : Promise.resolve(false));

    const config = () => fixOutlierUrls({ ...DEFAULT_CONFIG, ...readJson(files.config, {}) });

    function setConfig(update = {}) {
        const next = config();
        if (typeof update.signInUrl === 'string') next.signInUrl = checkUrl(update.signInUrl);
        if (Array.isArray(update.pages)) {
            next.pages = update.pages.map(p => ({ kind: ['props', 'odds', 'slips', 'history'].includes(p.kind) ? p.kind : 'props', url: checkUrl(p.url) }));
        }
        if (update.selectors === null || (update.selectors && typeof update.selectors.row === 'string')) next.selectors = update.selectors;
        if (typeof update.showBrowser === 'boolean') next.showBrowser = update.showBrowser;
        if (typeof update.market === 'boolean') next.market = update.market;
        if (Array.isArray(update.publicBoards)) next.publicBoards = update.publicBoards.filter(Boolean).map(checkUrl);
        if (typeof update.boardDump === 'string') next.boardDump = update.boardDump.trim() && inWorkspace(update.boardDump, { relative: true });
        if (typeof update.importDir === 'string') next.importDir = update.importDir.trim() && inWorkspace(update.importDir, { relative: true });
        if (typeof update.autoImport === 'boolean') next.autoImport = update.autoImport;
        writeJson(files.config, next);
        watchImports();
        return next;
    }

    // Only real web pages: never a file:// path or CoDev's own server.
    function checkUrl(value) {
        let url;
        try { url = new URL(String(value).trim()); } catch { throw new Error(`Not a web address: ${value}`); }
        if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`Only http(s) pages: ${value}`);
        if (isLoopback(url.hostname)) throw new Error(`The Outlier browser can't open this computer's own addresses: ${value}`);
        return url.href;
    }

    function launchCandidates() {
        const list = [];
        if (process.env.CODEV_BROWSER_PATH) list.push({ label: 'CODEV_BROWSER_PATH', options: { executablePath: process.env.CODEV_BROWSER_PATH } });
        // A real Chrome or Edge first: the same browser for signing in and for reading.
        list.push({ label: 'Google Chrome', options: { channel: 'chrome' } }, { label: 'Microsoft Edge', options: { channel: 'msedge' } });
        let bundled = '';
        try { bundled = playwright.chromium.executablePath(); } catch { bundled = ''; }
        if (bundled && fs.existsSync(bundled)) list.push({ label: "Playwright's Chromium", options: {} });
        return list;
    }

    async function launch({ headless }) {
        if (!playwright) throw new Error('The Outlier pipeline needs playwright-core: run "npm install" (or npm run setup), then restart CoDev.');
        fs.mkdirSync(files.profile, { recursive: true });
        const failures = [];
        for (const candidate of launchCandidates()) {
            try {
                const context = await playwright.chromium.launchPersistentContext(files.profile, {
                    headless, viewport: headless ? { width: 1366, height: 900 } : null, acceptDownloads: false,
                    handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
                    args: ['--no-first-run', '--no-default-browser-check', '--disable-extensions'],
                    ...candidate.options
                });
                // A page can't send this browser to CoDev's own server.
                await context.route(url => isLoopback(url.hostname) && blocked.has(url.port || '80'), route => route.abort('blockedbyclient'));
                return context;
            } catch (err) {
                failures.push(`${candidate.label}: ${String(err.message).split('\n')[0]}`);
            }
        }
        throw new Error(`No browser could start for Outlier. Install Chrome or run "npx playwright install chromium".\n${failures.join('\n')}`);
    }

    // Takes the one browser for a job and returns its lease; release(lease) frees it only
    // if no newer job has taken it over since.
    function claim(what) {
        if (state.busy && state.busy !== 'signin' && Date.now() - busyBeat > STALE_BUSY_MS) {
            log(`[Outlier] The browser was stuck on "${state.busy}" with no progress for ${Math.round((Date.now() - busyBeat) / 1000)}s; closing it and taking over.`);
            state.busy = null;
            progressText = null;
            closeShared();
        }
        if (state.busy) throw new Error(state.busy === 'signin'
            ? 'The Outlier sign-in window is still open. Finish signing in and close it first.'
            : `The Outlier browser is busy (${state.busy}) and still making progress. Try again in a moment.`);
        state.busy = what;
        busyBeat = Date.now();
        state.lastError = null;
        return ++lease;
    }

    function release(held) {
        if (held !== lease) return;
        state.busy = null;
        progressText = null;
    }

    // Opens a visible window on this computer with the pipeline's profile. The
    // user signs in to Outlier and closes it; the cookie stays in the profile.
    async function signIn() {
        const held = claim('signin');
        let context;
        try {
            // The profile can only be open once: the live view's copy closes.
            await closeShared();
            context = await launch({ headless: false });
        } catch (err) {
            release(held);
            state.lastError = err.message;
            throw err;
        }
        state.signInContext = context;
        const page = context.pages()[0] || await context.newPage();
        page.goto(config().signInUrl).catch(() => { /* the user can type the address */ });
        const done = () => {
            if (state.signInContext !== context) return;
            state.signInContext = null;
            release(held);
            state.signedIn = null; // checked on the next read
            log('[Outlier] Sign-in window closed.');
        };
        context.on('close', done);
        setTimeout(() => { if (state.signInContext === context) context.close().catch(done); }, SIGN_IN_WAIT_MS).unref();
        return { started: true, detail: 'A browser window opened. Sign in to Outlier there, then close the window.' };
    }

    function looksSignedOut(page, collected) {
        const url = page.url();
        return /\/(login|log-in|signin|sign-in|signup|sign-up|auth)(\/|\?|$)/i.test(new URL(url).pathname)
            || Boolean(collected && collected.passwordField);
    }

    // The Outlier page open in CoDev's shown tab (the user's page), or null.
    // The user's rule: CoDev never reloads, re-navigates or re-filters that page.
    function shownOutlier() {
        if (!shared) return null;
        const session = shared.manager.peek(SESSION);
        const page = session && session.page;
        if (!page || (page.isClosed && page.isClosed())) return null;
        try { const u = new URL(page.url()); return /(^|\.)outlier\.bet$/i.test(u.hostname) ? u : null; } catch { return null; }
    }
    // The user's own Outlier props board in the shown tab (filters, game, search as
    // they left them): runs read it as it is, without the user having to say so.
    function userBoard() {
        const u = shownOutlier();
        return u && /\/props\b/i.test(u.pathname) ? u.href : null;
    }

    // Visits each configured page with the saved profile and collects its text.
    // The shared "@outlier" browser when there is one (left open for the live view),
    // else a browser of its own that closes after. While the user is browsing it,
    // the scrape runs in a background tab and closes it after, so the user's tab and
    // control are never touched.
    // here: the user set Outlier up by hand in CoDev's browser (filters, game, search):
    // the shown tab is read as it is, never reloaded and never closed.
    async function openForVisit(cfg, { here = false } = {}) {
        if (here && shared && !cfg.showBrowser) {
            const session = await shared.manager.get(SESSION);
            return { page: session.page, shared: true, here: true, done: async () => {} };
        }
        // The shown tab is on Outlier (the user's page): any other visit (a player,
        // a section, another board) goes in a tab of its own, so their page and its
        // filters are never reloaded or clicked.
        if (shared && !cfg.showBrowser && shownOutlier()) {
            const session = shared.manager.peek(SESSION);
            const page = await session.page.context().newPage();
            return { page, shared: true, done: async () => { await page.close().catch(() => {}); } };
        }
        if (shared && !cfg.showBrowser) {
            const page = await shared.manager.workPage(SESSION);
            const session = shared.manager.peek(SESSION);
            const background = session && page === session.agentPage;
            return { page, shared: true, done: async () => {
                if (!background || page.__codevKeep) return;
                if (session.agentPage === page) session.agentPage = null;
                await page.close().catch(() => {});
            } };
        }
        await closeShared();
        const context = await launch({ headless: !cfg.showBrowser });
        return { page: context.pages()[0] || await context.newPage(), done: () => context.close().catch(() => {}) };
    }

    // pages: scan these instead of the configured ones (an agent's outlier_scan_board).
    // onPage(page, { nav, collected }): more work on a page that was navigated, in the
    // same visit (researching legs), its result kept as extra.
    async function visitPages({ snapshot = false, pages: only = null, onPage = null } = {}) {
        const cfg = only ? { ...config(), pages: only } : config();
        const browser = await openForVisit(cfg, { here: cfg.pages.some(p => p.here) });
        const pages = [];
        const saved = [];
        // Outlier's own 429s during the visit: two or more start the cooldown.
        let limited429 = 0;
        const count429 = response => { if (response.status() === 429 && !thirdParty(response.url())) limited429++; };
        try {
            const page = browser.page;
            page.on('response', count429);
            for (const target of cfg.pages) {
                const api = [];
                const onResponse = async response => {
                    if (!snapshot || api.length >= 40) return;
                    if (!/json/.test(response.headers()['content-type'] || '')) return;
                    try { api.push({ url: response.url(), body: await response.json() }); } catch { /* not JSON after all */ }
                };
                page.on('response', onResponse);
                // The user's own Outlier page, set up by hand: read as it is, no reload.
                const asSet = target.here && (() => { try { return /(^|\.)outlier\.bet$/i.test(new URL(page.url()).hostname); } catch { return false; } })();
                if (target.here && browser.here && !asSet) {
                    throw new Error('CoDev\'s browser isn\'t on Outlier. Ask the user to open Outlier in the 📈 Outlier tab\'s browser, set the filters, and ask again.');
                }
                if (!asSet) {
                    await gotoChecked(page, target.url, { pausable: browser.shared });
                    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
                }
                await page.waitForTimeout(cfg.settleMs);
                // An agent asked for a sport, stat or game: click there first (tabs,
                // filters and game cards only, never a pick).
                let nav = target.here ? { steps: ['your page as you set it (filters kept, nothing reloaded)'], game: null, teams: null } : null;
                if (target.nav && !target.here) {
                    const signedOut = await page.evaluate(() => Boolean(document.querySelector('input[type="password"]')));
                    if (looksSignedOut(page, { passwordField: signedOut })) signInNeeded(page, browser);
                    nav = await navigate(page, target.nav, { settleMs: cfg.settleMs, onProps: rememberProps });
                }
                // Outlier's filter panel: alt lines on, the whole odds range, the game.
                if (target.filters && nav && !target.here) {
                    const set = await setFilters(page, { ...target.filters, teams: nav.teams, sport: target.nav.sport }, { settleMs: cfg.settleMs }).catch(() => []);
                    if (set.length) nav.steps.push(`filters: ${set.join(', ')}`);
                }
                // Boards load more rows as they scroll, and long ones remove the rows that
                // scroll away, so the page is read after every step and the reads are
                // combined. It stops at the end of the board: no scroll moved, or two steps
                // in a row turned up nothing new.
                const collected = await page.evaluate(collectPage, cfg.selectors || null);
                for (const f of ['cards', 'tables', 'configured', 'results', 'injuries']) collected[f] = collected[f] || [];
                const key = item => (typeof item === 'string' ? item : JSON.stringify(item));
                const seen = new Set(['cards', 'tables', 'configured', 'results', 'injuries'].flatMap(f => (collected[f] || []).map(key)));
                // Where on the board each new row showed (places), so a player's card can
                // be opened by jumping back there instead of scrolling from the top.
                collected.places = [];
                const notePlace = async texts => {
                    if (!texts.length) return;
                    const place = await page.evaluate(scrollPlace).catch(() => null);
                    if (place) collected.places.push({ place, text: texts.join('\n') });
                };
                const addRead = read => {
                    const texts = [];
                    for (const field of ['cards', 'tables', 'configured', 'results', 'injuries']) {
                        for (const item of read[field] || []) {
                            if (seen.has(key(item))) continue;
                            seen.add(key(item));
                            collected[field].push(item);
                            if (field === 'cards' || field === 'tables' || field === 'configured') texts.push(key(item));
                        }
                    }
                    return texts;
                };
                await notePlace(['cards', 'tables', 'configured'].flatMap(f => collected[f].map(key)));
                let quiet = 0;
                const started = Date.now();
                collected.screens = 1;
                // A list's board is read to its end (thousands of rows), or until every leg is found.
                for (let i = 0; i < (target.scrolls || cfg.scrolls); i++) {
                    if (target.until && i % 5 === 4 && await target.until(collected, page)) break;
                    const moved = await page.evaluate(scrollStep);
                    await settleAfterScroll(page);
                    const texts = addRead(await page.evaluate(collectPage, cfg.selectors || null));
                    await notePlace(texts);
                    collected.screens++;
                    if (target.progress) target.progress({ screens: collected.screens, rows: collected.cards.length + collected.tables.length + collected.configured.length });
                    quiet = texts.length ? 0 : quiet + 1;
                    if (!moved || quiet >= (target.scrolls ? 4 : 2)) break;
                }
                collected.readMs = Date.now() - started;
                collected.passwordField = await page.evaluate(() => Boolean(document.querySelector('input[type="password"]')));
                page.off('response', onResponse);
                if (looksSignedOut(page, collected)) signInNeeded(page, browser);
                state.signedIn = true;
                const extra = onPage && nav ? await onPage(page, { nav, collected, target }) : null;
                pages.push({ kind: target.kind, url: target.url, collected, nav, extra });
                if (snapshot) {
                    fs.mkdirSync(files.snapshots, { recursive: true });
                    const base = path.join(files.snapshots, `${new Date().toISOString().replace(/[:.]/g, '-')}-${target.kind}`);
                    fs.writeFileSync(`${base}.html`, await page.content());
                    writeJson(`${base}.json`, { collected, api });
                    saved.push(`${base}.html`, `${base}.json`);
                }
            }
        } finally {
            browser.page.off('response', count429);
            if (limited429 >= 2) coolDown();
            await browser.done();
        }
        return { pages, saved };
    }

    // Throws: Outlier sent the scan to its sign-in page.
    function signInNeeded(page, browser) {
        state.signedIn = false;
        // Redirected to sign in: leave that page open in the live view to sign in there.
        if (browser.shared && shared.manager.pause(SESSION, page, 'Outlier asked to sign in.')) {
            page.__codevKeep = true;
            throw new Error('Outlier asked to sign in. The Outlier browser is paused on the sign-in page in the live view (🖥️ Browse): sign in there, then run the scrape again.');
        }
        throw new Error('Outlier asked to sign in. Click "Sign in to Outlier", sign in once in the window that opens, then close it.');
    }

    // Opens url and fails with a plain reason when it's a dead link or a parked
    // "domain for sale" page instead of the site.
    // pausable: the page is in the shared "@outlier" browser, which then stays open on
    // the bad page, paused for the user in the live view, instead of closing.
    async function gotoChecked(page, url, { pausable = false } = {}) {
        let response;
        let problem = '';
        try { response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }); } catch (err) {
            problem = `Couldn't open ${url}: ${advice(await checkPage(page, null, { error: err }), url)}`;
        }
        if (!problem) {
            const check = await checkPage(page, response);
            if (!check.ok) problem = `${url} isn't a working page. ${advice(check, url)}`;
        }
        if (!problem) return response;
        if (pausable && shared && shared.manager.pause(SESSION, page, problem)) {
            page.__codevKeep = true;
            throw new Error(`${problem} The Outlier browser is paused on that page in the live view (🖥️ Browse): fix it there or under Pages, then run the scrape again.`);
        }
        throw new Error(`${problem} Fix it under Pages in the Outlier view.`);
    }

    // Reads the page open in a browser right now (the user's own browsing in the
    // live view, or an agent's browser), adds its props to the latest read and
    // re-scores. agentId defaults to the signed-in Outlier browser.
    async function readOpenPage({ agentId = SESSION, kind = 'props', merge = true } = {}) {
        if (!shared) throw new Error('Reading an open page needs the browser service (playwright-core).');
        if (merge && state.busy && state.busy !== 'signin' && Date.now() - busyBeat <= STALE_BUSY_MS) throw new Error(`The Outlier browser is busy (${state.busy}). Try again in a moment.`);
        const session = shared.manager.peek(String(agentId));
        if (!session || !session.page || session.page.isClosed()) {
            throw new Error(agentId === SESSION ? 'The Outlier browser isn\'t open. Open it in the live view first, or run a scrape.' : `${agentId} has no browser open.`);
        }
        const page = session.page;
        const collected = await page.evaluate(collectPage, config().selectors || null);
        const pageKind = ['props', 'odds', 'slips', 'history'].includes(kind) ? kind : 'props';
        const parsed = parseCollected([{ kind: pageKind, url: page.url(), collected }]);
        if (!merge) return parsed;
        mergeIntoScrape(parsed);
        const settledNow = settleFromResults(parsed.results);
        if (settledNow) await learn();
        const result = await analyze();
        recordPrices(result);
        state.lastRun = new Date().toISOString();
        return { ...parsed, settled: settledNow };
    }

    // ---- free market odds ----

    const MARKET_KEYS = ['enabled', 'sports', 'regions', 'main_markets', 'prop_markets', 'max_prop_events', 'min_minutes_between', 'reserve_credits'];

    function setMarketConfig(update = {}) {
        const current = readJson(files.marketConfig, {});
        const next = { ...current, odds_api: { ...(current.odds_api || {}) }, espn: { ...(current.espn || {}) } };
        const list = v => (Array.isArray(v) ? v : String(v || '').split(/[\s,]+/)).map(x => String(x).trim()).filter(x => /^[a-z0-9_/\-]+$/i.test(x));
        for (const [key, value] of Object.entries(update.odds_api || {})) {
            if (!MARKET_KEYS.includes(key)) continue;
            if (key === 'enabled') next.odds_api.enabled = Boolean(value);
            else if (key === 'regions') next.odds_api.regions = list(value).join(',') || 'us';
            else if (['sports', 'main_markets', 'prop_markets'].includes(key)) next.odds_api[key] = list(value);
            else if (Number.isFinite(Number(value)) && Number(value) >= 0) next.odds_api[key] = Number(value);
        }
        if (update.espn) {
            if ('enabled' in update.espn) next.espn.enabled = Boolean(update.espn.enabled);
            if ('leagues' in update.espn) next.espn.leagues = list(update.espn.leagues);
        }
        if (update.sharp_books) next.sharp_books = list(update.sharp_books).map(b => b.toLowerCase());
        writeJson(files.marketConfig, next);
        return next;
    }

    // Public odds-comparison pages, read with a fresh signed-out browser (never
    // the Outlier profile), parsed the same way as Outlier's own pages.
    async function readPublicBoards(urls) {
        if (!urls.length) return [];
        if (!playwright) throw new Error('Reading public boards needs playwright-core (npm install).');
        let browser;
        for (const candidate of launchCandidates()) {
            try { browser = await playwright.chromium.launch({ headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, ...candidate.options }); break; } catch { /* next */ }
        }
        if (!browser) throw new Error('No browser could start to read the public boards.');
        const boards = [];
        try {
            const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, acceptDownloads: false });
            await context.route(url => isLoopback(url.hostname) && blocked.has(url.port || '80'), route => route.abort('blockedbyclient'));
            const page = await context.newPage();
            for (const url of urls) {
                try {
                    await gotoChecked(page, url);
                    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
                    await page.waitForTimeout(config().settleMs);
                    const collected = await page.evaluate(collectPage, null);
                    const { props } = parseCollected([{ kind: 'odds', collected }]);
                    boards.push({ source: new URL(url).hostname, url, props });
                } catch (err) {
                    boards.push({ source: new URL(url).hostname, url, props: [], error: String(err.message).split('\n')[0] });
                }
            }
        } finally {
            await browser.close().catch(() => {});
        }
        return boards;
    }

    const market = (args, extra = {}) => runPython([args[0], '--db', files.marketDb, '--config', files.marketConfig, ...args.slice(1)],
        { python, script: MARKET, ...extra });

    // Free feeds, then public boards, into market.db; then the summary for the view.
    async function refreshMarket() {
        const report = { at: new Date().toISOString(), feeds: [], boards: [] };
        try {
            await market(['fetch', '--out', files.marketFetch], { env: { ODDS_API_KEY: oddsApiKey || '' } });
            report.feeds = (readJson(files.marketFetch, {}).feeds) || [];
        } catch (err) {
            report.feeds.push({ error: err.message });
        }
        try {
            const boards = await readPublicBoards(config().publicBoards || []);
            if (boards.length) {
                writeJson(files.boards, boards);
                await market(['ingest', '--input', files.boards, '--out', files.marketFetch]);
            }
            report.boards = boards.map(b => ({ source: b.source, props: b.props.length, error: b.error }));
        } catch (err) {
            report.boards.push({ error: err.message });
        }
        await market(['summary', '--out', files.marketSummary]);
        state.market = report;
        return report;
    }

    async function marketRefreshRoute() {
        const held = claim('market');
        try {
            await refreshMarket();
            if (fs.existsSync(files.scrape)) {
                await market(['enrich', '--input', files.scrape, '--out', files.scrape]);
                recordPrices(await analyze());
            }
            return snapshotState();
        } finally {
            release(held);
        }
    }

    // A path inside the project folder (relative to it), or an error for one that leaves it.
    function inWorkspace(rel, { relative = false } = {}) {
        const text = String(rel || '').trim().replace(/\\/g, '/');
        if (!text || path.isAbsolute(text) || text.split('/').includes('..')) throw new Error(`Use a path inside the project folder: ${rel}`);
        if (relative) return text;
        const root = getWorkspace();
        if (!root) return null;
        return path.join(root, text);
    }

    async function analyze() {
        await runPython(['analyze', '--input', files.scrape, '--weights', files.weights, '--out', files.result,
            '--history', files.history, '--market-log', files.marketLog], { python });
        const result = readJson(files.result, null);
        dumpBoard(result);
        return result;
    }

    // The board as structured JSON in the project folder, for other tools and agents.
    let lastDump = null;
    function dumpBoard(result) {
        const target = config().boardDump ? inWorkspace(config().boardDump) : null;
        if (!target || !result) return null;
        const scrapeFile = readJson(files.scrape, {});
        try {
            writeJson(target, {
                exportedAt: new Date().toISOString(), source: 'outlier', scrapedAt: scrapeFile.scrapedAt || null,
                props: scrapeFile.props || [], injuries: scrapeFile.injuries || [],
                strategy: result.strategy, counts: result.counts,
                legs: result.legs.map(l => ({ id: l.id, player: l.player, market: l.market, line: l.line, side: l.side, team: l.team, game: l.game,
                    tier: l.tier, route: l.route, rejected: l.rejected, metrics: l.metrics })),
                tickets: result.tickets, underLegs: result.underLegs, slips: result.slips, notes: result.notes,
                note: 'Estimates from public prices and recent games, not guarantees.'
            });
            lastDump = { path: target, at: new Date().toISOString() };
        } catch (err) {
            log(`[Outlier] Couldn't write the board dump to ${target}: ${err.message}`);
        }
        return lastDump;
    }

    // Reads a board saved as JSON: CoDev's own dump or scrape ({ props }), a list of
    // props, or what the page collector returns ({ cards, tables } or [{ collected }]).
    // Its props join the latest read and everything is re-scored.
    async function importBoard(file) {
        const raw = readJson(file, undefined);
        if (raw === undefined) throw new Error(`Couldn't read ${path.basename(file)} as JSON.`);
        let parsed;
        if (Array.isArray(raw) && raw.every(p => p && p.collected)) parsed = parseCollected(raw);
        else if (raw && !Array.isArray(raw) && (raw.cards || raw.tables)) parsed = parseCollected([{ kind: 'props', url: raw.url, collected: raw }]);
        else {
            const list = Array.isArray(raw) ? raw : (raw && raw.props) || [];
            const props = list.filter(p => p && typeof p.player === 'string' && Number.isFinite(Number(p.line)))
                .map(p => ({ ...p, line: Number(p.line), side: p.side || 'over', odds: Array.isArray(p.odds) ? p.odds : [], id: p.id || propId(p) }));
            parsed = { props, injuries: Array.isArray(raw && raw.injuries) ? raw.injuries : [], results: [], pages: [] };
        }
        if (!parsed.props.length) throw new Error(`${path.basename(file)} has no props CoDev can read (each needs a player and a line).`);
        mergeIntoScrape(parsed);
        const result = await analyze();
        recordPrices(result);
        state.lastRun = new Date().toISOString();
        state.lastImport = { file: path.basename(file), props: parsed.props.length, at: state.lastRun };
        log(`[Outlier] Imported ${parsed.props.length} prop(s) from ${path.basename(file)}.`);
        return { props: parsed.props.length, result };
    }

    // Watches importDir: a board JSON saved there (not CoDev's own dump) is imported.
    let importWatch = null;
    const imported = new Map();   // file -> mtime already read
    function watchImports() {
        if (importWatch) { importWatch.close(); importWatch = null; }
        const cfg = config();
        const dir = cfg.autoImport && cfg.importDir ? inWorkspace(cfg.importDir) : null;
        if (!dir) return;
        try { fs.mkdirSync(dir, { recursive: true }); } catch { return; }
        const dumpPath = cfg.boardDump ? path.resolve(inWorkspace(cfg.boardDump)) : '';
        const timers = new Map();
        const consider = name => {
            if (!/\.json$/i.test(name)) return;
            const file = path.join(dir, name);
            if (path.resolve(file) === dumpPath) return;
            clearTimeout(timers.get(file));
            // Wait for the file to finish writing.
            timers.set(file, setTimeout(async () => {
                let mtime;
                try { mtime = fs.statSync(file).mtimeMs; } catch { return; }
                if (imported.get(file) === mtime) return;
                imported.set(file, mtime);
                if (state.busy) return;
                try { await importBoard(file); } catch (err) { state.lastError = err.message; log(`[Outlier] ${err.message}`); }
            }, 800));
        };
        try {
            importWatch = fs.watch(dir, (event, name) => { if (name) consider(String(name)); });
            importWatch.unref?.();
        } catch (err) { log(`[Outlier] Can't watch ${dir}: ${err.message}`); }
    }

    // After each scrape: log every prop's price with the time, and move the
    // closing price of each open leg you played to the latest one. Props come
    // off the board at the start, so the last price seen is the close.
    function recordPrices(result, at = new Date().toISOString()) {
        if (!result) return;
        const market = readJson(files.marketLog, {});
        for (const leg of result.legs) {
            const m = leg.metrics || {};
            if (m.consensus == null) continue;
            const seen = market[leg.id] || (market[leg.id] = { firstSeen: at, openPrice: m.consensus, points: [] });
            // A price logged with an earlier time never moves lastSeen back, or the
            // week cutoff below would drop a prop that was just on the board.
            if (!seen.lastSeen || Date.parse(at) > Date.parse(seen.lastSeen)) seen.lastSeen = at;
            const last = seen.points[seen.points.length - 1];
            if (!last || last.price !== m.consensus) seen.points.push({ at, price: m.consensus, fair: m.fairProb });
            if (seen.points.length > 60) seen.points.splice(0, seen.points.length - 60);
        }
        // Forget props not seen for a week.
        const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
        for (const [id, seen] of Object.entries(market)) if (Date.parse(seen.lastSeen) < cutoff) delete market[id];
        writeJson(files.marketLog, market);

        const byId = new Map(result.legs.map(l => [l.id, l]));
        const data = history();
        let changed = false;
        for (const entry of data.entries) {
            for (const leg of entry.legs) {
                const now = byId.get(leg.id);
                if (leg.result || !now || now.metrics.consensus == null) continue;
                leg.closePrice = now.metrics.consensus;
                leg.closeFair = now.metrics.fairProb;
                leg.closeAt = at;
                changed = true;
            }
        }
        if (changed) writeJson(files.history, data);
    }

    // Bankroll and entry sizes live in weights.json with the filters.
    async function setStrategy(update = {}) {
        const weights = readJson(files.weights, {});
        const b = update.bankroll || {};
        const bankroll = { ...(weights.bankroll || {}) };
        const num = (v, lo, hi) => (Number.isFinite(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : undefined);
        for (const [key, lo, hi] of [['units', 0.01, 1e9], ['kelly_fraction', 0, 1], ['max_stake_pct', 0, 1], ['drawdown_cut', 0.01, 1]]) {
            if (b[key] !== undefined) {
                const value = num(b[key], lo, hi);
                if (value === undefined) throw new Error(`${key} must be between ${lo} and ${hi}.`);
                bankroll[key] = value;
            }
        }
        weights.bankroll = bankroll;
        if (Array.isArray(update.sizes)) {
            const sizes = update.sizes.map(Number).filter(n => n === 4 || n === 6);
            if (!sizes.length) throw new Error('Pick 4-leg, 6-leg or both.');
            weights.slips = { ...(weights.slips || {}), sizes };
        }
        // sharp: -130+ juice, L5 >= 70%, high floor. consistency: -119 standard juice,
        // 60-75% hit rate, verified rolling 3-5 game baseline, minutes floor.
        if (update.strategy !== undefined) {
            if (!['sharp', 'consistency'].includes(update.strategy)) throw new Error('Strategy is sharp or consistency.');
            weights.strategy = update.strategy;
        }
        if (update.consistency) {
            const c = { ...(weights.consistency || {}) };
            for (const [key, lo, hi] of [['target_juice', 100, 200], ['juice_band', 0, 50], ['hit_rate_min', 0, 1], ['hit_rate_max', 0, 1], ['min_minutes', 0, 60], ['min_edge', 0, 0.3]]) {
                if (update.consistency[key] === undefined) continue;
                const value = num(update.consistency[key], lo, hi);
                if (value === undefined) throw new Error(`${key} must be between ${lo} and ${hi}.`);
                c[key] = value;
            }
            if (c.hit_rate_min !== undefined && c.hit_rate_max !== undefined && c.hit_rate_min > c.hit_rate_max) throw new Error('The hit-rate band\'s low end is above its high end.');
            weights.consistency = c;
        }
        // Players ruled out that the pages didn't show: [{ player, team, usage }] (usage 0-1 or a percent).
        if (Array.isArray(update.ruledOut)) {
            const manual = update.ruledOut.slice(0, 40).map(o => ({
                player: String((o && o.player) || '').trim().slice(0, 60),
                team: String((o && o.team) || '').trim().toUpperCase().slice(0, 6) || null,
                usage: o && o.usage !== undefined && o.usage !== '' && Number.isFinite(Number(o.usage)) && Number(o.usage) > 0 && Number(o.usage) <= 100 ? Number(o.usage) : null
            })).filter(o => o.player);
            weights.vacuum = { ...(weights.vacuum || {}), manual_out: manual };
        }
        // The under value engine: { enabled, min_signals (1-4), min_edge (0-0.3) }.
        if (update.under) {
            const u = { ...(weights.under || {}) };
            if (update.under.enabled !== undefined) u.enabled = update.under.enabled === true;
            for (const [key, lo, hi] of [['min_signals', 1, 4], ['min_edge', 0, 0.3]]) {
                if (update.under[key] === undefined) continue;
                const value = num(update.under[key], lo, hi);
                if (value === undefined) throw new Error(`under ${key} must be between ${lo} and ${hi}.`);
                u[key] = key === 'min_signals' ? Math.round(value) : value;
            }
            weights.under = u;
        }
        if (Array.isArray(update.ticketSizes)) {
            const sizes = [...new Set(update.ticketSizes.map(Number).filter(n => n >= 4 && n <= 6))].sort();
            if (!sizes.length) throw new Error('Pick ticket sizes from 4 to 6 legs.');
            weights.tickets = { ...(weights.tickets || {}), sizes };
        }
        writeJson(files.weights, weights);
        if (fs.existsSync(files.scrape)) await analyze();
        return snapshotState();
    }

    // Adds props (and injuries, results, pages) to the latest read; a prop seen again replaces the old one.
    function mergeIntoScrape({ props = [], injuries = [], results = [], pages = [] }) {
        const previous = readJson(files.scrape, null);
        const byId = new Map(((previous && previous.props) || []).map(p => [p.id, p]));
        for (const prop of props) byId.set(prop.id, prop);
        const outs = new Map([...((previous && previous.injuries) || []), ...injuries].map(o => [o.player.toLowerCase(), o]));
        writeJson(files.scrape, { scrapedAt: new Date().toISOString(), source: 'outlier', props: [...byId.values()], injuries: [...outs.values()],
            results: [...((previous && previous.results) || []), ...results],
            pages: [...((previous && previous.pages) || []), ...pages] });
    }

    // Passive capture in the signed-in browser while the user scrolls it (capture.js).
    // New props go to a scratchpad and into the latest read, re-scored at most every
    // ANALYZE_EVERY_MS so a fast scroll doesn't start the analysis on every drain.
    const ANALYZE_EVERY_MS = 15000;
    let analyzeTimer = null;
    let lastCaptureAnalyze = 0;
    const capture = createCapture({
        getSession: () => (shared ? shared.manager.peek(SESSION) : null),
        parse: (text, url) => parseText(text, { url }),
        log,
        onProps: props => {
            mergeIntoScrape({ props });
            if (analyzeTimer) return;
            const wait = Math.max(0, lastCaptureAnalyze + ANALYZE_EVERY_MS - Date.now());
            analyzeTimer = setTimeout(async () => {
                analyzeTimer = null;
                lastCaptureAnalyze = Date.now();
                if (state.busy) return;
                try { recordPrices(await analyze()); } catch (err) { state.lastError = err.message; }
            }, wait);
            analyzeTimer.unref?.();
        }
    });

    async function importFile({ file } = {}) {
        const target = inWorkspace(file);
        if (!target) throw new Error('Connect a project folder first: board files are read from it.');
        await importBoard(target);
        return snapshotState();
    }

    async function setCapture({ on, clear = false } = {}) {
        if (!shared) throw new Error('Passive capture needs the browser service (playwright-core).');
        if (clear) capture.clear();
        if (on === true) await capture.start();
        else if (on === false) capture.stop();
        return snapshotState();
    }

    // keep: legs the user listed ({ player, stat }): only those props are audited.
    async function scrape({ pages: only = null, keep = null, onPage = null } = {}) {
        checkCooldown();
        const held = claim('scrape');
        try {
            const { pages } = await visitPages({ pages: only, onPage });
            const parsed = parseCollected(pages);
            // One game asked for: only its props go into the tickets.
            const nav = pages.find(p => p.nav);
            if (nav && nav.nav.teams) parsed.props = onlyGame(parsed.props, nav.nav.teams);
            if (keep) parsed.props = keepLegs(parsed.props, keep);
            writeJson(files.scrape, { scrapedAt: new Date().toISOString(), source: 'outlier', ...parsed });
            const settledNow = settleFromResults(parsed.results);
            if (settledNow) await learn();
            // Cross-reference with the free feeds and public boards; a feed
            // that's down never stops the scrape.
            if (config().market !== false) {
                try {
                    await refreshMarket();
                    await market(['enrich', '--input', files.scrape, '--out', files.scrape]);
                } catch (err) {
                    state.market = { ...(state.market || {}), error: err.message };
                }
            }
            // The board read stands even when the Python audit can't run (Python
            // missing, a script error): the hit-rate finder and the list research work
            // from the read itself.
            let result = null;
            try {
                result = await analyze();
                recordPrices(result);
                state.analysisError = null;
            } catch (err) {
                state.analysisError = err.message;
                log(`[Outlier] The audit didn't run: ${err.message}`);
            }
            state.lastRun = new Date().toISOString();
            log(`[Outlier] Read ${parsed.props.length} prop(s) from ${pages.length} page(s); ${result ? result.counts.slips : 0} entr(ies) recommended.`);
            return { ok: true, pages: parsed.pages, settled: settledNow, navigated: nav ? nav.nav.steps : null, extra: nav ? nav.extra : null };
        } catch (err) {
            state.lastError = err.message;
            throw err;
        } finally {
            release(held);
        }
    }

    // One player's Market Details / player card, or one game's page (Games tab),
    // read as text for an agent. Reaches it like the scan (tabs, game card, then
    // the player's name) and clicks nothing else.
    async function research({ url = null, section, sport, market, game, player } = {}) {
        checkCooldown();
        const held = claim('research');
        try {
            const cfg = config();
            const start = url || boardStart(sport);
            const browser = await openForVisit(cfg);
            try {
                const page = browser.page;
                await gotoChecked(page, start, { pausable: browser.shared });
                await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
                await page.waitForTimeout(cfg.settleMs);
                const signedOut = await page.evaluate(() => Boolean(document.querySelector('input[type="password"]')));
                if (looksSignedOut(page, { passwordField: signedOut })) signInNeeded(page, browser);
                // Without a player it's the game's own page, on the Games tab.
                const nav = await navigate(page, { section: section || (player || !game ? undefined : 'Games'), sport, market, game, player },
                    { settleMs: cfg.settleMs, onProps: rememberProps });
                const steps = [...nav.steps];
                if (player) steps.push(await openPlayer(page, player, { settleMs: cfg.settleMs }));
                const text = await readDetails(page);
                // A player's card: each of its tabs too (Supporting Stats, Game Log, Splits...).
                const games = player ? await readBars(page).catch(() => []) : [];
                const tabs = player ? await readCardTabs(page, { settleMs: Math.min(cfg.settleMs, 1200), known: text }) : [];
                const without = player ? await readWithout(page, { player, text: [text, ...tabs.map(t => t.text)].join('\n'), settleMs: Math.min(cfg.settleMs, 1200), known: text }).catch(() => []) : [];
                const opportunity = player ? opportunityLine(cardNumbers([text, ...tabs.map(t => t.text)].join('\n'))) : '';
                state.signedIn = true;
                const log = games.length ? `Game log (oldest first): ${games.map(g => `${g.date ? `${g.date} ` : ''}${g.opp ? `${g.opp} ` : ''}${g.value}${Number.isFinite(g.minutes) ? ` (${g.minutes} min)` : ''}`).join(', ')}` : '';
                return { steps, url: page.url(), text: [log, opportunity ? `Minutes & opportunity: ${opportunity}` : '', text, ...tabs.map(t => `${t.tab}:\n${t.text}`), ...without.map(w => `Without ${w.without}:\n${w.text}`)].filter(Boolean).join('\n\n') };
            } finally {
                await browser.done();
            }
        } catch (err) {
            state.lastError = err.message;
            throw err;
        } finally {
            release(held);
        }
    }

    // Where a visit that navigates starts: the props board reached last time (so
    // Outlier's own reopen on +EV is skipped), else the configured props page.
    // With a sport on Outlier itself, that sport's board by its address
    // (app.outlier.bet/NBA/props), unless the remembered board is already that sport's.
    function boardStart(sport = null) {
        if (!state.propsUrl) {
            try { state.propsUrl = fs.readFileSync(files.propsUrl, 'utf8').trim() || null; } catch { /* none yet */ }
        }
        const start = state.propsUrl || ((config().pages || []).find(p => p.kind === 'props') || {}).url || 'https://app.outlier.bet/';
        const direct = sport && sportPropsPath(sport);
        if (!direct) return start;
        try {
            const url = new URL(start);
            if (!/(^|\.)outlier\.bet$/i.test(url.hostname)) return start;
            return url.pathname.toLowerCase().startsWith(direct.toLowerCase()) ? start : url.origin + direct;
        } catch { return start; }
    }

    // Opens the page for a visit that navigates: the start address, waits for it,
    // stops at a sign-in page.
    async function openAt(page, browser, url, cfg) {
        await gotoChecked(page, url, { pausable: browser.shared });
        await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(cfg.settleMs);
        const signedOut = await page.evaluate(() => Boolean(document.querySelector('input[type="password"]')));
        if (looksSignedOut(page, { passwordField: signedOut })) signInNeeded(page, browser);
    }

    // Player cards read lately, by leg: asking again within CARD_TTL_MS reuses them
    // instead of opening Outlier again.
    // Kept on disk too: after a crash or restart, asking again picks up the cards
    // already read instead of opening every one again.
    // A card's game log, minutes, usage and matchup only change after games, so a card
    // read today is reused all day (up to 18 hours, never past midnight); lines and
    // odds still come fresh from each run's board read.
    const CARD_TTL_MS = 18 * 60 * 60 * 1000;
    const fresh = c => Boolean(c) && Date.now() - c.at < CARD_TTL_MS && new Date(c.at).toDateString() === new Date().toDateString();
    // How many times Outlier may say 429 in one run before the cards stop (each one waited out).
    const MAX_429 = 6;
    const CARD_DEADLINE_MS = 6 * 60 * 1000;
    // The in-card tabs stop after this long on one card, so the card is kept (not cut by the deadline).
    const SUB_TAB_BUDGET_MS = 4 * 60 * 1000;
    const cards = new Map(Object.entries(readJson(files.cards, {})).filter(([, c]) => fresh(c)));
    const saveCards = () => {
        try { writeJson(files.cards, Object.fromEntries([...cards].filter(([, c]) => fresh(c)))); } catch { /* kept in memory */ }
    };
    // A 1st-quarter leg's card is another than the full game's.
    const cardKey = leg => `${normWords(leg.player)}|${periodOf(leg.stat) ? `${periodOf(leg.stat)} ` : ''}${statWords(leg.stat)[0] || ''}`;
    // The cards read lately for these legs, counted at each leg's own line (null when unread).
    const cardsFor = legs => legs.map(leg => {
        const c = cards.get(cardKey(leg));
        return fresh(c) && cardFor(c.text, leg.player) ? { ...c, atLine: hitsAtLine(c.games, leg.line, leg.side) } : null;
    });

    // The legs' player cards on the game's board page, which is open: the legs the
    // board shows, best board hit rate first, at most maxCards. It clicks the name
    // and closes the card with Escape, never reloading between legs; it waits
    // paceMs between cards and backs off when Outlier answers 429 (too many
    // requests), stopping the cards after a third one.
    // restore(): brings the board back if a card replaced it (twice at most).
    async function researchLegs(page, legs, { boardProps = [], places = [], settleMs = 1500, maxCards = 12, paceMs = 10000, clickPaceMs = 3000, backoffMs = [90000, 120000, 180000, 240000], restore = null, fresh: forceFresh = false } = {}) {
        let restores = 0;
        const results = new Map();
        let limited = 0;
        let seen429 = 0;
        const on429 = response => { if (response.status() === 429 && !thirdParty(response.url())) seen429++; };
        page.on('response', on429);
        const host = (() => { try { return new URL(page.url()).hostname; } catch { return ''; } })();
        try {
            const onBoard = keepLegs(boardProps, legs);
            const rate = leg => {
                const his = keepLegs(onBoard, [leg]);
                return Math.max(0, ...his.map(p => Math.max(p.hitRates && p.hitRates.l10 || 0, p.hitRates && p.hitRates.l5 || 0)));
            };
            // The legs whose own market (stat and quarter or half) is on the board first; a
            // leg shown only for another stat comes after, and not once Outlier says 429.
            // Every leg gets looked up: one whose market isn't on the board is searched
            // for by name (Outlier's search box) before it is called missing.
            const order = legs.map((leg, i) => {
                const his = keepLegs(onBoard, [leg]);
                return { leg, i, rate: rate(leg), shown: his.length > 0, own: !boardProps.length || his.some(p => sameMarket(p.market, leg.stat)) };
            }).sort((x, y) => (y.own - x.own) || (y.shown - x.shown) || (y.rate - x.rate));
            let canSearch = true;
            // Each 429 doubles the pause between cards (up to 30s), so the run slows down
            // and keeps going instead of being cut off.
            let pace = paceMs;
            let opened = 0;
            let last = 0;
            for (const { leg, i, own, shown } of order) {
                const cached = cards.get(cardKey(leg));
                // A card read earlier is reused only when it really is his (an older run
                // could have saved another player's card under his name).
                if (!forceFresh && fresh(cached) && cardFor(cached.text, leg.player)) { results.set(i, { ...cached, atLine: hitsAtLine(cached.games, leg.line, leg.side), cached: true }); continue; }
                // A stat Outlier shows for nobody on this board (2PT attempted, triple
                // doubles...): no card is opened for it, and the answer says so up front.
                if (boardProps.length >= 40 && !boardProps.some(p => sameMarket(p.market, leg.stat))) {
                    results.set(i, { error: `Outlier shows no ${leg.stat || 'such'} props for anyone on this board, so his card wasn't opened`, unsupported: true, props: [] });
                    continue;
                }
                if (opened >= maxCards) break;
                if (limited >= MAX_429) break;
                // Pace the cards, and wait out a 429 before the next one.
                const wait = Math.max(0, pace - (Date.now() - last));
                if (wait) await page.waitForTimeout(wait);
                if (seen429) {
                    limited++;
                    seen429 = 0;
                    // Slower from here on: at least 2.5x the usual pause, doubling with each 429.
                    pace = Math.min(45000, Math.max(pace * 2, paceMs * 2.5));
                    if (limited >= MAX_429) break;
                    state.progress = `Outlier asked to slow down: waiting ${Math.round(backoffMs[Math.min(limited - 1, backoffMs.length - 1)] / 1000)}s`;
                    log(`[Outlier] ${state.progress}`);
                    await page.waitForTimeout(backoffMs[Math.min(limited - 1, backoffMs.length - 1)]);
                    // Outlier's own page keeps refreshing while CoDev waits; those 429s
                    // aren't CoDev's and don't count against the next card.
                    seen429 = 0;
                }
                const cardName = `Card ${opened + 1} of ${Math.min(order.length, maxCards)}: ${leg.player}${leg.stat ? ` ${leg.stat}` : ''}`;
                const step = what => { state.progress = `${cardName}, ${what}`; log(`[Outlier] ${state.progress}`); };
                let place = own ? placeOf(places, leg.player) : null;
                // His props found by searching his name, for matching the exact prop and
                // for saying which ones Outlier has when the user's isn't there.
                let searched = null;
                let found = [];
                if (!place && canSearch) {
                    step('searching Outlier for him by name');
                    searched = await withDeadline(searchPlayer(page, leg.player, { settleMs }), 30000, 'search').catch(() => null);
                    if (!searched) canSearch = false;
                    else {
                        const read = await page.evaluate(collectPage, config().selectors || null).catch(() => null);
                        const name = normWords(leg.player);
                        found = read ? parseCollected([{ kind: 'props', url: page.url(), collected: read }]).props.filter(p => sameName(p.player, name)) : [];
                    }
                }
                // Not on the board and nothing when searched: nothing to open.
                if (!place && !shown && !found.length) {
                    if (searched) await clearSearch(page);
                    results.set(i, { error: searched ? 'searched Outlier for him: no props listed' : 'not on Outlier\'s board', searched: Boolean(searched), props: [] });
                    continue;
                }
                if (!own && limited) { if (searched) await clearSearch(page); results.set(i, { error: 'his card was left for later (Outlier said 429)', searched: Boolean(searched), props: found }); continue; }
                step(place ? 'jumping to his row on the board' : searched ? 'opening his card from the search' : 'looking for his row on the board');
                last = Date.now();
                opened++;
                // One card at most CARD_DEADLINE_MS: a page that stops answering can't stall the run.
                try {
                    await withDeadline((async () => {
                    let label;
                    try {
                        label = await openPlayer(page, leg.player, { settleMs, stat: leg.stat, line: leg.line, place });
                    } catch (err) {
                        // He's on the board, so the last card replaced it: the board once more.
                        if (!restore || restores >= 2 || opened === 1) throw err;
                        restores++;
                        await page.waitForTimeout(paceMs);
                        await restore();
                        label = await openPlayer(page, leg.player, { settleMs, stat: leg.stat, line: leg.line });
                    }
                    step('reading the card');
                    const cardStart = Date.now();
                    const pace0 = clickPaceMs;
                    let text = await readDetails(page, { scrolls: 6, maxChars: 16000 });
                    // The card has to be his. Another player's card (the last one left open)
                    // is closed and his opened again once; then the leg is reported, never
                    // read from someone else's card.
                    // (A card that loaded while Outlier said 429 is empty, and handled below.)
                    if (!seen429 && !cardFor(text, leg.player)) {
                        step('that was another player\'s card: closing it and opening his again');
                        await closeCard(page, { settleMs: Math.min(settleMs, 1000) });
                        await page.waitForTimeout(pace0);
                        label = await openPlayer(page, leg.player, { settleMs, stat: leg.stat, line: leg.line });
                        text = await readDetails(page, { scrolls: 6, maxChars: 16000 });
                        if (!cardFor(text, leg.player)) throw new Error('the card Outlier opened was another player\'s, so it wasn\'t used');
                    }
                    // His card for another stat (its title names the stat): counted as that, not as this leg.
                    const shownStat = cardStat(text, leg.player);
                    if (shownStat && leg.stat && !sameMarket(shownStat, leg.stat) && !/another stat/.test(label)) label = `${label} (his card for another stat: ${shownStat}; no ${leg.stat} card opened)`;
                    // A card that loaded while Outlier said 429 is empty: not kept.
                    const emptied = seen429 > 0;
                    // Everything the card offers: each of its tabs (Supporting Stats,
                    // Game Log, Splits, Matchup, Injuries, Odds Movement...) read in turn,
                    // paced, and no more of them once Outlier says 429.
                    // Every click inside the card (alt lines, each tab, the with/without
                    // split) waits clickPaceMs first, twice that once Outlier has said 429,
                    // so a card's clicks don't land on Outlier in one burst.
                    const pace = limited > 0 ? Math.min(8000, clickPaceMs * 2) : clickPaceMs;
                    // The game-by-game bars (hovered, never clicked) and the alt lines,
                    // both against the user's line, then the tabs, then the split
                    // without a teammate who is out (it changes the whole card, so last).
                    if (!emptied) step('game-by-game bars');
                    const games = emptied ? [] : await readBars(page).catch(() => []);
                    if (!emptied && !seen429) step('alt lines');
                    const alt = emptied || seen429 ? null : await readAltLines(page, { line: leg.line, side: leg.side, settleMs: pace, known: text }).catch(() => null);
                    if (!emptied) step('every tab of the card');
                    const cardTabs = emptied ? [] : await readCardTabs(page, { settleMs: pace, max: 10, known: text, stop: () => seen429 > 0 });
                    // Then every small tab inside its sections (windows, Average/Median,
                    // positions, shot types, defense vs position, both teams' injuries).
                    if (!emptied && !seen429) step('every tab inside its sections');
                    const subTabs = emptied || seen429 ? [] : await readSubTabs(page, { settleMs: pace, known: [text, ...cardTabs.map(t => t.text)].join('\n'),
                        stop: () => seen429 > 0 || Date.now() - cardStart > SUB_TAB_BUDGET_MS }).catch(() => []);
                    const tabs = [...cardTabs, ...subTabs];
                    const tabText = tabs.map(t => t.text).join('\n');
                    if (!emptied && !seen429) step('with/without injured teammates');
                    const without = emptied || seen429 ? [] : await readWithout(page, { player: leg.player, text: `${text}\n${tabText}`, settleMs: pace, known: `${text}\n${tabText}` }).catch(() => []);
                    const all = [text, tabText].join('\n');
                    if (emptied) {
                        results.set(i, { error: 'Outlier said too many requests' });
                    } else {
                        const read = { at: Date.now(), opened: label, summary: legSummary(all), text, tabs, numbers: cardNumbers(all),
                            games, atLine: hitsAtLine(games, leg.line, leg.side), alt, without };
                        cards.set(cardKey(leg), read);
                        saveCards();
                        results.set(i, { ...read, found: place ? 'jumped to his row' : searched ? 'searched his name' : 'searched the board', searched: Boolean(searched), props: found });
                    }
                    })(), CARD_DEADLINE_MS, 'his card took too long to read, so CoDev moved on');
                } catch (err) {
                    results.set(i, { error: err.message.split(' (http')[0].split(' on that Outlier board')[0], searched: Boolean(searched), props: found });
                }
                // Close the card where the board stays (a panel or the same page with
                // ?market=…): Escape, then the card's own × if it's still open; never a
                // reload or a trip back through history.
                await closeCard(page, { settleMs: 400 });
                if (searched) await clearSearch(page);
            }
            const unread = order.filter(({ leg, i }) => !results.has(i) && !cards.has(cardKey(leg))).length;
            // Cut short by 429s (it stopped opening cards): no more Outlier for a while.
            if (limited >= MAX_429 || (limited > 0 && order.length - opened > 0)) coolDown();
            return { results, limited: limited > 0, host, unread, skipped: Math.max(0, order.length - opened - [...results.values()].filter(r => r.cached).length) };
        } finally {
            page.off('response', on429);
        }
    }

    // Every leg on a list ({ player, stat, line, side }) in one visit: the game's
    // board is reached once, read and audited for just these legs, and the players'
    // cards are opened on that same page.
    async function researchList({ url = null, sport, game, day, legs = [], maxCards = 12, here = false, setFilters: wantFilters = true, fresh: wantFresh = false } = {}) {
        const nav = { ...Object.fromEntries(Object.entries({ sport, game, day }).filter(([, v]) => v)), player: legs[0] && legs[0].player };
        // Asked again after a crash or a restart: the board read a few minutes ago and
        // the cards already read are used as they are, and Outlier isn't opened again
        // when they cover every leg.
        const saved = readJson(files.scrape, null);
        const savedProps = saved && Date.now() - Date.parse(saved.scrapedAt) < 10 * 60 * 1000 ? saved.props || [] : [];
        const fresh = cardsFor(legs);
        if (!wantFresh && savedProps.length && legs.every(l => matchLeg(l, savedProps)) && fresh.every(Boolean)) {
            state.progress = null;
            return { steps: ['Props', 'saved read from a few minutes ago'], research: { results: new Map(fresh.map((c, i) => [i, { ...c, cached: true }])), limited: false, skipped: 0 } };
        }
        let research = null;
        // The user's own (filtered) page is read to its end. A full board isn't: after
        // BOARD_SCREENS screens CoDev stops scrolling and finds each leg still missing
        // by typing the player's name in Outlier's search box (one search per player),
        // instead of scrolling through thousands of props.
        const BOARD_SCREENS = 25;
        // The board is read to its end or until every leg is found, checking only the
        // rows read since the last check (a full re-parse each time froze the app).
        const found = new Set();
        const done = { cards: 0, tables: 0, configured: 0 };
        let searchable = null;
        const until = async (collected, page) => {
            const slice = { ...collected };
            for (const f of Object.keys(done)) { slice[f] = (collected[f] || []).slice(done[f]); done[f] = (collected[f] || []).length; }
            const props = parseCollected([{ kind: 'props', url: '', collected: slice }]).props;
            legs.forEach((l, i) => { if (!found.has(i) && matchLeg(l, props)) found.add(i); });
            if (found.size === legs.length) return true;
            // A whole board (not the user's filtered page): past BOARD_SCREENS, stop when
            // Outlier's search box is there; the legs still missing are searched by name.
            if (here || !page || (collected.screens || 0) < BOARD_SCREENS) return false;
            if (searchable === null) searchable = Boolean(await page.evaluate(markSearchBox).catch(() => null));
            return searchable;
        };
        const progress = ({ screens, rows }) => {
            state.progress = `Reading the ${sport || ''} board: screen ${screens}, ${rows.toLocaleString('en-US')} rows, ${found.size} of ${legs.length} legs seen`.replace('the  board', 'the board');
        };
        let boardRead = null;
        const run = await scrape({
            pages: [{ kind: 'props', url: url || boardStart(sport), nav, here, filters: wantFilters ? listFilters(legs) : null, scrolls: 400, until, progress }], keep: legs,
            onPage: async (page, { collected }) => {
                boardRead = { screens: collected.screens || 1, rows: collected.cards.length + collected.tables.length + collected.configured.length, seconds: Math.round((collected.readMs || 0) / 1000), legsSeen: found.size };
                const boardProps = parseCollected([{ kind: 'props', url: page.url(), collected }]).props;
                // The board without an open card's ?market=…&outcome=… in its address.
                const board = (() => { const u = new URL(page.url()); ['market', 'outcome', 'split'].forEach(k => u.searchParams.delete(k)); return u.href; })();
                const restore = async () => {
                    // On the user's own page a reload would wipe their filters: close the card only.
                    if (here) { await closeCard(page, { settleMs: 500 }); return; }
                    await page.goto(board, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
                    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
                    await navigate(page, nav, { settleMs: config().settleMs });
                };
                const cfg = config();
                // cardPaceMs: the wait between player cards (default 10s); clickPaceMs: the wait
                // before each click inside a card (default 3s). Both set lower only in tests.
                research = await researchLegs(page, legs, { boardProps, places: collected.places, settleMs: cfg.settleMs, maxCards, restore, fresh: wantFresh,
                    ...(Number.isFinite(cfg.cardPaceMs) ? { paceMs: cfg.cardPaceMs } : {}),
                    ...(Number.isFinite(cfg.clickPaceMs) ? { clickPaceMs: cfg.clickPaceMs } : {}),
                    ...(Array.isArray(cfg.backoffMs) ? { backoffMs: cfg.backoffMs } : {}) });
                return research;
            }
        });
        return { steps: run.navigated || [], board: boardRead, research: research || { results: new Map(), limited: false, skipped: 0 } };
    }

    // The filters for a list of legs: alt lines on, the whole odds range, every leg's
    // player ticked (so the board holds just their props instead of being scrolled
    // end to end), and the prop type when every leg is the same stat.
    function listFilters(legs) {
        const stats = [...new Set(legs.map(l => statWords(l.stat)[0]).filter(Boolean))];
        return { altLines: true, widenOdds: true, players: [...new Set(legs.map(l => l.player))],
            props: stats.length === 1 && legs.every(l => l.stat && !periodOf(l.stat)) ? [legs[0].stat, ...statWords(legs[0].stat)] : null };
    }

    // The best legs on Outlier by its own hit rates. Sets Outlier's filters first
    // (Hit Rate window and From %, Over or Under, the game, the prop type), so the
    // board holds only those legs and is read in a few screens, then ranks them and
    // builds the tickets (hit-rates.js). Within REUSE_MS of the last finder read of
    // the same board (or while Outlier is rate-limiting), that read is reused.
    const REUSE_MS = 10 * 60 * 1000;
    let lastFind = null;
    async function findHitRates({ url = null, sport, day, game, market, window = 'l5', min = 60, side = 'both', fresh = false } = {}) {
        const key = JSON.stringify([url, sport, day, game, market, window, min, side].map(v => String(v || '').toLowerCase()));
        const saved = readJson(files.scrape, null);
        const reusable = lastFind && lastFind.key === key && saved && saved.scrapedAt === lastFind.scrapedAt;
        const cooling = Date.now() < state.cooldownUntil;
        if (reusable && (cooling || (!fresh && Date.now() - lastFind.at < REUSE_MS))) {
            return { steps: [...lastFind.steps, `the same read from ${new Date(lastFind.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })} (reused${cooling ? ': Outlier is rate-limiting' : ''})`], props: saved.props || [], injuries: saved.injuries || [] };
        }
        const nav = Object.fromEntries(Object.entries({ sport, day, game, market }).filter(([, v]) => v && String(v).trim()).map(([k, v]) => [k, String(v).trim()]));
        const filters = { altLines: false, widenOdds: false, hitRate: { window, from: min }, side: side === 'over' || side === 'under' ? side : null };
        // A board filtered to the legs is short; this is a ceiling, not a target.
        const run = await scrape({ pages: [{ kind: 'props', url: url || boardStart(sport), nav, filters, scrolls: 80 }] });
        const read = readJson(files.scrape, {});
        lastFind = { key, at: Date.now(), scrapedAt: read.scrapedAt, steps: run.navigated || [] };
        return { steps: run.navigated || [], props: read.props || [], injuries: read.injuries || [] };
    }

    // One of Outlier's sections (Insights, Trends, Popular, Games, Injuries...) for
    // a sport, read as text: the tab by its name, the sport, then the page to its end.
    async function readSection({ section, sport, day } = {}) {
        checkCooldown();
        const held = claim('research');
        try {
            const cfg = config();
            const browser = await openForVisit(cfg);
            try {
                const page = browser.page;
                await openAt(page, browser, boardStart(sport), cfg);
                const nav = await navigate(page, { section, sport, day }, { settleMs: cfg.settleMs });
                const text = await readDetails(page, { scrolls: 10, maxChars: 10000 });
                state.signedIn = true;
                return { steps: nav.steps, url: page.url(), text };
            } finally {
                await browser.done();
            }
        } catch (err) {
            state.lastError = err.message;
            throw err;
        } finally {
            release(held);
        }
    }

    async function snapshot() {
        const held = claim('snapshot');
        try {
            const { saved } = await visitPages({ snapshot: true });
            return { ok: true, files: saved, detail: `Saved ${saved.length / 2} page(s) to ${files.snapshots}. They hold your Outlier pages, so keep them private.` };
        } catch (err) {
            state.lastError = err.message;
            throw err;
        } finally {
            release(held);
        }
    }

    // ---- entries you played, and their results ----

    const history = () => readJson(files.history, { entries: [] });

    function track(slipId, stake) {
        const result = readJson(files.result, null);
        // A power/flex entry, or a parlay ticket (paid at the legs' combined odds).
        const ticket = result && (result.tickets || []).find(t => t.id === slipId);
        const slip = result && (result.slips.find(s => s.id === slipId) || (ticket && { ...ticket, type: 'parlay', allHitProb: ticket.modelProb }));
        if (!slip) throw new Error('That entry is no longer in the latest results. Run the analysis again.');
        const legsById = new Map(result.legs.map(l => [l.id, l]));
        const data = history();
        const entry = {
            id: `e${Date.now().toString(36)}`, slipId, recordedAt: new Date().toISOString(), type: slip.type, size: slip.size,
            ...(slip.type === 'parlay' && { decimal: slip.decimal, american: slip.american }),
            ev: slip.ev, allHitProb: slip.allHitProb, weightsVersion: result.weightsVersion,
            // What you actually staked (defaults to the Kelly stake), for the bankroll.
            stake: Number.isFinite(Number(stake)) && Number(stake) >= 0 ? Number(stake) : slip.stakeUnits || 0,
            legs: slip.legs.map(id => {
                const l = legsById.get(id);
                return { id, player: l.player, market: l.market, line: l.line, side: l.side, game: l.game || null, metrics: l.metrics,
                    takenPrice: l.metrics.consensus, takenAt: new Date().toISOString(), result: null };
            })
        };
        data.entries.push(entry);
        writeJson(files.history, data);
        return entry;
    }

    async function recordOutcomes(entryId, results = {}) {
        const data = history();
        const entry = data.entries.find(e => e.id === entryId);
        if (!entry) throw new Error('Unknown entry.');
        for (const leg of entry.legs) {
            const r = results[leg.id];
            if (r === 'hit' || r === 'miss' || r === 'push' || r === null) leg.result = r;
        }
        writeJson(files.history, data);
        const report = await learn();
        // New filters apply to the props already on screen too.
        if (fs.existsSync(files.scrape)) await analyze();
        return report;
    }

    function untrack(entryId) {
        const data = history();
        data.entries = data.entries.filter(e => e.id !== entryId);
        writeJson(files.history, data);
        return { ok: true };
    }

    // Results read from Outlier's history/slip pages settle matching open legs.
    function settleFromResults(results = []) {
        if (!results.length) return 0;
        const data = history();
        let count = 0;
        for (const entry of data.entries) {
            for (const leg of entry.legs) {
                if (leg.result) continue;
                const match = results.find(r => sameLeg(r, leg));
                if (match) { leg.result = match.result; leg.settledBy = 'outlier'; count++; }
            }
        }
        if (count) writeJson(files.history, data);
        return count;
    }

    async function learn() {
        await runPython(['learn', '--history', files.history, '--weights', files.weights, '--out', files.weights, '--report', files.learn], { python });
        return readJson(files.learn, null);
    }

    // Filters back to defaults; your bankroll and entry sizes stay.
    async function resetWeights() {
        const { bankroll, slips } = readJson(files.weights, {});
        try { fs.rmSync(files.weights); } catch { /* already default */ }
        if (bankroll || slips) writeJson(files.weights, { ...(bankroll && { bankroll }), ...(slips && slips.sizes && { slips: { sizes: slips.sizes } }) });
        try { fs.rmSync(files.learn); } catch { /* none yet */ }
        if (fs.existsSync(files.scrape)) await analyze();
        return { ok: true };
    }

    async function forgetSignIn() {
        if (state.busy) throw new Error('Close the Outlier window first.');
        await closeShared();
        fs.rmSync(files.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        state.signedIn = null;
        return { ok: true };
    }

    // Only what a running read is on: the chat asks for this every second or two, so
    // it must not read files (snapshotState reads the whole board and every report).
    function progressState() {
        return { busy: state.busy, progress: state.busy ? state.progress : null };
    }

    function snapshotState() {
        const scrapeFile = readJson(files.scrape, null);
        return {
            busy: state.busy,
            progress: state.busy ? state.progress : null,
            signedIn: state.signedIn,
            // The live view's id for the signed-in browser (null without the browser service).
            liveSession: shared ? SESSION : null,
            profileSaved: fs.existsSync(files.profile) && fs.readdirSync(files.profile).length > 0,
            lastError: state.lastError,
            scrapedAt: scrapeFile && scrapeFile.scrapedAt,
            pages: scrapeFile && scrapeFile.pages,
            capture: capture.status(),
            board: { dump: lastDump, lastImport: state.lastImport || null, workspace: Boolean(getWorkspace()) },
            result: readJson(files.result, null),
            history: history(),
            weights: readJson(files.weights, null),
            learnReport: readJson(files.learn, null),
            config: config(),
            market: {
                summary: readJson(files.marketSummary, null),
                last: state.market || null,
                config: readJson(files.marketConfig, {}),
                hasOddsApiKey: Boolean(oddsApiKey)
            },
            dataDir
        };
    }

    async function close() {
        capture.stop();
        if (importWatch) { importWatch.close(); importWatch = null; }
        if (analyzeTimer) { clearTimeout(analyzeTimer); analyzeTimer = null; }
        await closeShared();
        if (state.signInContext) await state.signInContext.close().catch(() => {});
    }

    function status() {
        if (!playwright) return { available: false, detail: 'needs playwright-core (npm install)' };
        return { available: true, detail: state.busy ? `busy: ${state.busy}` : state.signedIn === false ? 'signed out of Outlier' : 'ready' };
    }

    watchImports();
    return { userBoard, signIn, scrape, research, researchList, findHitRates, readSection, boardStart, cardsFor, readOpenPage, setCapture, capture, importBoard, importFile, dumpBoard, watchImports, session: SESSION, snapshot, analyze, recordPrices, setStrategy, refreshMarket, refreshMarketRoute: marketRefreshRoute, setMarketConfig, readPublicBoards, track, untrack, recordOutcomes, learn, resetWeights, forgetSignIn, setConfig,
        state: snapshotState, progress: progressState, status, close, files, settleFromResults };
}

function sendJson(res, status, payload) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
}

// A route that answers 400 with the message instead of failing the request.
const safe = fn => async (req, res, body) => {
    try { sendJson(res, 200, await fn(body || {})); } catch (err) { sendJson(res, 400, { error: err.message }); }
};

const isUnder = side => /^(u|under|less|lower)/i.test(String(side || ''));
const RATE_ORDER = ['l5', 'l10', 'l15', 'l20', 'h2h', 'season', 'last'];

// A listed leg against the board as read: the row for that player and stat at the
// user's line (else the nearest line, never an alt line far off it), its price
// and its hit rates turned to the user's side (an Under's rate is 1 - the Over's).
function matchLeg(leg, props = []) {
    const name = normWords(leg.player);
    const words = statWords(leg.stat);
    const his = props.filter(p => sameName(p.player, name) && Number.isFinite(Number(p.line))
        && (!words.length || sameMarket(p.market, leg.stat)));
    if (!his.length) return null;
    const mine = Number(leg.line);
    // A line far from the user's (0.5 against 11.5) is another market, not this leg.
    if (Number.isFinite(mine) && his.every(p => Math.abs(Number(p.line) - mine) > Math.max(2, mine * 0.3))) return null;
    const under = isUnder(leg.side);
    const gap = p => (Number.isFinite(mine) ? Math.abs(Number(p.line) - mine) : 0);
    const row = [...his].sort((x, y) => gap(x) - gap(y) || (isUnder(x.side) === under ? 0 : 1) - (isUnder(y.side) === under ? 0 : 1)
        || Object.keys(y.hitRates || {}).length - Object.keys(x.hitRates || {}).length)[0];
    const flip = isUnder(row.side) !== under;
    const rates = {};
    for (const [k, v] of Object.entries(row.hitRates || {})) if (Number.isFinite(v)) rates[k] = flip ? 1 - v : v;
    const prices = (row.odds || []).map(o => o.price).filter(Number.isFinite);
    return { row, rates, sameLine: !Number.isFinite(mine) || Number(row.line) === mine, gap: gap(row),
        easier: Number.isFinite(mine) && (under ? mine > Number(row.line) : mine < Number(row.line)), price: prices.length ? Math.max(...prices) : row.consensus };
}

// One leg's board line for the agent.
function legLine(leg, match) {
    if (!match) return null;
    const { row, rates, sameLine, gap, easier, price } = match;
    const shown = RATE_ORDER.filter(k => rates[k] != null).map(k => `${k === 'last' ? 'last season' : k.toUpperCase()} ${Math.round(rates[k] * 100)}%`);
    const at = `Outlier ${row.line} ${row.market || leg.stat || ''}${price != null ? ` (${row.side || ''} ${price > 0 ? '+' : ''}${price})` : ''}`.replace(/\s+/g, ' ');
    // Lines move: the user's line from earlier against Outlier's line now.
    const where = sameLine ? 'on your line' : `for Outlier's ${row.line} (the line moved; your ${leg.line} is ${gap} ${easier ? 'easier' : 'harder'})`;
    return `${at}: ${shown.length ? `${shown.join(' · ')} ${where}` : `no hit rates shown (${where})`}`;
}

// How good a leg looks on Outlier's numbers: the mean of its hit rates on the
// user's side, a little lower when the rates are for a harder line.
// When each sport's regular season starts (month, day) and how many days count as its
// early season, when L10/L20 and last season still lean on last year's games.
// Error reports and analytics the page sends elsewhere (Sentry, Mixpanel...): a 429
// from them says nothing about Outlier's own limit, so it does not slow CoDev down.
const THIRD_PARTY = /(^|\.)(sentry\.io|sentry-cdn\.com|mixpanel\.com|google-analytics\.com|googletagmanager\.com|doubleclick\.net|segment\.io|segment\.com|intercom\.io|hotjar\.com|amplitude\.com|datadoghq\.com|launchdarkly\.com|facebook\.com|facebook\.net)$/i;
function thirdParty(url) {
    try { return THIRD_PARTY.test(new URL(url).hostname); } catch { return false; }
}

const SEASONS = { nba: [10, 21, 21], wnba: [5, 16, 14], nhl: [10, 7, 21], nfl: [9, 4, 28], ncaaf: [8, 29, 28], cfb: [8, 29, 28],
    ncaab: [11, 3, 21], cbb: [11, 3, 21], mlb: [3, 26, 21] };
function seasonStage(sport, now = new Date()) {
    const key = String(sport || '').toLowerCase().replace(/[^a-z]/g, '');
    const season = SEASONS[key];
    if (!season) return null;
    const [month, day, early] = season;
    let start = new Date(now.getFullYear(), month - 1, day);
    if (start > now) start = new Date(now.getFullYear() - 1, month - 1, day);
    const days = Math.floor((now - start) / 86400000);
    return { sport: key.toUpperCase(), day: days + 1, early: days < early };
}
// How much each hit-rate window counts. Early in a season this season counts more and
// last season (and the long windows that reach into it) less; after that, every recent
// window counts the same and last season half.
function rateWeights(stage) {
    return stage && stage.early
        ? { l5: 1, l10: 0.75, l15: 0.6, l20: 0.5, h2h: 0.75, season: 1.5, last: 0.25 }
        : { l5: 1, l10: 1, l15: 1, l20: 1, h2h: 0.75, season: 1, last: 0.5 };
}
function legScore(match, weights = rateWeights(null)) {
    if (!match) return null;
    const keys = RATE_ORDER.filter(k => match.rates[k] != null);
    if (!keys.length) return null;
    const total = keys.reduce((a, k) => a + (weights[k] ?? 1), 0);
    const mean = keys.reduce((a, k) => a + match.rates[k] * (weights[k] ?? 1), 0) / total;
    return match.sameLine ? mean : match.easier ? mean + 0.02 : mean - 0.05 * match.gap;
}

// Which opportunity numbers move a leg: minutes always, then the chances behind its stat.
const STAT_CHANCES = [
    [/points|pts|pra|fantasy/i, ['FG attempts', 'FT attempts', 'Usage', 'Touches']],
    [/three|3pt|3pm|3-pt|3 pointers/i, ['3PT attempts']],
    [/rebound|reb/i, ['Rebound chances']],
    [/assist|ast/i, ['Potential assists', 'Touches']],
    [/receiv|reception|target/i, ['Targets', 'Target share', 'Routes', 'Air yards', 'Snaps']],
    [/rush|carries/i, ['Rush attempts', 'Red zone touches', 'Snaps']],
    [/pass|completion|interception/i, ['Pass attempts', 'Snaps']],
    [/touchdown|\btds?\b/i, ['Red zone touches', 'Targets', 'Snaps']],
    [/strikeout|outs recorded|earned run|hits allowed|pitcher|walks allowed/i, ['Pitch count', 'Innings pitched', 'Batters faced']],
    [/total bases|\bhits\b|runs|rbi|home run|singles|doubles|stolen base|batter walks/i, ['Plate appearances', 'At bats', 'Batting order']],
    [/shot|goal|saves|power play|blocked/i, ['Shots on goal', 'Time on ice', 'Power play time']]
];
function opportunityShift(leg, numbers) {
    if (!numbers) return 0;
    const names = ['Minutes', ...STAT_CHANCES.filter(([re]) => re.test(String(leg.stat || ''))).flatMap(([, n]) => n)];
    const under = /^(u|under|less|lower)/i.test(String(leg.side || ''));
    let shift = 0;
    for (const name of new Set(names)) {
        const t = numbers[name] ? opportunityTrend(numbers[name]) : null;
        if (t == null || Math.abs(t) < 0.1) continue;
        shift += t < 0 ? (under ? 0.02 : -0.04) : (under ? -0.02 : 0.02);
    }
    return Math.max(-0.08, Math.min(0.08, shift));
}

// The rest of a card for the agent: minutes and opportunity, then everything the
// card and each of its tabs showed.
function cardBody(card, leg = {}, max = 6000) {
    const flat = t => String(t || '').split('\n').map(l => l.trim()).filter(Boolean).join(' · ');
    const opp = opportunityLine(card.numbers);
    let body = '';
    if (card.atLine) {
        const a = card.atLine;
        const mins = (card.games || []).slice(-10).map(g => g.minutes).filter(Number.isFinite);
        body += `\n   Game log at your line (${a.side} ${a.line}): L5 ${a.l5[0]}/${a.l5[1]} · L10 ${a.l10[0]}/${a.l10[1]} · ${a.all[0]} of ${a.all[1]} games`
            + `; last games ${(card.games || []).slice(-10).map(g => `${g.value}${g.opp ? ` ${g.opp}` : ''}`).join(', ')}${mins.length ? `; minutes ${mins.join(', ')}` : ''}`;
    }
    if (card.alt && (card.alt.row || card.alt.text)) body += `\n   Alt lines: ${card.alt.row ? `at your line ${flat(card.alt.row)}` : flat(card.alt.text).slice(0, 400)}`;
    for (const w of card.without || []) body += `\n   Without ${w.without}: ${flat(w.text).slice(0, 600)}`;
    if (opp) body += `\n   Minutes & opportunity: ${opp}`;
    // Forward-looking, from the same card's numbers only; left out when the card lacks them.
    const proj = projectLeg(card, leg);
    if (proj) body += `\n   Projection (estimate): ${proj.projection} = ${proj.perMin} per minute (median of his last ${proj.gamesUsed} games) x ${proj.expMin} minutes (${proj.minutesFrom})${proj.diff != null ? `; ${proj.diff >= 0 ? '+' : ''}${proj.diff} against your ${leg.line}` : ''}`;
    const reg = regressionFlag(card, leg, opportunityTrend);
    if (reg) body += `\n   Regression: ${reg}`;
    const env = gameContext(card.text);
    if (env) body += `\n   Game (from the card): ${[env.total != null ? `total ${env.total}` : '', env.spread ? `spread ${env.spread}` : ''].filter(Boolean).join(', ')}; no pace shown, so no pace adjustment`;
    let room = max;
    const add = (label, t) => {
        const text = flat(t);
        if (!text || room <= 0) return;
        const cut = text.length > room ? `${text.slice(0, room)}…` : text;
        room -= cut.length;
        body += `\n   ${label}: ${cut}`;
    };
    add('On the card', card.text);
    for (const tab of card.tabs || []) add(`Tab ${tab.tab}`, tab.text);
    return body;
}

// The promise's result, or an error after ms (the work itself is left to fail on its own).
function withDeadline(promise, ms, what) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(what)), ms); })]).finally(() => clearTimeout(timer));
}

// The props Outlier lists for the leg's player (market and line), at most 12.
function hisProps(leg, props) {
    const name = normWords(leg.player);
    const seen = [...new Set(props.filter(p => sameName(p.player, name) && p.market).map(p => `${p.market}${Number.isFinite(Number(p.line)) ? ` ${p.line}` : ''}`))];
    return seen.length ? seen.slice(0, 12).join(', ') + (seen.length > 12 ? ` and ${seen.length - 12} more` : '') : '';
}

// What CoDev did on Outlier for a list, in plain words, and how to read what follows,
// so the agent (and the user) knows where each number came from.
function didText(board, research, total) {
    const cards = [...research.results.values()];
    const reused = cards.filter(c => c.cached).length;
    const opened = cards.filter(c => !c.cached && !c.error);
    const jumped = opened.filter(c => c.found === 'jumped to his row').length;
    const failed = cards.filter(c => c.error).length;
    const searched = cards.filter(c => c.searched).length;
    const boardLine = board
        ? `- Board: read ${board.screens} screen(s), ${board.rows.toLocaleString('en-US')} rows, in ${board.seconds}s; ${board.legsSeen} of ${total} legs seen on it.`
        : '- Board: reused the board CoDev read a few minutes ago.';
    const cardLine = `- Player cards: ${opened.length} opened${opened.length ? ` (${jumped} by jumping to the row the board read saw, ${opened.filter(c => c.found === 'searched his name').length} from a search of his name, ${opened.filter(c => c.found === 'searched the board').length} by scrolling the board)` : ''}, ${reused} reused from the last 30 minutes, ${failed} not read (each says why)${research.unread ? `, ${research.unread} left for the next call` : ''}.${searched ? ` ${searched} player(s) whose prop wasn't on the board were looked up by name in Outlier's search.` : ''}`;
    return ['What CoDev did on Outlier:', boardLine, cardLine,
        'How to read each leg: the "Outlier" line is the board row (Outlier\'s line, odds, hit rates); "Card" and the lines under it are what his player card showed (game log at the user\'s line, alt lines, with/without, minutes and opportunity, every tab). "Projection", "Regression" and "Ticket simulation" are estimates worked out from those card numbers only.'].join('\n');
}

// The ticket's simulated chance as text, or why it couldn't be run.
function ticketText(legs, cards) {
    const sim = simulateTicket(cards.map(c => (c && !c.error ? c : null)), legs);
    const pct = v => `${(v * 100).toFixed(1)}%`;
    if (!sim) {
        const missing = legs.filter((l, i) => !cards[i] || !cards[i].atLine || cards[i].atLine.all[1] < 5).map(l => l.player);
        return `Ticket simulation not run: no game log at the line from Outlier's chart for ${missing.join(', ')} (it needs at least 5 games read from each card). Don't estimate it yourself.`;
    }
    const legsText = legs.map((l, i) => `${l.player} ${pct(sim.chances[i].p)} (${sim.chances[i].hits} of ${sim.chances[i].games} games)`).join(', ');
    const together = sim.correlations.length
        ? `Moved together on shared dates: ${sim.correlations.map(c => `${legs[c.i].player} and ${legs[c.j].player} r ${c.r} over ${c.n} games`).join('; ')}.`
        : 'No shared game dates between the legs, so they are treated as unrelated.';
    return `Ticket simulation (estimate, ${sim.runs.toLocaleString('en-US')} runs from each leg's own games at the user's line): all ${legs.length} hit in ${pct(sim.joint)} of runs; ${pct(sim.independent)} if the legs were unrelated. Leg chances: ${legsText}. ${together} Small samples: a guide, not a guarantee.`;
}

// Problems a slip built from these legs could have: one player twice, opposite
// sides on stats that move together.
function legChecks(legs) {
    const out = [];
    const byPlayer = new Map();
    legs.forEach((leg, i) => {
        const key = normWords(leg.player);
        if (!byPlayer.has(key)) byPlayer.set(key, []);
        byPlayer.get(key).push(i + 1);
    });
    for (const [, at] of byPlayer) {
        if (at.length < 2) continue;
        const sides = new Set(at.map(n => (/^(u|under|less|lower)/i.test(String(legs[n - 1].side || '')) ? 'under' : 'over')));
        out.push(`${legs[at[0] - 1].player} is on legs ${at.join(', ')}${sides.size > 1 ? ': an Over and an Under on him work against each other' : ': one slip should hold only one of them (they rise and fall together)'}`);
    }
    return out;
}

// The audit as text for an agent: tickets with their odds, then under value legs.
function auditText(result) {
    if (!result) return 'No Outlier analysis yet.';
    const legs = new Map(result.legs.map(l => [l.id, l]));
    const leg = l => `  - ${l.player} ${l.side} ${l.line} ${l.market || ''} (${l.metrics.consensus}, p ${Math.round((l.metrics.p || 0) * 100)}%)`;
    const tickets = (result.tickets || []).map(t => `${t.size}-leg ticket ${t.american > 0 ? '+' : ''}${t.american} (${t.decimal}x): book ${(t.impliedProb * 100).toFixed(1)}% vs model ${(t.modelProb * 100).toFixed(1)}%, EV ${(t.ev * 100).toFixed(1)}%\n`
        + t.legs.map(id => leg(legs.get(id))).join('\n'));
    const unders = (result.underLegs || []).map(u => `${leg(u)}: ${(u.metrics.underSignals || []).join('; ')}`);
    return `${result.counts.props} props, ${result.counts.passed} passed (${result.strategy}).\n${tickets.join('\n') || 'No tickets.'}\nUnder value legs:\n${unders.join('\n') || '  none'}\n${result.notes.join('\n')}\nEstimates, not guarantees.`;
}

function createService(config = {}, { log = console.log, pipeline, services = {} } = {}) {
    const shared = (services.browser && services.browser.shared) || null;
    const workspace = config.workspace || {};
    const outlier = pipeline || createOutlierPipeline({ log, shared, oddsApiKey: (config.keys && config.keys.oddsApi) || undefined,
        getWorkspace: () => workspace.root || workspace.projectDir || '' });
    return {
        name: 'outlier',
        tools: [{
            name: 'outlier_slips',
            description: 'The latest Outlier entries CoDev recommends (4- and 6-leg power/flex), with each leg\'s odds, L5 hit rate and estimated hit chance, from the last scrape the user ran in the Outlier view. Read-only and opens nothing. Use it when the user asks what CoDev picked or for "my slips"; don\'t use it for a fresh board or a list of legs (use outlier_scan_board or outlier_research_list).',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false }
        }, {
            name: 'outlier_import_board',
            description: 'Only when the user asks for a saved file by name; never in place of a live Outlier read (saved boards are old). Reads an Outlier board saved as JSON in the project folder (a list of props, { props: [...] }, CoDev\'s own board dump, or the page collector\'s { cards, tables }), adds it to the Outlier analysis and runs the full audit: the -119 consistency filter, sharp-book (Pinnacle) comparison, correlation and usage checks, the Under engine and 4-6 leg tickets. Returns the tickets and under legs.',
            inputSchema: { type: 'object', properties: {
                path: { type: 'string', description: 'The JSON file, relative to the project folder (e.g. "downloads/new folder/board.json").' }
            }, required: ['path'], additionalProperties: false }
        }, {
            name: 'outlier_scan_board',
            description: 'Opens Outlier in the user\'s signed-in Outlier browser, goes to the sport, stat and game you name (e.g. sport "NBA", game "8pm" or "Lakers 3pm") by clicking Outlier\'s tabs and game cards, scrolls the board to the end reading every line, and runs the full audit (-119 consistency filter, sharp-book comparison, correlation and usage checks, Under engine, 4-6 leg tickets) on that game\'s props. Without sport or game it scans the pages set in the Outlier tab, or one app.outlier.bet address you give. Use it for any Outlier props, parlay or ticket request that isn\'t a list of legs or a hit-rate filter: for those use outlier_research_list or outlier_find_hit_rates instead. It only reads and navigates: nothing is entered on Outlier, Underdog or Dabble. Give the user the ticket legs in your reply. You never get the browser itself or its cookies. If a tab isn\'t found, the error lists the tabs on the page: call again with the matching one as section or sport. ' + OUTLIER_PRIMER,
            inputSchema: { type: 'object', properties: {
                section: { type: 'string', description: 'The Outlier tab to open first, by its name on the page (e.g. "Props"). Leave it out for the regular props board, never Positive EV.' },
                sport: { type: 'string', description: 'The sport tab to open, e.g. "NBA", "NFL", "MLB", "NHL", "WNBA", "CBB".' },
                game: { type: 'string', description: 'The game by start time and/or teams as the user said it, e.g. "3pm", "8:30 PM", "Wizards vs Hornets", "LAL vs BOS 8pm". Times are the user\'s local time. With both teams named, a board without game cards is read whole and kept to that game.' },
                market: { type: 'string', description: 'A stat filter to click, e.g. "Points", "Rebounds" (optional).' },
                day: { type: 'string', description: '"today", "tomorrow" or a weekday, when the game isn\'t today (optional).' },
                url: { type: 'string', description: 'An app.outlier.bet page to start from instead of the configured one (optional).' },
                kind: { type: 'string', enum: ['props', 'odds'], description: 'What that page shows (default props).' },
                here: { type: 'boolean', description: 'When the shown tab is an Outlier props page with the user\'s filters set, CoDev reads it as it is (no reload, no clicks) on its own. Pass false only when the user asks for a fresh board.' }
            }, additionalProperties: false }
        }, {
            name: 'outlier_research',
            annotations: { readOnlyHint: true },
            description: 'Opens one player\'s Market Details / player card on Outlier in the user\'s signed-in browser (the Props board, sport, game, then the player\'s name) and returns everything on it as text: the hit rate chart and splits, Supporting Stats (minutes, shots, targets, target share...), the opponent\'s rank against that position, injuries, Odds Movement and public bet/money splits. Without a player it opens the game\'s page on the Games tab: spread, total, moneyline, injuries, line movement and public splits. Use it to check the legs of a ticket after outlier_scan_board (see outlier_guide for what each number means). It only reads and clicks tabs, game cards and the player\'s name; nothing is added to My Picks or a slip. For more than one or two players, use outlier_research_list instead: it reads the whole list in one visit.',
            inputSchema: { type: 'object', properties: {
                player: { type: 'string', description: 'The player, e.g. "LeBron James". Leave out for the game\'s page.' },
                sport: { type: 'string', description: 'The sport tab, e.g. "NBA", "NFL", "MLB", "NHL".' },
                game: { type: 'string', description: 'The game by teams and/or start time, e.g. "Wizards vs Hornets", "8pm".' },
                market: { type: 'string', description: 'A stat filter to click first so the player\'s prop shows, e.g. "Points" (optional).' },
                section: { type: 'string', description: 'The Outlier tab to start from by its name on the page (optional; default Props for a player, Games for a game).' },
                url: { type: 'string', description: 'An app.outlier.bet page to start from (optional).' }
            }, additionalProperties: false }
        }, {
            name: 'outlier_research_list',
            annotations: { readOnlyHint: true },
            description: 'Researches a whole list of props (e.g. 20-40 legs from Dabble, Underdog or PrizePicks for one game) on Outlier in ONE visit, in the user\'s signed-in browser. It goes to the Props board once (leaving +EV), the sport, the day ("tomorrow") and the game, reads the board once (every leg gets its board row: line, price and hit rates L5, L10, L20, H2H, season), then opens player cards on that same page, best board hit rates first, up to 12, paced to spare Outlier, and reads all of each card and every tab on it (Supporting Stats, Game Log, Splits, Matchup, Injuries, Odds Movement, public betting), with his minutes and opportunity (shot attempts, usage, potential assists, rebound chances, targets) by window and whether they are falling or rising. Cards read in the last 15 minutes are reused. If Outlier says too many requests (429) it backs off and stops opening cards. Also for each leg: Outlier\'s line and price versus the user\'s line (easier or harder), and the audit (-119 consistency, sharp-book check, correlation, Under engine) run on only these legs, with 4-6 leg tickets. Use it whenever the user gives a list of props to research or build a slip from; don\'t call outlier_research once per leg. Only reads and clicks tabs, game cards and player names.',
            inputSchema: { type: 'object', properties: {
                legs: { type: 'array', description: 'Every leg the user listed, as written.', items: { type: 'object', properties: {
                    player: { type: 'string', description: 'e.g. "LeBron James".' },
                    stat: { type: 'string', description: 'e.g. "Points", "Rebounds", "Pts+Rebs+Asts", "3-Pointers Made".' },
                    line: { type: 'number', description: 'The user\'s line, e.g. 24.5.' },
                    side: { type: 'string', description: 'Over/Higher/More or Under/Lower/Less (optional).' }
                }, required: ['player'], additionalProperties: false } },
                sport: { type: 'string', description: 'The sport tab, e.g. "NBA".' },
                game: { type: 'string', description: 'The game by teams and/or start time, e.g. "Wizards vs Hornets", "7pm". Only when the user named one: leave it out for a list that may span games, and the sport\'s whole board is read.' },
                day: { type: 'string', description: '"today", "tomorrow" or a weekday, when the games aren\'t today (optional).' },
                url: { type: 'string', description: 'An app.outlier.bet page to start from (optional).' },
                here: { type: 'boolean', description: 'Read the user\'s own Outlier page as they set it (filters, game, search): no reload, no tab or filter clicks. CoDev already does this on its own when the shown tab is an Outlier props page with the user\'s filters in its address; pass true when the user says they set the page up, false when the user asks for a fresh board.' },
                fresh: { type: 'boolean', description: 'true when the user asks for fresh reads (or the last cards looked wrong): every card is opened again instead of reusing today\'s reads.' },
                set_filters: { type: 'boolean', description: 'On by default (unless the user\'s own page already has their filters): in a tab of CoDev\'s own, CoDev sets Outlier\'s filters so the board shows just these legs (each leg\'s player ticked, the game ticked, the prop type when every leg is one stat, alternative lines on, the whole odds range) instead of scrolling the whole board. Pass false only when the user asks CoDev not to touch the filters.' }
            }, required: ['legs'], additionalProperties: false }
        }, {
            name: 'outlier_find_hit_rates',
            annotations: { readOnlyHint: true },
            description: 'USE THIS whenever the user asks for strong hit rates, "60%+ in the last 5", legs that keep hitting, or a ticket built from Outlier\'s hit rates (overs or unders). In the user\'s signed-in Outlier browser it opens the sport\'s Props board and SETS OUTLIER\'S OWN FILTERS (Hit Rate window, e.g. L5, From 60%; Over/Under; the game; the stat), so Outlier itself lists only the legs that qualify and nothing is scrolled end to end. Then it ranks every leg at or above the minimum (both Overs and Unders; an Under\'s rate from the Over row when Outlier lists only the Over), drops players with injury news, and builds 4-leg regular-line tickets (pays 10x) from legs priced near -119 (anything from -100 to -140 counts, e.g. -120 at another book), one leg per game and per player. Call it ONCE per request and give the user its list and ticket; a second call within 10 minutes reuses the same read, and while Outlier is rate-limiting it answers from the last read. Needs no list of legs. ' + OUTLIER_PRIMER,
            inputSchema: { type: 'object', properties: {
                sport: { type: 'string', description: 'The sport tab, e.g. "NBA", "NFL", "NHL".' },
                day: { type: 'string', description: '"today", "tomorrow" or a weekday (optional).' },
                game: { type: 'string', description: 'Only when the user named one game, e.g. "Knicks vs Celtics" (optional; leave out for every game).' },
                market: { type: 'string', description: 'A stat to filter to, e.g. "Points" (optional; leave out for every stat).' },
                window: { type: 'string', enum: ['l5', 'l10', 'l20', 'h2h', 'season'], description: 'The hit-rate window (default l5, the last 5 games).' },
                min_hit_rate: { type: 'number', description: 'The minimum hit rate in percent (default 60).' },
                side: { type: 'string', enum: ['both', 'over', 'under'], description: 'Overs, Unders or both (default both).' },
                legs: { type: 'number', description: 'Legs per ticket (default 4).' },
                odds_low: { type: 'number', description: 'The heaviest price a ticket leg may have (default -140).' },
                odds_high: { type: 'number', description: 'The lightest price a ticket leg may have (default -100).' },
                fresh: { type: 'boolean', description: 'true only when the user asks for a fresh read within 10 minutes of the last one.' },
                url: { type: 'string', description: 'An app.outlier.bet page to start from (optional).' }
            }, additionalProperties: false }
        }, {
            name: 'outlier_simulate_ticket',
            annotations: { readOnlyHint: true },
            description: 'The chance that ALL the legs of a ticket hit together, simulated 10,000 times from each leg\'s own game log at the user\'s line on the Outlier cards read by outlier_research_list in the last 15 minutes, with legs that moved together on the same dates moving together. Opens nothing. Call it with the 4-6 legs you picked and report its number as an estimate; never state a probability it didn\'t give.',
            inputSchema: { type: 'object', properties: {
                legs: { type: 'array', description: 'The ticket\'s legs, as given to outlier_research_list.', items: { type: 'object', properties: {
                    player: { type: 'string', description: 'The player, as given to outlier_research_list, e.g. "LeBron James".' },
                    stat: { type: 'string', description: 'The stat, as given to outlier_research_list, e.g. "Points".' },
                    line: { type: 'number', description: 'The user\'s line, e.g. 24.5.' },
                    side: { type: 'string', description: 'Over/Higher/More or Under/Lower/Less (default Over).' }
                }, required: ['player'], additionalProperties: false } }
            }, required: ['legs'], additionalProperties: false }
        }, {
            name: 'outlier_read_section',
            annotations: { readOnlyHint: true },
            description: 'Opens one of Outlier\'s sections by its name and reads it as text: "Insights" or "Trends" (trending props and lines with strong hit rates), "Popular" (what Outlier users research and add most), "Games" (each game\'s spread, total, moneyline), "Injuries", or another tab named on the page; optionally for one sport and day. Use it for ideas and context beside a list or a board scan. Never use it for +EV, Arbitrage, Middles or Boosts when building a prop ticket.',
            inputSchema: { type: 'object', properties: {
                section: { type: 'string', description: 'The section\'s name, e.g. "Insights", "Popular", "Games".' },
                sport: { type: 'string', description: 'The sport tab, e.g. "NBA" (optional).' },
                day: { type: 'string', description: '"today", "tomorrow" or a weekday (optional).' }
            }, required: ['section'], additionalProperties: false }
        }, {
            name: 'outlier_guide',
            annotations: { readOnlyHint: true },
            description: 'The full guide to Outlier: every section and tool (Insights, Props/Prop Finder with its filters and sorts, Games, Market Details, Popular, My Picks, +EV, Arbitrage, Middles, Boosts), what each number and color means (odds, implied probability, hit rates, opposition rank, line movement, public bet vs money), when to look at each one while building a ticket, and the research checklist by sport and stat. Read it before researching or building a ticket from Outlier, or when you don\'t know what a section or number means. Opens nothing. Not needed when it is already in your instructions as [Outlier guide]: don\'t call it twice.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false }
        }, {
            name: 'outlier_extract_page',
            description: 'Runs the Outlier DOM extraction on the page open in YOUR browser (open it first with browser_navigate) and returns the props it finds as JSON: player, market, line, side, odds by book, hit rates. With add_to_analysis true, they are added to the latest Outlier read and the entries are re-scored. Use it only for an Outlier page you opened in your own browser yourself, such as a shared link; for the user\'s Outlier board use outlier_scan_board or outlier_research_list instead, which use their signed-in browser.',
            inputSchema: { type: 'object', properties: {
                kind: { type: 'string', enum: ['props', 'odds', 'slips', 'history'], description: 'What the page shows (default props).' },
                add_to_analysis: { type: 'boolean', description: 'Add the props to the Outlier analysis (default false).' }
            }, additionalProperties: false }
        }],
        async callTool(name, args = {}, ctx = {}) {
            if (name === 'outlier_extract_page') {
                // The agent's own browser only, never the signed-in one.
                const agentId = String(ctx.agentId || 'default').replace(/^@+/, '') || 'default';
                try {
                    const parsed = await outlier.readOpenPage({ agentId, kind: args.kind, merge: args.add_to_analysis === true });
                    const text = JSON.stringify({ props: parsed.props, results: parsed.results, pages: parsed.pages }, null, 1);
                    return { content: [{ type: 'text', text: text.length > 60000 ? `${text.slice(0, 60000)}\n… (cut)` : text }] };
                } catch (err) {
                    return { content: [{ type: 'text', text: err.message }], isError: true };
                }
            }
            if (name === 'outlier_scan_board') {
                try {
                    let pages = null;
                    if (args.url) {
                        const url = new URL(resolveAddress(String(args.url)).url);
                        // Only Outlier's own pages: the signed-in browser isn't a general-purpose one.
                        if (!/(^|\.)outlier\.bet$/i.test(url.hostname)) throw new Error(`outlier_scan_board only opens Outlier (app.outlier.bet), not ${url.hostname}. Use your own browser tools for other sites.`);
                        pages = [{ kind: args.kind === 'odds' ? 'odds' : 'props', url: url.href }];
                    }
                    const nav = Object.fromEntries(['section', 'sport', 'market', 'game', 'day'].filter(k => args[k] && String(args[k]).trim()).map(k => [k, String(args[k]).trim()]));
                    if (Object.keys(nav).length) {
                        // Navigation starts on one board: the address given, else the first configured props page.
                        const start = pages ? pages[0] : { kind: 'props', url: outlier.boardStart ? outlier.boardStart(args.sport) : 'https://app.outlier.bet/' };
                        pages = [{ ...start, nav }];
                    }
                    // The user filtered Outlier themselves: their page, as it is, unless they
                    // gave another address or said not to (here: false).
                    const mine = !args.url && args.here !== false && outlier.userBoard && outlier.userBoard();
                    if (mine) pages = [{ kind: 'props', url: mine, here: true }];
                    const run = await outlier.scrape({ pages });
                    const where = run && run.navigated && run.navigated.length ? `Outlier > ${run.navigated.join(' > ')}\n` : '';
                    return { content: [{ type: 'text', text: where + auditText(outlier.state().result) }] };
                } catch (err) {
                    return { content: [{ type: 'text', text: err.message }], isError: true };
                }
            }
            if (name === 'outlier_guide') return { content: [{ type: 'text', text: OUTLIER_GUIDE }] };
            if (name === 'outlier_read_section') {
                try {
                    if (!args.section || !String(args.section).trim()) throw new Error('Name the section, e.g. "Insights".');
                    if (/(\+?ev|positive ev|arbitrage|middle|boost)/i.test(String(args.section))) throw new Error(`${args.section} is one of Outlier's Pro tools, not part of building a prop ticket. Use outlier_scan_board or outlier_research_list for props.`);
                    const read = await outlier.readSection({ section: String(args.section).trim(), sport: args.sport, day: args.day });
                    return { content: [{ type: 'text', text: `Outlier > ${read.steps.join(' > ')}\n${read.url}\n\n${read.text}` }] };
                } catch (err) {
                    return { content: [{ type: 'text', text: err.message }], isError: true };
                }
            }
            if (name === 'outlier_find_hit_rates') {
                try {
                    let url = null;
                    if (args.url) {
                        const parsed = new URL(resolveAddress(String(args.url)).url);
                        if (!/(^|\.)outlier\.bet$/i.test(parsed.hostname)) throw new Error(`outlier_find_hit_rates only opens Outlier (app.outlier.bet), not ${parsed.hostname}.`);
                        url = parsed.href;
                    }
                    const window = ['l5', 'l10', 'l20', 'h2h', 'season'].includes(args.window) ? args.window : 'l5';
                    const min = Number.isFinite(Number(args.min_hit_rate)) && Number(args.min_hit_rate) > 0 ? Number(args.min_hit_rate) : 60;
                    const side = ['over', 'under'].includes(args.side) ? args.side : 'both';
                    const size = Math.max(2, Math.min(8, Math.round(Number(args.legs) || 4)));
                    const band = [Number.isFinite(Number(args.odds_low)) ? Number(args.odds_low) : -140, Number.isFinite(Number(args.odds_high)) ? Number(args.odds_high) : -100].sort((a, b) => a - b);
                    const read = await outlier.findHitRates({ url, sport: args.sport, day: args.day, game: args.game, market: args.market, window, min, side, fresh: args.fresh === true });
                    // Outlier's From % already narrowed the board; the rows are checked again
                    // here, so a filter that didn't take still gives the right list.
                    const found = hitRateLegs(read.props, { window, min: min / 100, side, injuries: read.injuries });
                    const tickets = buildTickets(found.legs, { size, band });
                    return { content: [{ type: 'text', text: hitRatesText(found, { steps: read.steps, tickets, band, size, payout: size === 4 ? 10 : null }) }] };
                } catch (err) {
                    return { content: [{ type: 'text', text: err.message }], isError: true };
                }
            }
            if (name === 'outlier_simulate_ticket') {
                const legs = (Array.isArray(args.legs) ? args.legs : []).filter(l => l && l.player).slice(0, 8);
                if (legs.length < 2) return { content: [{ type: 'text', text: 'Give at least 2 legs.' }], isError: true };
                return { content: [{ type: 'text', text: ticketText(legs, outlier.cardsFor ? outlier.cardsFor(legs) : legs.map(() => null)) }] };
            }
            if (name === 'outlier_research_list') {
                try {
                    const legs = (Array.isArray(args.legs) ? args.legs : []).filter(l => l && String(l.player || '').trim())
                        .map(l => ({ player: String(l.player).trim(), stat: l.stat ? String(l.stat).trim() : null, line: l.line == null || l.line === '' ? null : Number(l.line), side: l.side ? String(l.side).trim() : null }));
                    if (!legs.length) throw new Error('Give the legs: [{ player, stat, line, side }].');
                    let url = null;
                    if (args.url) {
                        const parsed = new URL(resolveAddress(String(args.url)).url);
                        if (!/(^|\.)outlier\.bet$/i.test(parsed.hostname)) throw new Error(`outlier_research_list only opens Outlier (app.outlier.bet), not ${parsed.hostname}.`);
                        url = parsed.href;
                    }
                    const day = args.day || (/\btomorrow\b/i.test(String(args.game || '')) ? 'tomorrow' : null);
                    const nav = Object.fromEntries(Object.entries({ sport: args.sport, game: args.game, day }).filter(([, v]) => v && String(v).trim()).map(([k, v]) => [k, String(v).trim()]));
                    // One visit: the board read and audited for just these legs, then
                    // the players' cards on that same page.
                    // The user's own board with their filters in its address is read as they set it;
                    // otherwise CoDev sets Outlier's filters itself, in a tab of its own.
                    const mine = !url && outlier.userBoard && outlier.userBoard();
                    const theirFilters = Boolean(mine && new URL(mine).search.length > 1);
                    const here = args.here === true || (args.here !== false && args.set_filters !== true && (theirFilters || (args.set_filters === false && Boolean(mine))));
                    const { steps, research, board: boardRead } = await outlier.researchList({ url, ...nav, legs, here, setFilters: !here && args.set_filters !== false, fresh: args.fresh === true });
                    const result = outlier.state().result;
                    const audit = auditText(result);
                    let props = [];
                    try { props = JSON.parse(fs.readFileSync(outlier.files.scrape, 'utf8')).props || []; } catch { /* no board read */ }
                    // The board's rows plus the ones found by searching each player's name.
                    const rowsFor = i => props.concat((research.results.get(i) || {}).props || []);
                    const matches = legs.map((l, i) => matchLeg(l, rowsFor(i)));
                    const lines = legs.map((l, i) => {
                        const head = `${i + 1}. ${l.player} ${l.side || 'Over'}${l.line != null ? ` ${l.line}` : ''}${l.stat ? ` ${l.stat}` : ''}`;
                        const board = legLine(l, matches[i]);
                        const card = research.results.get(i);
                        // What Outlier does list for him, so a missing leg shows what was checked.
                        const his = hisProps(l, rowsFor(i));
                        const missing = `${head}: no ${l.stat || ''} prop at this part of the game for him on Outlier${nav.game ? ' for this game' : ''}`.replace(/\s+/g, ' ')
                            + ` (${card && card.searched ? 'searched his name on Outlier' : 'read the whole board'}${his ? `; Outlier lists for him: ${his}` : '; Outlier lists no props for him'}). Can't be checked on Outlier.`;
                        if (!board && (!card || (card.error && !card.summary))) return missing;
                        if (!card) return `${head}\n   ${board}`;
                        if (card.error) return `${head}${board ? `\n   ${board}` : ''}\n   (card not read: ${card.error})`;
                        return `${head}${/another stat/.test(card.opened) ? ` (no prop for this stat at this part of the game on Outlier${card.searched ? ' after searching his name' : ''}${his ? `; Outlier lists for him: ${his}` : ''}; his card for another stat was read)` : ''}\n   ${board ? `${board}\n   ` : ''}Card: ${card.summary}${card.cached ? ` (read earlier${card.at ? ` today at ${new Date(card.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : ''}; the line and odds above are from this run)` : ''}`
                            + cardBody(card, l);
                    });
                    const read = { steps };
                    const found = legs.filter((l, i) => matches[i] || (research.results.get(i) && !research.results.get(i).error)).length;
                    // A leg whose board row showed no hit rates is scored on its card's.
                    const cardScore = i => {
                        const card = research.results.get(i);
                        const vals = card && card.summary ? [...card.summary.matchAll(/\b(?:L\d+|H2H|Season|20\d\d)\D{0,3}(\d{1,3})%/gi)].map(m => Number(m[1]) / 100) : [];
                        return vals.length && !/another stat/.test(card.opened || '') ? vals.reduce((a, v) => a + v, 0) / vals.length : null;
                    };
                    // This season against last season, by how far into the sport's season today is.
                    const stage = seasonStage(args.sport);
                    const weights = rateWeights(stage);
                    // Then a little lower when his minutes or chances are falling, higher when rising.
                    const ranked = legs.map((l, i) => {
                        const card = research.results.get(i);
                        // The game log counted at the user's own line beats Outlier's rates for a moved line.
                        const own = card && card.atLine && card.atLine.all[1] >= 5 && !/another stat/.test(card.opened || '')
                            ? [card.atLine.l5, card.atLine.l10, card.atLine.all].filter(([, n]) => n).map(([h, n]) => h / n) : null;
                        const base = own && (!matches[i] || !matches[i].sameLine) ? own.reduce((a, v) => a + v, 0) / own.length : legScore(matches[i], weights) ?? cardScore(i);
                        return { l, i, score: base == null ? null : base + opportunityShift(l, card && card.numbers) };
                    }).filter(x => x.score != null).sort((x, y) => y.score - x.score);
                    // Verified: his card for this stat was read, with at least 5 games at the user's line.
                    const verified = x => { const c = research.results.get(x.i); return Boolean(c && !c.error && !/another stat/.test(c.opened || '') && c.atLine && c.atLine.all[1] >= 5); };
                    const tag = x => (verified(x) ? 'card read' : research.results.get(x.i) && !research.results.get(x.i).error ? 'card read, short game log' : 'board only, card not read: unverified');
                    const best = ranked.slice(0, 8).map(x => `${x.i + 1}. ${x.l.player} ${x.l.side || 'Over'} ${x.l.line ?? ''} ${x.l.stat || ''}: ${Math.round(x.score * 100)}% (${tag(x)})`.replace(/\s+/g, ' '));
                    const notes = [research.limited ? 'Outlier asked CoDev to slow down (429): CoDev waited it out and slowed down between cards.' : '',
                        research.unread ? `${research.unread} leg(s) on the board still have their card unread${research.limited ? ' (Outlier kept saying 429)' : ' (cards are read 12 at a time to spare Outlier)'}. ${research.limited ? 'Outlier is limiting CoDev right now, so don\'t call again now. Answer now with the "Slip from what was read" below (it is built from the legs whose card was read, with its simulation), mark any unverified leg as unverified, and tell the user to say "continue" in about 10 minutes to read the rest; the next call keeps the board and every card already read and opens only the rest.' : 'To finish, call outlier_research_list again with the same legs: it keeps the board and every card already read and opens only the rest.'}` : ''].filter(Boolean);
                    // The slip is built from verified legs first, so a run that Outlier cut short
                    // (429, cards unread) still ends with a slip and a simulation; unverified legs
                    // only fill the slip when fewer than 4 are verified, and are marked.
                    const size = Math.min(4, ranked.length);
                    const sure = ranked.filter(verified);
                    const top = [...sure, ...ranked.filter(x => !verified(x))].slice(0, size);
                    const ticket = sure.length >= 2 ? ticketText(sure.slice(0, size).map(x => x.l), sure.slice(0, size).map(x => research.results.get(x.i) || null)) : '';
                    const slip = top.length ? `Slip from what was read (${sure.length} leg(s) verified on their card${research.unread || research.limited ? '; the run was cut short, so this is the best slip from the verified legs' : ''}):\n${top.map((x, n) => `${n + 1}) ${x.l.player} ${x.l.side || 'Over'} ${x.l.line ?? ''} ${x.l.stat || ''}: ${Math.round(x.score * 100)}% (${tag(x)})`.replace(/\s+/g, ' ')).join('\n')}\n` : '';
                    const checks = legChecks(legs);
                    const did = didText(boardRead, research, legs.length);
                    // Legs whose stat Outlier shows for nobody on the board: said once, up front.
                    const unsupported = legs.map((l, i) => (research.results.get(i) || {}).unsupported ? `${i + 1}. ${l.player} ${l.stat}` : null).filter(Boolean);
                    const upfront = unsupported.length ? `Not researchable on Outlier (it shows no props of these stat types on this board, so no card was opened): ${unsupported.join('; ')}.\n` : '';
                    // The ranking, slip and simulation come before the legs' cards, so a long list
                    // (many cards, or a "continue" that shows every card read so far) never pushes
                    // them past what the chat keeps of a tool's answer.
                    const text = `Outlier > ${read.steps.join(' > ')}\nFound ${found} of ${legs.length} legs on Outlier. Hit rates are Outlier's, turned to the user's side.\n${upfront}${did}\n${notes.map(n => `${n}\n`).join('')}`
                        + (best.length ? `Best on Outlier's hit rates (${stage && stage.early ? `${stage.sport} is ${stage.day} days into its season, so this season counts 1.5x and last season 0.25x; ` : ''}weighted average of L5, L10, L20, H2H, seasons on the user's side, counted from the game log at the user's line when Outlier's line moved, then moved a little for minutes and opportunity trends):\n${best.join('\n')}\n` : '')
                        + slip
                        + (ticket ? `For the ${Math.min(sure.length, size)} verified leg(s) of that slip: ${ticket}\n` : '')
                        + (checks.length ? `Checks:\n${checks.map(c => `- ${c}`).join('\n')}\n` : '')
                        + `For reference only, CoDev's sportsbook audit (the -119 juice strategy for sportsbooks; a DFS leg doesn't need to pass it):\n${audit}\n`
                        + 'Build the slip from the best legs above: hit rates high across several windows on the user\'s line, then everything on the card: minutes and opportunity (shot attempts, usage, potential assists, rebound chances, targets) steady or rising, the matchup rank, splits, injuries around him, line movement and public betting. Trust Outlier\'s rosters and teams over your own memory (players get traded); lines on a card like "@ MIN" are past games in the log. Lines move between apps and over the day: when Outlier\'s line differs from the user\'s, use the "Game log at your line" counts (or the alt lines row) instead of Outlier\'s rates for its own line. When a teammate is out, weigh the "Without" split. Projection and Regression lines are estimates from the card\'s own numbers: say so when you use them. After picking the legs, call outlier_simulate_ticket with them and give its "all hit" percentage as an estimate. Never state a number, pace or probability that these results don\'t show. A leg with no Outlier prop can\'t be checked: say so, don\'t guess. Read each card section by section: the Statistics row (every window, average and median), Supporting Stats (minutes, fouls, shooting), the stat against this opponent by position (other players\' results against their lines), Insights (Outlier\'s trend line), the Shot Chart (the share of his points in zones where this defense is weak: high helps an Over; red zones are tough defense), the opponent\'s defense rank overall and against his position (1 = toughest, 30 = softest), the expected lineup and both teams\' injuries. For each leg you give, say in plain words what each of those showed and whether it helps or hurts the pick, so the user can follow why. Always give the user the 4 best legs that Outlier did check (more if they asked for 4-6), ranked, with one reason per leg from Outlier\'s numbers and any weak spot; list the legs that couldn\'t be checked after them. Don\'t withhold the ticket because some legs couldn\'t be checked or a card was left unread: their board rows and hit rates count. If the user set their own rules (a hit-rate floor such as 67%, this season only, a minimum number of games) and fewer than 4 legs pass them, still give a 4-leg slip: the legs that pass first, then the closest misses, each marked with the rule it misses and by how much. Early in a season this season has only a few games, so a this-season-only rule leaves few legs: say so. Never end without a slip when any leg was read. Estimates, not guarantees.'
                        + `\n\nThe legs, with what Outlier showed for each:\n${lines.join('\n')}`;
                    return { content: [{ type: 'text', text }] };
                } catch (err) {
                    return { content: [{ type: 'text', text: err.message }], isError: true };
                }
            }
            if (name === 'outlier_research') {
                try {
                    let url = null;
                    if (args.url) {
                        const parsed = new URL(resolveAddress(String(args.url)).url);
                        if (!/(^|\.)outlier\.bet$/i.test(parsed.hostname)) throw new Error(`outlier_research only opens Outlier (app.outlier.bet), not ${parsed.hostname}.`);
                        url = parsed.href;
                    }
                    const pick = Object.fromEntries(['section', 'sport', 'market', 'game', 'player'].filter(k => args[k] && String(args[k]).trim()).map(k => [k, String(args[k]).trim()]));
                    if (!pick.player && !pick.game) throw new Error('Give a player (his Market Details) or a game (its page).');
                    const read = await outlier.research({ url, ...pick });
                    return { content: [{ type: 'text', text: `Outlier > ${read.steps.join(' > ')}\n${read.url}\n\n${read.text}` }] };
                } catch (err) {
                    return { content: [{ type: 'text', text: err.message }], isError: true };
                }
            }
            if (name === 'outlier_import_board') {
                try {
                    await outlier.importFile({ file: args.path });
                    return { content: [{ type: 'text', text: auditText(outlier.state().result) }] };
                } catch (err) {
                    return { content: [{ type: 'text', text: err.message }], isError: true };
                }
            }
            if (name !== 'outlier_slips') return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true };
            const result = outlier.state().result;
            if (!result) return { content: [{ type: 'text', text: 'No Outlier analysis yet. Ask the user to run it from the Outlier view.' }] };
            const legs = new Map(result.legs.map(l => [l.id, l]));
            const lines = result.slips.map(s => `${s.size}-leg ${s.type}: EV ${(s.ev * 100).toFixed(1)}%, all legs ${(s.allHitProb * 100).toFixed(1)}%, stake ${s.stakeUnits} units\n`
                + s.legs.map(id => { const l = legs.get(id); return `  - ${l.player} ${l.side} ${l.line} ${l.market || ''} (${l.metrics.consensus}, L5 ${Math.round((l.metrics.l5 || 0) * 100)}%, p ${Math.round((l.metrics.p || 0) * 100)}%)`; }).join('\n'));
            return { content: [{ type: 'text', text: `Scraped ${result.scrapedAt}. ${result.counts.passed}/${result.counts.props} props passed.\n${lines.join('\n') || result.notes.join('\n')}\nEstimates, not guarantees.` }] };
        },
        routes: {
            'GET /outlier/state': (req, res) => sendJson(res, 200, outlier.state()),
            'GET /outlier/progress': (req, res) => sendJson(res, 200, outlier.progress()),
            'POST /outlier/signin': safe(() => outlier.signIn()),
            // The page open in the live view right now (default the signed-in Outlier browser).
            'POST /outlier/read-page': safe(async body => {
                const parsed = await outlier.readOpenPage({ agentId: body.agentId || outlier.session, kind: body.kind });
                return { ...outlier.state(), read: { props: parsed.props.length, pages: parsed.pages } };
            }),
            'POST /outlier/scrape': safe(async () => { await outlier.scrape(); return outlier.state(); }),
            // Passive capture while you scroll the Outlier browser: { on: true|false, clear }.
            'POST /outlier/capture': safe(body => outlier.setCapture(body)),
            // A board JSON in the project folder: { file }.
            'POST /outlier/import': safe(body => outlier.importFile(body)),
            'POST /outlier/analyze': safe(async () => { await outlier.analyze(); return outlier.state(); }),
            'POST /outlier/snapshot': safe(() => outlier.snapshot()),
            'POST /outlier/config': safe(body => outlier.setConfig(body)),
            'POST /outlier/track': safe(body => outlier.track(body.slipId, body.stake)),
            'POST /outlier/strategy': safe(body => outlier.setStrategy(body)),
            'POST /outlier/market/refresh': safe(() => outlier.refreshMarketRoute()),
            'POST /outlier/market/config': safe(body => { outlier.setMarketConfig(body); return outlier.state(); }),
            'POST /outlier/untrack': safe(body => outlier.untrack(body.entryId)),
            'POST /outlier/outcomes': safe(async body => { await outlier.recordOutcomes(body.entryId, body.results); return outlier.state(); }),
            'POST /outlier/reset-weights': safe(async () => { await outlier.resetWeights(); return outlier.state(); }),
            'POST /outlier/forget-signin': safe(() => outlier.forgetSignIn())
        },
        status: () => outlier.status(),
        close: () => outlier.close()
    };
}

module.exports = { thirdParty, seasonStage, rateWeights, createService, createOutlierPipeline, runPython, sameLeg, propId, OUTLIER_PRIMER, OUTLIER_GUIDE, matchLeg };
