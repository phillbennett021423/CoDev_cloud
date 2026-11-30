// The proof check (mobile/www/agent-ui/proof-gate.js) against the answers that went wrong:
// an old ticket handed back as today's, players nothing looked up, and "verified" with no source.
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../mobile/www/agent-ui/proof-gate.js');

const OLD_TICKET = 'Brandon Miller over 21.5 points. Charlotte is missing Knueppel and Schroder. Coby White over 17.5 points. Moussa Diabate over 21.5 PRA. Matas Buzelis over 16.5 points.';
const SAME_AGAIN = '1. Brandon Miller (CHA) Over 21.5 Points\n2. Coby White (CHI) Over 17.5 Points\n3. Moussa Diabate (CHA) Over 21.5 PRA\n4. Matas Buzelis (CHI) Over 16.5 Points';
const ASK = 'put me together the best 4 man ticket today use the internet not outlier nba';

test('an old ticket from earlier in the chat, given back with no research, is sent back and flagged', () => {
    const messages = [{ role: 'system', content: 'rules' }, { role: 'user', content: OLD_TICKET }, { role: 'assistant', content: 'Strong picks.' }, { role: 'user', content: ASK }];
    const result = G.check({ task: ASK, kind: 'props', answer: SAME_AGAIN, messages, from: messages.length });
    assert.equal(result.ok, false);
    assert.deepEqual(result.problems, ['no research', 'repeats an earlier ticket']);
    assert.match(result.nudge, /without looking anything up/);
    assert.match(result.nudge, /Brandon Miller/);
    const footer = G.footer(result);
    assert.match(footer, /Not verified/);
    assert.match(footer, /matches an earlier ticket/);
});

test('the same players pass when today\'s research shows them', () => {
    const messages = [{ role: 'system', content: 'rules' }, { role: 'user', content: OLD_TICKET }, { role: 'user', content: ASK },
        { role: 'assistant', content: '', tool_calls: [{ id: '1' }] },
        { role: 'tool', name: 'web_search', content: 'Hornets vs Bulls tonight: Brandon Miller 24 pts, Coby White 19, Moussa Diabate 12 reb, Matas Buzelis 18' }];
    const result = G.check({ task: ASK, kind: 'props', answer: `${SAME_AGAIN}\nSources: [1]`, messages, from: 3 });
    assert.equal(result.ok, true, result.problems.join(', '));
    assert.equal(result.researched, 1);
    assert.match(G.footer(result), /Proof:.*1 lookup/);
});

test('players nothing this turn mentions are named, so made-up legs are sent back', () => {
    const ask = 'CREATE ME A SECOND HALF TICKET ON THE BROWNS AND RAIDERS GAME';
    const messages = [{ role: 'system', content: 'rules' },
        { role: 'user', content: `${ask}\n\n[Web Search Snippets: x, fetched 2026-11-29]\n[1] Raiders-Browns injury report\nBrock Bowers questionable; Jerry Jeudy and Shedeur Sanders practice` }];
    const answer = '1. Deshaun Watson (CLE) Over 1.5 Passing TDs\n2. Jerry Jeudy (CLE) Over 45.5 Receiving Yards [1]\n3. Nick Chubb (CLE) Over 55.5 Rushing Yards\n4. Hunter Renfrow (LV) Over 3.5 Receptions';
    const result = G.check({ task: ask, kind: 'props', answer, messages, from: 2 });
    assert.equal(result.ok, false);
    assert.deepEqual(result.unbacked, ['Deshaun Watson', 'Nick Chubb', 'Hunter Renfrow']);
    assert.match(result.nudge, /Never make up players/);
    assert.match(G.footer(result), /Nothing CoDev read this turn mentions:.*Nick Chubb/);
});

test('"verified" with nothing looked up is caught, on any kind of question', () => {
    const answer = 'Run Aegis Plate, Frost Band and Iron Crown. All verified for the current patch.';
    const result = G.check({ task: 'what items should I build on this character', kind: 'chat', answer, messages: [{ role: 'system' }, { role: 'user', content: 'x' }], from: 2 });
    assert.ok(result.problems.includes('says verified without proof'));
    assert.match(result.nudge, /accept the correction/);
});

test('code tasks, memory asks and plain chat are left alone', () => {
    assert.equal(G.check({ task: 'fix the build script', kind: 'code', answer: 'Done.' }).ok, true);
    assert.equal(G.needsFreshFacts('Remember that I play NBA props on Dabble', 'chat'), false);
    assert.equal(G.footer(G.check({ task: 'tell me a joke', kind: 'chat', answer: 'Why did the chicken...' })), '');
});

test('earlier messages carry their date, and an old one says it is out of date', () => {
    const now = new Date('2026-11-30T18:00:00Z').getTime();
    assert.match(G.historyLabel({ at: now - 5 * 86400000 }, now), /5 days ago, so its stats, lines, injuries, picks and builds are out of date/);
    assert.match(G.historyLabel({ at: now - 60000 }, now), /today$/);
    assert.match(G.historyLabel({}, now), /date not recorded/);
});
