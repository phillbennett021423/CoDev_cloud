// TODAY'S SLATE, CHECKED BY CODEV ITSELF: before a props ticket goes out, CoDev fetches
// today's schedule (Central time) and the rosters of the teams still to play from ESPN's
// public scoreboard, gives that to the agent as its starting facts, and then checks every
// leg of the answer against it. A player whose team doesn't play today, whose game is
// already over, or who is listed Out can't be on the ticket: the agent is sent back, and
// if it still won't fix it, CoDev withholds the ticket and says why. No model can talk
// its way past this, because the model never decides it.
//
//   CodevSlateCheck.sportsFor(task)          which leagues the ask is about
//   CodevSlateCheck.dayKey(now)              today's date in Central time, as YYYYMMDD
//   CodevSlateCheck.loadSlate({ fetchJson, task, now })
//       { day, label, leagues: [{ key, name, url, games, teams, players }] } or throws.
//   CodevSlateCheck.slateBlock(slate)        the facts block for the agent's prompt
//   CodevSlateCheck.checkLegs(answer, slate) { checked, bad: [{ name, reason }], good: [...] }
//   CodevSlateCheck.blockedAnswer(check, slate)  what CoDev shows instead of a bad ticket
//
// The same file runs in the page and in Node (tests).
(function (root, factory) {
    if (typeof module === "object" && module.exports) module.exports = factory();
    else root.CodevSlateCheck = factory();
}(typeof self !== "undefined" ? self : this, function () {
    const API = "https://site.api.espn.com/apis/site/v2/sports";
    const LEAGUES = {
        nba: { path: "basketball/nba", name: "NBA", rosters: true, words: /\b(nba|basketball|hoops)\b/i },
        nfl: { path: "football/nfl", name: "NFL", rosters: true, words: /\b(nfl|football|touchdowns?|passing|rushing|receiving|receptions|qb|wr|rb|te)\b/i },
        ncaab: { path: "basketball/mens-college-basketball", name: "NCAA men's basketball", rosters: false, words: /\b(ncaab|ncaamb|cbb|college basketball|march madness)\b/i },
        ncaaf: { path: "football/college-football", name: "NCAA football", rosters: false, words: /\b(ncaaf|cfb|college football)\b/i },
        wnba: { path: "basketball/wnba", name: "WNBA", rosters: true, words: /\bwnba\b/i }
    };
    const STAT_LINE = /\b(points?|pts|rebounds?|reb|assists?|ast|pra|p\+r\+a|pts\+reb\+ast|threes?|3-?pointers?|3pm|steals?|blocks?|turnovers?|double[- ]double|triple[- ]double|yards?|yds|receptions?|rec|touchdowns?|tds?|completions?|attempts?|interceptions?|rush|pass|more|less|over|under|higher|lower)\b/i;
    const NUMBER = /\d+(\.\d+)?/;

    const norm = text => String(text || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[’']/g, "").replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, "").replace(/[^a-z0-9\s]+/g, " ").replace(/\s+/g, " ").trim();

    function sportsFor(task) {
        const text = String(task || "");
        const picked = Object.keys(LEAGUES).filter(key => LEAGUES[key].words.test(text));
        // "wnba" also says "nba": keep only the WNBA then.
        if (picked.includes("wnba") && !/\bnba\b/i.test(text.replace(/\bwnba\b/ig, ""))) return picked.filter(k => k !== "nba");
        return picked.length ? picked : ["nba", "nfl"];
    }

    function dayKey(now = Date.now()) {
        const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(now));
        const get = type => parts.find(p => p.type === type).value;
        return `${get("year")}${get("month")}${get("day")}`;
    }

    const cst = iso => new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" });

    function teamOf(raw) {
        const t = raw || {};
        return { id: String(t.id || ""), abbr: String(t.abbreviation || ""), name: String(t.displayName || ""), short: String(t.shortDisplayName || t.name || ""), location: String(t.location || "") };
    }

    // The roster endpoint lists athletes flat (NBA) or grouped by position (NFL).
    function rosterAthletes(data) {
        const list = (data && data.athletes) || [];
        return list.flatMap(a => (a && Array.isArray(a.items) ? a.items : [a])).filter(Boolean);
    }

    async function loadSlate({ fetchJson, task, now = Date.now(), timeoutMs = 15000 } = {}) {
        const day = dayKey(now);
        const label = new Date(now).toLocaleDateString("en-US", { timeZone: "America/Chicago", weekday: "long", month: "long", day: "numeric", year: "numeric" });
        const withTimeout = (promise, what) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} took too long`)), timeoutMs))]);
        const leagues = await Promise.all(sportsFor(task).map(async key => {
            const league = LEAGUES[key];
            const url = `${API}/${league.path}/scoreboard?dates=${day}${key.startsWith("ncaa") ? "&groups=50&limit=400" : ""}`;
            const board = await withTimeout(fetchJson(url), `ESPN's ${league.name} schedule`);
            const games = (board.events || []).map(event => {
                const comp = (event.competitions || [])[0] || {};
                const side = where => teamOf(((comp.competitors || []).find(c => c.homeAway === where) || {}).team);
                const state = (event.status && event.status.type && event.status.type.state) || "pre";
                return { id: String(event.id || ""), away: side("away"), home: side("home"), start: event.date, startCST: event.date ? cst(event.date) : "", state, detail: (event.status && event.status.type && event.status.type.shortDetail) || "" };
            });
            // Every team in the league, to tell "the Bulls don't play today" from an unknown name.
            let teams = [];
            try {
                const all = await withTimeout(fetchJson(`${API}/${league.path}/teams${key.startsWith("ncaa") ? "?limit=1000" : ""}`), `ESPN's ${league.name} teams`);
                teams = (((all.sports || [])[0] || {}).leagues || [])[0]?.teams?.map(t => teamOf(t.team)) || [];
            } catch (err) { /* the schedule alone still checks the teams it names */ }
            const players = new Map();
            if (league.rosters) {
                const live = games.filter(g => g.state !== "post");
                await Promise.all(live.flatMap(g => [g.away, g.home]).map(async team => {
                    try {
                        const roster = await withTimeout(fetchJson(`${API}/${league.path}/teams/${team.id}/roster`), `${team.name}'s roster`);
                        for (const a of rosterAthletes(roster)) {
                            const injury = (a.injuries || [])[0];
                            const status = String((injury && (injury.status || (injury.type && injury.type.description))) || "");
                            players.set(norm(a.displayName || a.fullName), { name: a.displayName || a.fullName, team: team.abbr, status });
                        }
                    } catch (err) { /* a roster that didn't load leaves its players unchecked, not rejected */ }
                }));
                // Players on teams whose game is already over today, so "his game is over" can be said.
                const done = games.filter(g => g.state === "post");
                await Promise.all(done.flatMap(g => [g.away, g.home]).map(async team => {
                    try {
                        const roster = await withTimeout(fetchJson(`${API}/${league.path}/teams/${team.id}/roster`), `${team.name}'s roster`);
                        for (const a of rosterAthletes(roster)) {
                            const key2 = norm(a.displayName || a.fullName);
                            if (!players.has(key2)) players.set(key2, { name: a.displayName || a.fullName, team: team.abbr, status: "", finished: true });
                        }
                    } catch (err) { /* unchecked */ }
                }));
            }
            return { key, name: league.name, url, games, teams, players, rosters: league.rosters };
        }));
        return { day, label, leagues };
    }

    function slateBlock(slate) {
        const lines = [`[Today's slate, fetched by CoDev from ESPN just now: ${slate.label}, times in Central (CST). This is the only list of games that count today.]`];
        for (const league of slate.leagues) {
            const left = league.games.filter(g => g.state !== "post");
            if (!league.games.length) { lines.push(`${league.name}: no games today. Don't pick ${league.name} players.`); continue; }
            lines.push(`${league.name} (${league.url}):`);
            for (const g of league.games) lines.push(`- ${g.away.abbr} @ ${g.home.abbr} (${g.away.name} at ${g.home.name}), ${g.state === "post" ? "FINAL, already played: no picks" : g.state === "in" ? `LIVE now (${g.detail})` : `${g.startCST} CST`}`);
            if (league.rosters && league.players.size) {
                const out = [...league.players.values()].filter(p => !p.finished && /^out$/i.test(p.status)).map(p => `${p.name} (${p.team})`);
                if (out.length) lines.push(`Listed OUT on ESPN today: ${out.slice(0, 60).join(", ")}.`);
            }
            if (!left.length) lines.push(`Every ${league.name} game today is already over.`);
        }
        lines.push("Start from these games: pick candidates from the teams above whose games are still to come, then research each one. Don't start from player names in earlier messages or in search results about other days. CoDev checks every leg against this list and today's rosters before the ticket is shown.");
        return lines.join("\n");
    }

    // The ticket's legs: lines that name a stat and a number (or More/Less), and the names in them.
    const NOT_A_PLAYER = /^(season|hit|hits|play|last|average|avg|defensive|offensive|defense|offense|rating|usage|line|lines|total|spread|game|games|team|teams|player|players|points?|rebounds?|assists?|final|summary|projected|projection|model|matchup|home|road|away|opponent|over|under|more|less|first|second|half|quarter|top|pick|picks|leg|legs|ticket|parlay|slate|odds|stat|stats|minutes|shots?|attempts|volume|pace|injury|injuries|outlier|espn|prizepicks|underdog|dabble|l5|l10|l20|h2h|cst|est|pm|am|nba|nfl|ncaa|wnba|today|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i;
    const NAME = /\b([A-Z][a-zA-Z'’.-]+(?:\s+(?:[A-Z][a-zA-Z'’.-]+|de|da|van|von|le|la)){1,3})\b/g;
    function legNames(answer) {
        const names = new Map();
        for (const raw of String(answer || "").split(/\n/)) {
            const line = raw.replace(/[*_`#>]/g, " ");
            if (!STAT_LINE.test(line) || !NUMBER.test(line)) continue;
            // A table row's first cell, or the start of a numbered or bulleted leg.
            const lead = line.includes("|") ? line.split("|").map(c => c.trim()).filter(Boolean)[0] || "" : line.replace(/^\s*(\d+[.)]|[-•])\s*/, "");
            const match = lead.match(NAME);
            if (match) {
                const name = match[0].replace(/\s+(Over|Under|More|Less|Points?|Rebounds?|Assists?|PRA)$/i, "").trim();
                const words = name.split(/\s+/);
                if (words.length >= 2 && !words.some(w => NOT_A_PLAYER.test(w))) names.set(norm(name), name);
            }
        }
        return [...names.values()];
    }

    function findTeam(name, league) {
        const key = norm(name);
        return league.teams.find(t => [t.name, t.short, `${t.location} ${t.short}`].some(n => n && norm(n) === key))
            || league.games.flatMap(g => [g.away, g.home]).find(t => [t.name, t.short].some(n => n && norm(n) === key));
    }

    function checkLegs(answer, slate) {
        const names = legNames(answer);
        const bad = [];
        const good = [];
        for (const name of names) {
            const key = norm(name);
            let verdict = null;
            for (const league of slate.leagues) {
                const team = findTeam(name, league);
                if (team) {
                    const game = league.games.find(g => g.away.id === team.id || g.home.id === team.id);
                    verdict = !game ? { bad: `the ${team.name} don't play today` } : game.state === "post" ? { bad: `the ${team.name}' game today is already over` } : { ok: `${team.name} play today` };
                    break;
                }
                if (!league.rosters) continue;
                const player = league.players.get(key);
                if (player) {
                    verdict = player.finished ? { bad: `${player.team}'s game today is already over` }
                        : /^out$/i.test(player.status) ? { bad: `listed OUT on ESPN today (${player.team})` }
                        : { ok: `${player.team} plays today${player.status ? ` (${player.status})` : ""}` };
                    break;
                }
            }
            if (!verdict) {
                const rosterLeagues = slate.leagues.filter(l => l.rosters && l.players.size);
                if (rosterLeagues.length) verdict = { bad: `not on the roster of any ${rosterLeagues.map(l => l.name).join(" or ")} team that plays today` };
            }
            if (verdict && verdict.bad) bad.push({ name, reason: verdict.bad });
            else if (verdict) good.push({ name, reason: verdict.ok });
        }
        return { checked: names.length, bad, good };
    }

    function blockedAnswer(check, slate) {
        const sources = slate.leagues.map(l => `${l.name}: ${l.url}`).join("\n");
        return [
            "❌ CoDev blocked this ticket. Its schedule check found legs that can't be played today:",
            ...check.bad.map(b => `- ${b.name}: ${b.reason}`),
            check.good.length ? `Checked OK: ${check.good.map(g => `${g.name} (${g.reason})`).join(", ")}.` : "",
            `Today's games, as CoDev fetched them from ESPN (${slate.label}):`,
            ...slate.leagues.flatMap(l => l.games.length ? l.games.map(g => `- ${l.name}: ${g.away.abbr} @ ${g.home.abbr}, ${g.state === "post" ? "final" : g.state === "in" ? "live" : `${g.startCST} CST`}`) : [`- ${l.name}: no games today`]),
            sources,
            "Ask again and the agent will rebuild the ticket from today's games only."
        ].filter(Boolean).join("\n");
    }

    return { LEAGUES, sportsFor, dayKey, loadSlate, slateBlock, legNames, checkLegs, blockedAnswer };
}));
