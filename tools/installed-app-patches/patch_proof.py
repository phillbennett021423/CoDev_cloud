# Proof gate, dated history, props research rules, tool-loop fallback, visible step list
# and the OpenAI model fallback, for CoDev's mobile/www/index.html (repo or installed app).
import sys
p = sys.argv[1]
raw = open(p, encoding='utf8', newline='').read()
crlf = '\r\n' in raw
s = raw.replace('\r\n', '\n')
if 'CodevProofGate' in s:
    print('index already patched'); sys.exit(0)
def rep(old, new, optional=False):
    global s
    n = s.count(old)
    if optional and n == 0: return False
    assert n == 1, (n, old[:90])
    s = s.replace(old, new); return True

rep('<script src="agent-ui/qa-loop.js"></script>', '<script src="agent-ui/qa-loop.js"></script>\n    <script src="agent-ui/proof-gate.js"></script>')

# Every agent gets the proof rules.
rep('\n\n4. USE TOOLS ON YOUR OWN INITIATIVE:', '\n\n3b. ${CodevProofGate.PROOF_RULES}\n\n4. USE TOOLS ON YOUR OWN INITIATIVE:')

# Messages remember when they were written.
rep('const message = { sender, text };', 'const message = { sender, text, at: Date.now() };')
rep('return { role: "user", content: clip(String(msg.text)) + (files',
    'return { role: "user", content: `[You, said ${CodevProofGate.historyLabel(msg)}] ` + clip(String(msg.text)) + (files')
rep('let text = `[${sender.replace(/^\\S+\\s+/, "")}] ${clip(String(msg.text))}`;',
    'let text = `[${sender.replace(/^\\S+\\s+/, "")}, answered ${CodevProofGate.historyLabel(msg)}] ${clip(String(msg.text))}`;')

# The tool loop: research counted, the proof check before any answer goes out.
rep('            let nudges = 0;\n', '''            let nudges = 0;
            // PROOF CHECK (agent-ui/proof-gate.js): an answer about current facts that looked
            // nothing up, repeats an old ticket, names players or items nothing this turn
            // mentions, or says "verified" without a source goes back to the agent (twice at
            // most); whatever goes out carries CoDev's own line on what was checked.
            const proofFrom = messages.length;
            let claudeSearches = 0;
            let proofNudges = 0;
            const proofAsked = () => {
                const asked = messages[proofFrom - 1];
                return String(ctx.task || (asked && typeof asked.content === "string" ? asked.content : "") || "");
            };
            const canResearch = tools.some(t => CodevProofGate.RESEARCH_TOOL.test(t.name));
            const proofOf = answer => CodevProofGate.check({ task: proofAsked(), kind: ctx.kind, answer, messages, from: proofFrom, claudeSearches, canResearch });
''')
rep('const step = `🔎 Claude searched: ${search.query}`;', 'if (!search.error) claudeSearches++;\n                    const step = `🔎 Claude searched: ${search.query}`;')
rep('''                if (!calls.length) {
                    logTaskSpend(ctx);
                    // The companion celebrates: the Tada pose after real work, a little groove for a chat reply.
                    CodevCompanion.finished(done.length > 0);
                    return message.content || "";
                }''', '''                if (!calls.length) {
                    const proof = proofOf(message.content || "");
                    if (!proof.ok && canResearch && proofNudges < 2 && round < maxRounds - 1) {
                        proofNudges++;
                        const step = `🧾 Proof check: sent back (${proof.problems.join(", ")})`;
                        logConsoleActivity(`[Proof] ${ctx.agentName || "The agent"}: ${proof.problems.join(", ")}; sent it back to research.`);
                        done.push({ step, ok: true });
                        if (ctx.toolLog) ctx.toolLog.push(step);
                        messages.push({ role: "assistant", content: message.content || "" });
                        messages.push({ role: "user", content: proof.nudge });
                        checkpoint();
                        continue;
                    }
                    logTaskSpend(ctx);
                    // The companion celebrates: the Tada pose after real work, a little groove for a chat reply.
                    CodevCompanion.finished(done.length > 0);
                    return (message.content || "") + CodevProofGate.footer(proof);
                }''')
rep('''            return final.content || "";
        }''', '''            return (final.content || "") + CodevProofGate.footer(proofOf(final.content || ""));
        }''')

# Props research rules, and "not Outlier" means not Outlier.
rep('            const oddsNote = oddsToolNote(tools, askedText);', '''            const propsNote = propsResearchNote(tools, messages);
            if (propsNote && messages[0]?.role === "system") messages[0] = { ...messages[0], content: messages[0].content + "\\n\\n" + propsNote };
            const oddsNote = oddsToolNote(tools, askedText);''')
