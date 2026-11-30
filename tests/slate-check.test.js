// CoDev's own schedule check on props tickets: today's games and rosters come from ESPN
// (stood in for here), and a leg whose team doesn't play today can't reach the user.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('../mobile/www/agent-ui/slate-check.js');
const { createMockBackend } = require('./fixtures/mock-agent-backend');
const { launchBrowser, openPage, sendPrompt, waitForChat } = require('./helpers/page-driver');

const team = (id, abbr, location, short) => ({ id, abbreviation: abbr, displayName: `${location} ${short}`, shortDisplayName: short, location, name: short });
const TEAMS = { 30: team('30', 'CHA', 'Charlotte', 'Hornets'), 27: team('27', 'WSH', 'Washington', 'Wizards'), 4: team('4', 'CHI', 'Chicago', 'Bulls'), 17: team('17', 'BKN', 'Brooklyn', 'Nets') };
const ROSTERS = {
    30: ['Brandon Miller', 'Moussa Diabate', 'LaMelo Ball'],
    27: ['Alex Sarr', 'Bilal Coulibaly', { name: 'Kyshawn George', status: 'Out' }],
    4: ['Coby White', 'Matas Buzelis']
};
function espn(url) {
    if (/scoreboard/.test(url)) return { events: [{ id: '1', date: '2026-12-01T00:00Z', status: { type: { state: 'pre', shortDetail: '6:00 PM' } },
        competitions: [{ competitors: [{ homeAway: 'home', team: TEAMS[30] }, { homeAway: 'away', team: TEAMS[27] }] }] }] };
    if (/\/teams$/.test(url)) return { sports: [{ leagues: [{ teams: Object.values(TEAMS).map(t => ({ team: t })) }] }] };
    const id = (url.match(/teams\/(\d+)\/roster/) || [])[1];
    return { athletes: (ROSTERS[id] || []).map(p => (typeof p === 'string' ? { displayName: p } : { displayName: p.name, injuries: [{ status: p.status }] })) };
}
const NOW = Date.parse('2026-11-30T19:30:00Z');

test('legs are checked against today\'s games and rosters', async () => {
    const slate = await C.loadSlate({ fetchJson: async url => espn(url), task: 'best 4 man nba ticket today', now: NOW });
    assert.equal(slate.day, '20261130');
    assert.match(C.slateBlock(slate), /WSH @ CHA .*6:00 PM CST/);
    assert.match(C.slateBlock(slate), /Listed OUT on ESPN today: Kyshawn George \(WSH\)/);
    const check = C.checkLegs('1. Brandon Miller (CHA) Over 21.5 Points\n2. Coby White (CHI) Over 17.5 Points\n3. Moussa Diabate (CHA) Over 21.5 PRA\n4. Kyshawn George (WSH) Over 10.5 Points\n5. Chicago Bulls team total over 110.5', slate);
    assert.deepEqual(check.bad.map(b => b.name), ['Coby White', 'Kyshawn George', 'Chicago Bulls']);
    assert.match(check.bad[0].reason, /not on the roster of any NBA team that plays today/);
    assert.match(check.bad[1].reason, /OUT/);
    assert.match(check.bad[2].reason, /don't play today/);
    assert.deepEqual(check.good.map(g => g.name), ['Brandon Miller', 'Moussa Diabate']);
    assert.match(C.blockedAnswer(check, slate), /CoDev blocked this ticket/);
});

let launched;
test.before(async () => { launched = await launchBrowser(); });
test.after(async () => { if (launched && launched.browser) await launched.browser.close(); });

async function ticketPage(t, steps) {
    const backend = createMockBackend({ workspace: fs.mkdtempSync(path.join(os.tmpdir(), 'codev-slate-')), agentTools: {
        outlier_scan_board: () => 'Brandon Miller last 5: 24, 22, 27, 19, 25. Alex Sarr rebounds last 5: 9, 10, 8, 11, 9.'
    } });
    const url = await backend.listen();
    t.after(() => backend.close());
    const { page, errors } = await openPage(launched.browser, url, { steps });
    await page.route('https://site.api.espn.com/**', route => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(espn(route.request().url())) }));
    return { page, errors };
}

