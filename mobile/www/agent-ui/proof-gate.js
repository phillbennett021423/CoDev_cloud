// PROOF OR NOTHING: CoDev, not the model, checks that an answer about current facts
// (a props ticket, today's slate, injuries, a game's items or builds, prices, news)
// rests on what the agent actually looked up in this turn. A weak or lazy model can't
// pass off an old ticket from earlier in the chat, made-up players or items that aren't
// in the game, or call something "verified" that it never checked.
//
//   CodevProofGate.needsFreshFacts(task, kind)
//       True for asks whose answer goes stale or must be checked: tickets, props, slates,
//       lineups, injuries, builds and items, patches, prices, news, "look it up", "verify".
//   CodevProofGate.evidenceOf(messages, from)
//       What this turn looked up: the tool results after `from` (the user's message), the
//       [Web Search Snippets] block in that message, and how many research calls ran.
//   CodevProofGate.check({ task, kind, answer, messages, from, claudeSearches, canResearch })
//       { ok, problems, nudge, unbacked, repeated, researched }. `nudge` is the message
//       that sends the agent back to research; CoDev sends it at most twice per answer.
//   CodevProofGate.footer(result)
//       The line CoDev writes under the answer itself: what was checked just now, or a
//       plain warning that nothing was, naming any claim nothing backs.
//   CodevProofGate.historyLabel(msg, now)
//       The date tag on each earlier chat message sent to the model, so a ticket from
//       last week reads as last week's, not as today's.
//
// The same file runs in the page and in Node (tests).
(function (root, factory) {
    if (typeof module === "object" && module.exports) module.exports = factory();
    else root.CodevProofGate = factory();
}(typeof self !== "undefined" ? self : this, function () {
    // Asks whose answers change from day to day or must match the real thing.
    const FRESH_TASK = new RegExp([
        "\\b(tickets?|parlays?|slips?|props?|picks?|legs?|slate|lineups?|starting|injur\\w*|questionable|doubtful|odds|spreads?|over\\/under|more\\/less|more or less)\\b",
        "\\b(tonight|today|todays|today's|right now|this week|latest|current|currently|live|upcoming|next game|yesterday)\\b",
        "\\b(builds?|items?|loadouts?|patch(es)?|meta|tier list)\\b.*\\b(game|patch|season|ranked)\\b",
        "\\b(look (it |this |that |them |these |those )?up|search|google|verify|verified|double.?check|fact.?check|is (it|that|this) true|prove|proof|source|sources)\\b",
        "\\b(price|prices|cost|in stock|release date|news|score|scores|standings|stats|game logs?|box score|roster|depth chart)\\b"
    ].join("|"), "i");
    // A tool whose result is something looked up just now.
    const RESEARCH_TOOL = /(^|__)(web_search|read_webpage|deep_research|wide_research|browser_\w+|outlier_\w+|odds_\w+|fetch\w*|search\w*|read_page|google_search|news\w*|espn\w*|stats\w*|scores?\w*|watch_video|browser_watch_video|query_table|read_attachment|read_screenshots)$/i;
    const FAILED_RESULT = /^(Error|Tool failed|Unknown tool|Not run)\b/;
    // Words that start capitalised phrases without naming a person or a thing.
    const NOT_A_NAME = new Set(("a an the and or but if then so of in on at to for from by with vs vs. versus " +
        "more less over under points point rebounds rebound assists assist threes three pointers pra steals blocks turnovers double triple " +
        "yards yard receptions reception passing rushing receiving touchdowns touchdown tds td interceptions completions attempts " +
        "season hit hits rate rates average median play plays check top player players team teams stat stats line lines verdict matchup " +
        "risk pick picks ticket tickets leg legs summary final today tonight injuries injury report sources source note notes caveat " +
        "game games slate home road away first second half quarter q1 q2 q3 q4 1h 2h ot keep drop cut blocked result results why what how " +
        "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october " +
        "november december cst est pst pt et am pm nba nfl ncaa ncaab ncaaf ncaamb mlb nhl wnba espn outlier prizepicks underdog " +
        "l5 l10 l20 h2h strong moderate low high confidence marginal weak unverified verified confirmed yes no build item items " +
        "core starter relic relics aspect early mid late full build order why notes tips gameplay ability abilities passive ultimate " +
        "step steps option options important warning tip").split(/\s+/));
    const NAME_WORD = "(?:[A-Z][a-z'’]+(?:-[A-Z][a-z'’]+)?|[A-Z]\\.(?:[A-Z]\\.)?|[A-Z]{2,4}(?=\\s[A-Z][a-z]))";
    const NAME_PHRASE = new RegExp(`\\b${NAME_WORD}(?:\\s+(?:of\\s+(?:the\\s+)?|the\\s+)?${NAME_WORD}){1,3}\\b`, "g");

    const norm = text => String(text || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[’']/g, "'").replace(/[^a-z0-9'.\s-]+/g, " ").replace(/\s+/g, " ").trim();

    // Asking CoDev to remember or forget something is about the user, not about the world.
    const MEMORY_ASK = /^\s*(please\s+)?(remember|forget|save|note|don'?t forget)\b/i;

    function needsFreshFacts(task, kind) {
        if (kind === "code") return false;
        if (MEMORY_ASK.test(String(task || ""))) return false;
        return FRESH_TASK.test(String(task || ""));
    }

    // Capitalised names in a text (players, teams' people, items, gods): what the answer
    // claims exists. Phrases made only of stat or layout words are left out.
    function namesIn(text) {
        const found = new Map();
        const body = String(text || "")
            .replace(/```[\s\S]*?```/g, " ")
            .replace(/https?:\/\/\S+/g, " ")
            .replace(/[*_`#>|]/g, " ");
        for (const match of body.matchAll(NAME_PHRASE)) {
            const words = match[0].split(/\s+/).filter(w => !/^(of|the)$/i.test(w));
            const kept = words.filter(w => !NOT_A_NAME.has(w.toLowerCase().replace(/[.’']/g, "")));
            if (kept.length < 2) continue;
            const name = kept.join(" ");
            const key = norm(name);
            if (key.length >= 5 && !found.has(key)) found.set(key, name);
        }
        return [...found.values()];
    }

    // Whether the evidence mentions a name: the whole name, or a person's surname of 4+
    // letters next to the first initial or first name.
    function mentioned(name, evidence) {
        const key = norm(name);
        if (!key) return true;
        if (evidence.includes(key)) return true;
        const words = key.split(" ");
        const last = words[words.length - 1];
        if (last.length >= 4 && words.length >= 2) {
            const first = words[0].replace(/\./g, "");
            const near = new RegExp(`\\b${first.replace(/[^a-z0-9]/g, "")}[a-z.]*\\s+${last.replace(/[^a-z0-9'-]/g, "")}\\b`);
            if (near.test(evidence)) return true;
        }
        return false;
    }

    function contentText(content) {
        if (typeof content === "string") return content;
        if (Array.isArray(content)) return content.map(part => (part && (part.text || part.content)) || "").join("\n");
        return content == null ? "" : JSON.stringify(content);
    }

    // What this turn looked up: tool results after the user's message, plus the web search
    // snippets CoDev put into that message before the agent started.
    function evidenceOf(messages, from = 0) {
        const parts = [];
        let researchCalls = 0;
        let failedCalls = 0;
        const asked = messages[from - 1] || null;
        const snippets = asked && asked.role === "user" ? (contentText(asked.content).replace(/\[Today's slate, fetched by CoDev[\s\S]*$/, "").match(/\[Web Search Snippets:[\s\S]*$/) || [""])[0] : "";
        if (snippets && !/\[Web Search Snippets: (none found|search unavailable)/.test(snippets)) { parts.push(snippets); researchCalls++; }
        // Files and pictures the user attached to this message, as CoDev read them.
        const attached = asked && asked.role === "user" ? (contentText(asked.content).replace(/\[Today's slate, fetched by CoDev[\s\S]*$/, "").match(/\[Attached [^\]]*\][\s\S]*$/) || [""])[0] : "";
        if (attached) { parts.push(attached); researchCalls++; }
        for (const m of messages.slice(from)) {
            if (m.role !== "tool") continue;
            const text = contentText(m.content);
            const research = RESEARCH_TOOL.test(String(m.name || ""));
            if (FAILED_RESULT.test(text.trim())) { if (research) failedCalls++; continue; }
            if (research) researchCalls++;
            parts.push(text);
        }
        return { text: norm(parts.join("\n")), researchCalls, failedCalls };
    }

    // An earlier message (the user's paste or an earlier reply) that shares most of the
    // answer's names: the answer is that ticket again.
    function repeatOf(names, earlier) {
        if (names.length < 3) return null;
        let best = null;
        for (const m of earlier) {
            const text = contentText(m.content);
            const theirs = new Set(namesIn(text).map(norm));
            const shared = names.filter(n => theirs.has(norm(n)));
            if (shared.length >= 3 && shared.length / names.length >= 0.6 && (!best || shared.length > best.shared.length)) best = { shared, role: m.role, date: (text.match(/^\[(?:You|[^\]]*?), (?:said|sent|answered) ([^\]]+)\]/) || [])[1] || "" };
        }
        return best;
    }

    const CLAIMS_PROOF = /\b(verified|confirmed|guaranteed|locks?|100%|definitely|for sure|i checked|outlier-verified)\b/i;

    function check({ task, kind, answer, messages = [], from = 0, claudeSearches = 0, canResearch = true } = {}) {
        const result = { ok: true, problems: [], nudge: "", unbacked: [], repeated: null, researched: 0, fresh: false, claimsProof: false };
        const text = String(answer || "");
        result.fresh = needsFreshFacts(task, kind);
        result.claimsProof = CLAIMS_PROOF.test(text);
        if (!result.fresh && !result.claimsProof) return result;
        const evidence = evidenceOf(messages, from);
        result.researched = evidence.researchCalls + (claudeSearches || 0);
        const names = namesIn(text);
        // Claude's own searches come back inside its reply, not as tool results: their text
        // isn't here, so names can only be held against the rest.
        const checkable = evidence.text.length > 0;
        if (checkable) result.unbacked = names.filter(n => !mentioned(n, evidence.text) && !mentioned(n, norm(task)));
        const earlier = messages.slice(1, Math.max(1, from - 1)).filter(m => m.role === "user" || m.role === "assistant");
        result.repeated = repeatOf(names, earlier);

        const asks = [];
        if (result.fresh && result.researched === 0 && text.trim()) {
            result.problems.push("no research");
            asks.push("You answered without looking anything up in this turn. Earlier messages in this chat are old: their stats, lines, injuries, picks, builds and items may be out of date or wrong. Research it now with your tools for today's date, then answer only from what those results show.");
        }
        if (result.repeated && (result.researched === 0 || result.unbacked.length)) {
            result.problems.push("repeats an earlier ticket");
            asks.push(`Your answer repeats ${result.repeated.role === "user" ? "what the user pasted earlier" : "an earlier answer"} (${result.repeated.shared.slice(0, 6).join(", ")}). That is old. Build it again from today's research; keep a pick only if today's results show the player plays today and the numbers back it.`);
        }
        if (result.unbacked.length && names.length && result.unbacked.length / names.length > 0.25) {
            result.problems.push("names nothing backs");
            asks.push(`These names aren't in anything you looked up this turn: ${result.unbacked.slice(0, 8).join(", ")}. Look each one up (current team, today's game, current stats; for a game, that the item or ability exists in the current version) or drop it. Never make up players, stats, items or sources.`);
        }
        if (result.claimsProof && result.researched === 0) {
            result.problems.push("says verified without proof");
            asks.push("You called something verified, confirmed or a lock, but nothing in this turn shows it. Only say verified when a result in this turn shows it, and name that source.");
        }
        result.ok = result.problems.length === 0;
        if (!result.ok) {
            result.nudge = `[CoDev proof check] ${asks.join(" ")}${canResearch ? "" : " If you can't look it up, say plainly that it is unverified instead of guessing."} If the user corrected you and you can't show a source from this turn that proves your earlier claim, accept the correction and say you were wrong.`;
        }
        return result;
    }

    function footer(result) {
        if (!result || (!result.fresh && !result.claimsProof)) return "";
        const lines = [];
        if (result.researched === 0) {
            lines.push("⚠️ Not verified: CoDev didn't look anything up for this answer, so none of it is proven. Don't bet on it or rely on it as fact. Ask again and it will research first.");
        } else {
            lines.push(`🧾 Proof: this answer rests on ${result.researched} lookup${result.researched === 1 ? "" : "s"} CoDev ran just now. The sources are listed below.`);
        }
        if (result.unbacked && result.unbacked.length) {
            lines.push(`⚠️ Nothing CoDev read this turn mentions: ${result.unbacked.slice(0, 8).join(", ")}. Treat ${result.unbacked.length === 1 ? "it" : "those"} as unverified.`);
        }
        if (result.repeated && (result.researched === 0 || (result.unbacked && result.unbacked.length))) {
            lines.push("⚠️ This matches an earlier ticket in this chat and wasn't rebuilt from today's research.");
        }
        return lines.length ? `\n\n---\n${lines.join("\n")}` : "";
    }

    // "[You, said Tue Nov 25, 6:12 PM]": when an earlier message was written. Messages saved
    // before CoDev kept times get "date not recorded", which reads as old too.
    function historyLabel(msg, now = Date.now()) {
        const at = Number(msg && msg.at);
        if (!Number.isFinite(at) || at <= 0) return "date not recorded, so treat any stats, lines, injuries, picks or builds in it as old";
        const when = new Date(at);
        const today = new Date(now);
        const sameDay = when.toDateString() === today.toDateString();
        const stamp = when.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
        if (sameDay) return `${stamp}, today`;
        const days = Math.max(1, Math.round((new Date(today.toDateString()) - new Date(when.toDateString())) / 86400000));
        return `${stamp}, ${days} day${days === 1 ? "" : "s"} ago, so its stats, lines, injuries, picks and builds are out of date`;
    }

    // The first thing every agent reads, before its own instructions.
    const HONESTY_RULE = `HONESTY COMES FIRST. Stating anything as fact, confirmed or verified without proof from this run (a tool result, a page you read, a file or a CoDev check in this turn) is a lie, and lying to the user is never allowed. "I don't know", "I couldn't find it" and "Not verified" are always acceptable answers. When the user says they checked something themselves (in the game, the app, the site, the box score), their first-hand check beats anything you read: drop your claim, say you were wrong, and only bring it back if a source you open now proves it. Never argue from memory or from something you read earlier.`;

    // Rules every agent gets, whatever its own prompt says.
    const PROOF_RULES = `PROOF OR NOTHING: Only state as fact what a tool result, attached file or [Web Search Snippets] block in THIS turn shows, and cite it. Earlier messages in this chat (yours and the user's, including tickets, picks and builds the user pasted) are dated; anything from an earlier day is old and must be looked up again before you use it. Never give back an earlier ticket or build as today's. Never make up players, rosters, stats, lines, items, abilities, patch notes or sources. Never call anything verified, confirmed or a lock unless a result in this turn shows it, and name that source. If you can't find proof, say plainly "I couldn't verify X" instead of guessing. When the user says you are wrong, check it with your tools; if you can't show proof from this turn that you are right, accept the correction, say you were wrong, and fix the answer. Never argue a point you can't prove.`;

    return { FRESH_TASK, RESEARCH_TOOL, PROOF_RULES, HONESTY_RULE, needsFreshFacts, namesIn, mentioned, evidenceOf, check, footer, historyLabel };
}));
