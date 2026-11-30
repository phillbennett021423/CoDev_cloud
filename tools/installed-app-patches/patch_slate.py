# v2 on top of patch_proof.py: the honesty rule first in every prompt, no old chat for
# date-sensitive asks, and CoDev's own schedule-and-roster check on every props ticket.
import sys
p = sys.argv[1]
raw = open(p, encoding='utf8', newline='').read()
crlf = '\r\n' in raw
s = raw.replace('\r\n', '\n')
assert 'CodevProofGate' in s, 'run patch_proof.py first'
if 'CodevSlateCheck' in s: print('already patched'); sys.exit(0)
def rep(old, new):
    global s
    n = s.count(old); assert n == 1, (n, old[:90]); s = s.replace(old, new)

rep('<script src="agent-ui/proof-gate.js"></script>', '<script src="agent-ui/proof-gate.js"></script>\n    <script src="agent-ui/slate-check.js"></script>')
rep('const fullSystemPrompt = `${technicalGuardrails}', 'const fullSystemPrompt = `${CodevProofGate.HONESTY_RULE}\\n\\n${technicalGuardrails}')

# Date-sensitive asks see only today's messages: an old ticket can't be handed back as new.
rep('            const history = options.history || [];\n', '''            const freshAsk = CodevProofGate.needsFreshFacts(options.tools?.task || userMessage, options.tools?.kind);
            const history = (options.history || []).filter(m => !freshAsk || m.role === "user" && /, today\\] /.test(typeof m.content === "string" ? m.content : ""));
            if (freshAsk && options.history?.length > history.length) logConsoleActivity(`[Chat] Left out ${options.history.length - history.length} earlier message(s) (earlier answers and anything from before today): this ask needs today's facts.`);
''')

# Today's slate, fetched by CoDev before the agent starts on a props ask.
rep('''            const propsNote = propsResearchNote(tools, messages);
            if (propsNote && messages[0]?.role === "system") messages[0] = { ...messages[0], content: messages[0].content + "\\n\\n" + propsNote };
''', '''            const propsNote = propsResearchNote(tools, messages);
            if (propsNote && messages[0]?.role === "system") messages[0] = { ...messages[0], content: messages[0].content + "\\n\\n" + propsNote };
            // SCHEDULE CHECK (agent-ui/slate-check.js): CoDev itself loads today's games and the
            // rosters of the teams still to play, gives them to the agent, and checks each leg.
            let slate = null;
            let slateError = "";
            if (propsNote && !ctx.slateDone) {
                ctx.slateDone = true;
                const askedAt = [...messages].map((m, i) => [m, i]).reverse().find(([m]) => m.role === "user" && typeof m.content === "string");
                try {
                    if (ctx.onStep) ctx.onStep("📅 Loading today's games and rosters from ESPN…");
                    slate = await CodevSlateCheck.loadSlate({ fetchJson: slateFetchJson, task: lastUserText(messages) });
                    ctx.slate = slate;
                    const block = CodevSlateCheck.slateBlock(slate);
                    if (askedAt) messages[askedAt[1]] = { ...askedAt[0], content: `${askedAt[0].content}\\n\\n${block}` };
                    const count = slate.leagues.map(l => `${l.name} ${l.games.length} game(s)`).join(", ");
                    const step = `📅 Today's schedule from ESPN (${slate.label}) → ${count}`;
                    (ctx.progress = ctx.progress || []).push({ step, ok: true });
                    if (ctx.toolLog) ctx.toolLog.push(step);
                    if (Array.isArray(ctx.sources)) slate.leagues.forEach(l => ctx.sources.push({ title: `ESPN ${l.name} schedule, ${slate.label} (checked by CoDev)`, href: l.url }));
                } catch (err) {
                    slateError = err.message;
                    const step = `📅 Today's schedule from ESPN → Error: ${err.message}`;
                    (ctx.progress = ctx.progress || []).push({ step, ok: false });
                    if (ctx.toolLog) ctx.toolLog.push(step);
                }
            } else if (ctx.slate) slate = ctx.slate;
''')

# The legs are checked before the answer goes out, by CoDev, not the model.
rep('''                if (!calls.length) {
                    const proof = proofOf(message.content || "");''', '''                if (!calls.length) {
                    const proof = proofOf(message.content || "");
                    const legs = slate ? CodevSlateCheck.checkLegs(message.content || "", slate) : null;
                    if (legs && legs.bad.length) {
                        proof.ok = false;
                        proof.problems.push("legs that don't play today");
                        proof.nudge = `${proof.nudge || "[CoDev proof check]"} [CoDev schedule check] These legs can't be played today: ${legs.bad.map(b => `${b.name} (${b.reason})`).join("; ")}. Replace them with players from today's games in [Today's slate] above, look up each new player's numbers, and check the rest again.`;
                    }''')
rep('''                    logTaskSpend(ctx);
                    // The companion celebrates: the Tada pose after real work, a little groove for a chat reply.
                    CodevCompanion.finished(done.length > 0);
                    return (message.content || "") + CodevProofGate.footer(proof);''', '''                    logTaskSpend(ctx);
                    // The companion celebrates: the Tada pose after real work, a little groove for a chat reply.
                    CodevCompanion.finished(done.length > 0);
                    return slateVerdict(message.content || "", legs, slate, slateError, propsNote) + CodevProofGate.footer(proof);''')
rep('''            return (final.content || "") + CodevProofGate.footer(proofOf(final.content || ""));''',
    '''            return slateVerdict(final.content || "", slate ? CodevSlateCheck.checkLegs(final.content || "", slate) : null, slate, slateError, propsNote) + CodevProofGate.footer(proofOf(final.content || ""));''')

rep('        function logTaskSpend(ctx) {\n', '''        // A ticket with a leg that doesn't play today is withheld; a clean one says it was checked.
        function slateVerdict(answer, legs, slate, slateError, propsNote) {
            if (!propsNote) return answer;
            if (!slate) return `${answer}\\n\\n---\\n⚠️ Schedule not checked: CoDev couldn't load today's games from ESPN (${slateError || "no answer"}), so make sure every leg's game is today before you play it.`;
            if (legs && legs.bad.length) return CodevSlateCheck.blockedAnswer(legs, slate);
            if (legs && legs.good.length) return `${answer}\\n\\n---\\n📅 Schedule check: CoDev confirmed on ESPN that ${legs.good.map(g => g.name).join(", ")} ${legs.good.length === 1 ? "plays" : "play"} today (${slate.label}).`;
            return answer;
        }

        // ESPN's public JSON: straight from the page when the site allows it, else through
        // CoDev's own page reader (the app's native HTTP or the local server).
        async function slateFetchJson(url) {
            try {
                const response = await fetch(url);
                if (response.ok) return await response.json();
            } catch (err) { /* blocked from the page: read it the other way */ }
            const { status, html } = await fetchPageHtml(url);
            if (status >= 400) throw new Error(`ESPN answered HTTP ${status}`);
            return JSON.parse(html);
        }

        function logTaskSpend(ctx) {
''')
if crlf: s = s.replace('\n', '\r\n')
open(p, 'w', encoding='utf8', newline='').write(s)
print('slate patched')