rep('        function outlierToolNote(tools, messages) {\n', '''        // "Use the internet, not Outlier": the Outlier steps are left out for that request.
        const NO_OUTLIER = /\\b(not|no|don'?t|do not|without|skip|instead of)\\s+(use\\s+|using\\s+)?outlier\\b|\\boutlier\\b[^.\\n]{0,20}\\b(down|broken|stuck|busy)\\b/i;
        const lastUserText = messages => {
            const last = [...(messages || [])].reverse().find(m => m.role === "user" && !/^\\[CoDev/.test(String(m.content || "")));
            return last ? (typeof last.content === "string" ? last.content : JSON.stringify(last.content)) : "";
        };
        // How to research a props ticket for today, for every props request.
        function propsResearchNote(tools, messages) {
            const asked = lastUserText(messages);
            if (!PROPS_TASK.test(asked)) return "";
            const now = new Date();
            const day = now.toLocaleDateString("en-US", { timeZone: "America/Chicago", weekday: "long", year: "numeric", month: "long", day: "numeric" });
            const time = now.toLocaleTimeString("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" });
            return `[Props research] It is ${day}, ${time} Central (CST). Build every ticket fresh for this date: `
                + "1) Look up today's slate first (games and start times in CST) and say which games are still to come. "
                + "2) Use only players whose game is on that slate, who are on that team's current roster and who aren't ruled out on today's injury report. Never reuse a ticket or player list from earlier in the chat, including one the user pasted, unless today's research shows the same games are today. "
                + "3) For each leg, cite numbers you read this turn: the last 5 to 10 games with dates, season average, minutes, and for points or threes the shot volume (FGA, 3PA) and usage, plus any injury usage bump and the opponent's defense against that position. "
                + "4) Favor high shot volume and high usage. Avoid low-volume shooters (few shots or under about 5 three-point attempts for a threes line) even when hit rates look good: minutes alone don't make shots. "
                + "5) Don't use sportsbook odds, juice or line movement as a reason for a pick. "
                + "6) If you can't find a number, say so for that leg instead of estimating it. End with a summary table (player, team and opponent, stat and line, MORE or LESS, the key fact).";
        }

        function outlierToolNote(tools, messages) {
            if (NO_OUTLIER.test(lastUserText(messages))) return tools.some(t => /^outlier_/.test(t.name))
                ? "[Outlier] The user said not to use Outlier for this request, so don't call any outlier_ tool. Research with web_search and read_webpage instead (official injury reports, the league's schedule, each player's game log on ESPN, NBA.com, Basketball-Reference or Pro-Football-Reference)."
                : "";
''')

# A tool loop that breaks: try again without the chat history before answering without tools,
# and never let a tool-less answer pass as researched.
rep('''                        logConsoleActivity(`[Tool] Tool loop failed (${err.message}); answering without tools.`);
                        messages.length = baseLength;
                    }
                }
                return groqChat({ model: TEXT_MODEL, temperature: 0.0, messages });''', '''                        logConsoleActivity(`[Tool] Tool loop failed (${err.message}); trying again without the chat history.`);
                        try {
                            return await runToolLoop([messages[0], { role: "user", content: userMessage }], options.tools);
                        } catch (again) {
                            if (!/tool|function/i.test(again.message)) throw again;
                            logConsoleActivity(`[Tool] Tool loop failed again (${again.message}); answering without tools.`);
                            messages.length = baseLength;
                            const plain = await groqChat({ model: TEXT_MODEL, temperature: 0.0, messages });
                            const proof = CodevProofGate.check({ task: options.tools.task || userMessage, kind: options.tools.kind, answer: plain, messages, from: messages.length });
                            return plain + (CodevProofGate.footer(proof) || "") + `\\n⚠️ CoDev's tools failed for this answer (${again.message.slice(0, 160)}).`;
                        }
                    }
                }
                return groqChat({ model: TEXT_MODEL, temperature: 0.0, messages });''')

# The step list says what was done even while it's folded (and when copied).
rep('''                + `<summary>🧭 What CoDev did: ${toolLog.length} step${toolLog.length === 1 ? "" : "s"}${problems ? `, ${problems} problem${problems === 1 ? "" : "s"}` : ""}</summary><ol>${items}</ol></details>`;''',
    '''                + `<summary>🧭 What CoDev did: ${toolLog.length} step${toolLog.length === 1 ? "" : "s"}${problems ? `, ${problems} problem${problems === 1 ? "" : "s"}` : ""}${stepsPreview(toolLog)}</summary><ol>${items}</ol></details>`;''')