const STALE = '1. Brandon Miller (CHA) Over 21.5 Points\n2. Coby White (CHI) Over 17.5 Points\n3. Moussa Diabate (CHA) Over 21.5 PRA\n4. Matas Buzelis (CHI) Over 16.5 Points';

test('in the page: a ticket with Bulls legs on a day the Bulls don\'t play is sent back, then withheld', async t => {
    if (launched.skip) return t.skip(launched.skip);
    const { page, errors } = await ticketPage(t, [STALE, STALE, STALE]);
    await sendPrompt(page, 'put me together the best 4 man ticket today use the internet not outlier nba');
    await waitForChat(page, /CoDev blocked this ticket/, 60000);
    const calls = await page.evaluate(() => window.__modelCalls);
    assert.match(calls[0].messages.at(-1).content, /\[Today's slate, fetched by CoDev from ESPN/, 'the agent starts from today\'s schedule');
    assert.match(calls[0].messages.at(-1).content, /WSH @ CHA/);
    assert.match(calls[1].messages.at(-1).content, /CoDev schedule check\] These legs can't be played today: Coby White/);
    const reply = await page.evaluate(() => chatSessions.find(s => s.id === activeChatId).messages.at(-1).text);
    assert.match(reply, /Coby White: not on the roster/);
    assert.match(reply, /Matas Buzelis: not on the roster/);
    assert.doesNotMatch(reply, /^1\. Brandon Miller/m, 'the bad ticket itself is not shown');
    assert.deepEqual(errors, []);
});

test('in the page: a ticket from today\'s games passes and says it was checked', async t => {
    if (launched.skip) return t.skip(launched.skip);
    const good = '1. Brandon Miller (CHA) Over 21.5 Points [1]\n2. Alex Sarr (WSH) Over 8.5 Rebounds [1]';
    const { page, errors } = await ticketPage(t, [[{ name: 'outlier_scan_board', arguments: { sport: 'NBA' } }], good]);
    await sendPrompt(page, 'best 2 man nba ticket today');
    await waitForChat(page, /Schedule check: CoDev confirmed on ESPN that Brandon Miller, Alex Sarr play today/, 60000).catch(async err => {
        console.log(JSON.stringify(await page.evaluate(() => [chatSessions.find(s => s.id === activeChatId).messages.map(m => [m.sender, String(m.text).slice(0, 400)]), window.__modelCalls.map(c => c.tools.filter(n => /espn/.test(n)))]), null, 1));
        throw err;
    });
    assert.deepEqual(errors, []);
});

test('old chat stays out of a date-sensitive ask', async t => {
    if (launched.skip) return t.skip(launched.skip);
    const { page } = await ticketPage(t, ['Noted.', 'Here is today.']);
    await page.evaluate(() => {
        const session = chatSessions.find(s => s.id === activeChatId);
        session.messages.push({ sender: '👤 You', text: 'Brandon Miller over 21.5, Coby White over 17.5', at: Date.now() - 5 * 86400000 });
        session.messages.push({ sender: '🤖 PropMetrics', text: 'Strong picks: Miller, White.', at: Date.now() - 5 * 86400000 });
        // An earlier answer from today is left out too: the ticket is rebuilt, not repeated.
        session.messages.push({ sender: '👤 You', text: 'what do you think', at: Date.now() - 60000 });
        session.messages.push({ sender: '🤖 PropMetrics', text: 'Matas Buzelis over 16.5 points.', at: Date.now() - 30000 });
    });
    await sendPrompt(page, 'best 4 man nba ticket today');
    await waitForChat(page, /Here is today|Not verified|blocked|Done/, 60000).catch(async err => {
        console.log(JSON.stringify(await page.evaluate(() => chatSessions.find(s => s.id === activeChatId).messages.map(m => [m.sender, String(m.text).slice(0, 300)])), null, 1));
        throw err;
    });
    const calls = await page.evaluate(() => window.__modelCalls);
    assert.doesNotMatch(JSON.stringify(calls[0].messages), /Coby White over 17\.5/);
    assert.doesNotMatch(JSON.stringify(calls[0].messages), /Buzelis over 16\.5/);
    assert.match(JSON.stringify(calls[0].messages), /what do you think/, "today's own messages from the user stay");
    assert.match(calls[0].system, /^HONESTY COMES FIRST/);
});