rep('        function renderMessageSteps(toolLog) {\n', '''        // "· 🔎 Searched … · 📖 Read …": the first steps in the folded line itself.
        function stepsPreview(toolLog) {
            const names = toolLog.map(line => String(line).split(" → ")[0].replace(/\\s+/g, " ").trim()).filter(Boolean);
            if (!names.length) return "";
            const shown = names.slice(0, 3).map(n => escapeHtml(n.length > 60 ? n.slice(0, 60) + "…" : n));
            return ` · ${shown.join(" · ")}${names.length > 3 ? ` · +${names.length - 3} more` : ""}`;
        }
        function renderMessageSteps(toolLog) {
''')
s = s.replace('''                return `<li class="${bad ? "step-bad" : ""}">${bad ? "⚠️" : "✓"} ${escapeHtml(line.length > 220 ? line.slice(0, 220) + "…" : line)}</li>`;''',
    '''                line = String(line ?? "").trim() || "(step with no details)";
                return `<li class="${bad ? "step-bad" : ""}">${bad ? "⚠️" : "✓"} ${escapeHtml(line.length > 220 ? line.slice(0, 220) + "…" : line)}</li>`;''')

# OpenAI (installed app only): /v1/models lists models a project may still be barred from,
# so each candidate is tried with a one-token request; a refused model is remembered and the
# strongest working one is used, so the agent doesn't drop to a model too weak to research.
if 'OPENAI_MODEL_PREFERENCE' in s:
    rep('const OPENAI_MODEL_PREFERENCE = ["gpt-5-mini", "gpt-4.1-mini", "gpt-4o-mini", "gpt-5", "gpt-4.1", "gpt-4o", "gpt-5-nano", "gpt-4.1-nano", "o4-mini", "gpt-4-turbo", "gpt-4", "gpt-3.5-turbo"];',
        'const OPENAI_MODEL_PREFERENCE = ["gpt-5-mini", "gpt-5", "gpt-4.1", "gpt-4.1-mini", "gpt-4o", "o4-mini", "gpt-4o-mini", "gpt-5-nano", "gpt-4.1-nano", "gpt-4-turbo", "gpt-4", "gpt-3.5-turbo"];\n'
        '        // Models this key\'s project refused (model_not_found), so they aren\'t picked again.\n'
        '        const openAIRefused = () => { try { return JSON.parse(localStorage.getItem("codev_openai_refused") || "[]"); } catch (err) { return []; } };\n'
        '        const refuseOpenAIModel = id => localStorage.setItem("codev_openai_refused", JSON.stringify([...new Set([...openAIRefused(), id])].slice(-20)));')
    rep('''            return OPENAI_MODEL_PREFERENCE.find(id => chat.includes(id)) || chat.sort()[0] || "";
        }''', '''            const refused = new Set(openAIRefused());
            const candidates = [...OPENAI_MODEL_PREFERENCE.filter(id => chat.includes(id)), ...chat.filter(id => !OPENAI_MODEL_PREFERENCE.includes(id)).sort()]
                .filter(id => !refused.has(id) && id !== openAIModel);
            for (const id of candidates.slice(0, 8)) {
                try {
                    const probe = await fetch("https://api.openai.com/v1/chat/completions", {
                        method: "POST",
                        headers: { "Authorization": `Bearer ${openAIKey}`, "Content-Type": "application/json" },
                        body: JSON.stringify({ model: id, messages: [{ role: "user", content: "hi" }], ...(/^(gpt-5|o\\d)/i.test(id) ? { max_completion_tokens: 16 } : { max_tokens: 1 }) })
                    });
                    if (probe.ok) return id;
                    const reply = await probe.json().catch(() => ({}));
                    if (reply.error?.code === "model_not_found" || probe.status === 404 || probe.status === 403) refuseOpenAIModel(id);
                } catch (err) { /* offline: try the next one */ }
            }
            return "";
        }''')
    rep('''                const failed = openAIModel;
                const pick = await pickOpenAIModel();''', '''                const failed = openAIModel;
                refuseOpenAIModel(failed);
                const pick = await pickOpenAIModel();''')
    print('openai fallback patched')

if crlf: s = s.replace('\n', '\r\n')
open(p, 'w', encoding='utf8', newline='').write(s)
print('index patched')
