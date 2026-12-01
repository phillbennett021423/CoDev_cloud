// FX Studio (mobile/www/agent-ui/fx-studio.js and fx-studio-view.js): effects as JSON,
// recipes and presets, the particle simulation, the Godot 4 export, the agents' fx_*
// tools, and one run in the real page where an agent builds an effect from words,
// looks at it and exports it. The model is a stand-in, so no key is needed. When Godot
// is installed (CODEV_GODOT_PATH or godot on the PATH) the export is also loaded in it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const Fx = require('../mobile/www/agent-ui/fx-studio.js');
const { createMockBackend } = require('./fixtures/mock-agent-backend');
const { launchBrowser, openPage, sendPrompt, waitForChat } = require('./helpers/page-driver');

function memoryStorage() {
    const data = {};
    return { getItem: k => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); }, data };
}

test('recipes and presets expand into complete, valid emitters', () => {
    for (const key of Object.keys(Fx.PRESETS)) {
        const { effect, warnings } = Fx.normalizeEffect({ preset: key });
        assert.deepEqual(warnings, [], key);
        assert.ok(effect.emitters.length >= 2, key);
        for (const e of effect.emitters) {
            assert.ok(Fx.KINDS[e.kind], `${key}/${e.name} kind`);
            assert.ok(e.lifetime[0] <= e.lifetime[1]);
            assert.ok(e.color.length >= 2 && e.color.every(c => /^#[0-9a-f]{6}$/.test(c[1])));
        }
        assert.equal(new Set(effect.emitters.map(e => e.name)).size, effect.emitters.length, 'unique emitter names');
    }
    const relay = Fx.normalizeEffect({ preset: 'relay_ultimate' }).effect;
    assert.ok(relay.emitters.some(e => e.kind === 'ghost'), 'afterimages');
    assert.ok(relay.emitters.some(e => e.kind === 'ring' && e.facing === 'flat'), 'ground shockwave');
    assert.equal(relay.impact.targets, 3);
});

test('a recipe takes overrides, bad values are clamped, and the budget holds', () => {
    const { effect, warnings } = Fx.normalizeEffect({
        name: 'Test', emitters: [
            { recipe: 'spark_burst', start: 0.5, color: ['#00ff00', '#003300'], spawn: { burst: 999999 } },
            { recipe: 'not_a_recipe' },
            { kind: 'laser', size: [-5, 'x'], lifetime: 0 },
            ...Array.from({ length: 6 }, () => ({ recipe: 'dash_streaks', spawn: { rate: 5000, duration: 2 }, lifetime: [1, 1] }))
        ]
    });
    const sparks = effect.emitters[0];
    assert.equal(sparks.start, 0.5);
    assert.equal(sparks.kind, 'spark');
    assert.equal(sparks.color[0][1], '#00ff00');
    assert.ok(sparks.spawn.burst <= Fx.MAX_PER_EMITTER);
    assert.ok(warnings.some(w => /no recipe "not_a_recipe"/.test(w)));
    assert.ok(warnings.some(w => /unknown kind "laser"/.test(w)));
    assert.ok(warnings.some(w => /budget/.test(w)));
    assert.equal(effect.emitters[2].kind, 'soft');
    assert.ok(effect.emitters[2].size[0] > 0 && effect.emitters[2].lifetime[0] >= 0.02);
    assert.throws(() => Fx.normalizeEffect('{nope'), /valid JSON/);
});

test('the simulation is deterministic, seeks back and forth, and follows the timeline', () => {
    const { effect } = Fx.normalizeEffect({ preset: 'relay_ultimate' });
    const a = Fx.createSim(effect, 3), b = Fx.createSim(effect, 3);
    a.seek(0.6); b.seek(0.2); b.seek(0.6);
    assert.equal(a.alive(), b.alive());
    assert.deepEqual([...a.frame()[6].pos.slice(0, 6)], [...b.frame()[6].pos.slice(0, 6)]);
    a.seek(0.2); const early = a.alive();
    a.seek(0.36); const hit = a.alive();
    a.seek(effect.duration + 1); const after = a.alive();
    assert.ok(hit > early * 2, 'the hit adds a burst of particles');
    assert.equal(after, 0, 'everything dies out');
    // the dash anchor moves from start to end, easing out
    assert.deepEqual(Fx.actorPos(effect, 0), effect.actor.from);
    assert.deepEqual(Fx.actorPos(effect, 1).map(v => Math.round(v * 100) / 100), effect.actor.to);
    // targets are pushed away after the hit
    const before = Fx.targetStates(effect, 0.3), later = Fx.targetStates(effect, 0.9);
    assert.ok(later[1].pos[2] > before[1].pos[2] + 1, 'knocked back along +Z');
    // sparks with drag slow down; gravity pulls them down
    const sim = Fx.createSim(Fx.normalizeEffect({ name: 'g', emitters: [{ spawn: { burst: 50 }, velocity: { dir: [1, 0, 0], spread: 0, speed: [10, 10] }, drag: 5, gravity: [0, -10, 0], lifetime: [2, 2] }] }).effect);
    sim.seek(0.5); const v1 = sim.frame()[0].vel;
    assert.ok(v1[0] < 10 && v1[0] > 6, `damped x speed ${v1[0]}`);
    assert.ok(v1[1] < -4, 'falling');
});

test('the Godot export is a complete scene with the player, shaders and demo', () => {
    const { effect } = Fx.normalizeEffect({ preset: 'relay_ultimate' });
    const out = Fx.exportGodot(effect);
    assert.equal(out.folder, 'fx/relay_ultimate');
    const scene = out.files['fx/relay_ultimate/relay_ultimate.tscn'];
    assert.match(scene, /^\[gd_scene load_steps=\d+ format=3\]/);
    const sparks = effect.emitters.filter(e => e.kind !== 'ghost').length;
    assert.equal((scene.match(/type="GPUParticles3D"/g) || []).length, sparks);
    assert.equal((scene.match(/type="OmniLight3D"/g) || []).length, effect.lights.length);
    assert.match(scene, /script = ExtResource\("4_after"\)/);
    assert.match(scene, /transform_align = 3/, 'sparks stretch along their velocity');
    assert.match(scene, /orientation = 1/, 'the shockwave lies flat');
    // every SubResource used is defined, and load_steps is right
    const defined = new Set([...scene.matchAll(/\[sub_resource type="\w+" id="([^"]+)"\]/g)].map(m => m[1]));
    for (const m of scene.matchAll(/SubResource\("([^"]+)"\)/g)) assert.ok(defined.has(m[1]), `undefined ${m[1]}`);
    const ext = (scene.match(/\[ext_resource /g) || []).length;
    assert.equal(+/load_steps=(\d+)/.exec(scene)[1], ext + defined.size + 1);
    // the node paths the player script drives exist in the scene
    const player = out.files['fx/relay_ultimate/fx_player.gd'];
    for (const m of player.matchAll(/"path": "([^"]+)"/g)) {
        const name = m[1].split('/').pop(), parent = m[1].includes('/') ? m[1].split('/')[0] : '.';
        assert.match(scene, new RegExp(`\\[node name="${name}" type="\\w+" parent="${parent.replace('.', '\\.')}"\\]`), m[1]);
    }
    assert.match(player, /const HIT_TIME := 0\.33/);
    assert.match(out.files['fx/relay_ultimate/fx_particle_add.gdshader'], /blend_add/);
    assert.match(out.files['fx/relay_ultimate/fx_particle_mix.gdshader'], /blend_mix/);
    assert.match(out.files['fx/relay_ultimate/relay_ultimate_demo.tscn'], /instance=ExtResource\("1_fx"\)/);
    assert.deepEqual(Fx.normalizeEffect(out.files['fx/relay_ultimate/relay_ultimate.fx.json']).effect.emitters.length, effect.emitters.length, 'the JSON round-trips');
    assert.equal(Fx.exportGodot(effect, { folder: 'res://vfx/relay/' }).folder, 'vfx/relay');
});

function findGodot() {
    if (process.env.CODEV_GODOT_PATH && fs.existsSync(process.env.CODEV_GODOT_PATH)) return process.env.CODEV_GODOT_PATH;
    for (const dir of String(process.env.PATH || '').split(path.delimiter)) for (const name of ['godot', 'godot4', 'Godot']) {
        const file = path.join(dir, name);
        if (fs.existsSync(file)) return file;
    }
    return '';
}

test('every preset loads and runs in Godot with no errors', { skip: !findGodot() && 'Godot is not installed (set CODEV_GODOT_PATH)' }, () => {
    const godot = findGodot();
    for (const key of Object.keys(Fx.PRESETS)) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-fx-godot-'));
        const out = Fx.exportGodot(Fx.normalizeEffect({ preset: key }).effect);
        for (const [file, text] of Object.entries(out.files)) { fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); }
        fs.writeFileSync(path.join(dir, 'project.godot'), `config_version=5\n\n[application]\nconfig/name="fx"\nrun/main_scene="${out.demo}"\n`);
        const run = args => { try { return execFileSync(godot, ['--headless', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 }); } catch (err) { return `${err.stdout || ''}${err.stderr || ''}`; } };
        const log = run(['--import']) + run(['--quit-after', '90']);
        assert.doesNotMatch(log, /SCRIPT ERROR|SHADER ERROR|Parse Error|ERROR: /, `${key}:\n${log.slice(-3000)}`);
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('the fx tools build, edit, list and export effects', async () => {
    const store = Fx.createFxStore(memoryStorage());
    const opened = [], exported = [];
    const tools = Object.fromEntries(Fx.buildFxTools(store, { open: n => opened.push(n), exportFiles: async out => { exported.push(out); return 'into the test folder'; } }).map(t => [t.name, t]));
    assert.ok(!tools.fx_look, 'no fx_look without a renderer');
    let reply = await tools.fx_build.run({ effect: { name: 'Frost Nova', emitters: [{ recipe: 'shockwave', color: ['#bfefff', '#2a6bff'] }, { recipe: 'spark_burst' }] } });
    assert.match(reply, /Saved "Frost Nova"/);
    assert.deepEqual(opened, ['Frost Nova']);
    reply = await tools.fx_edit.run({ name: 'frost nova', emitters: [{ name: 'Spark burst', spawn: { burst: 200 } }, { name: 'Nope' }], add: [{ recipe: 'embers' }], remove: ['Shockwave'], set: { duration: 2.5 } });
    assert.match(reply, /No emitter named "Nope"/);
    const fx = store.get('Frost Nova');
    assert.deepEqual(fx.emitters.map(e => e.name), ['Spark burst', 'Embers']);
    assert.equal(fx.emitters[0].spawn.burst, 200);
    assert.equal(fx.duration, 2.5);
    assert.match(await tools.fx_get.run({}), /Frost Nova: 2 emitters/);
    assert.equal(JSON.parse(await tools.fx_get.run({ name: 'Frost Nova' })).name, 'Frost Nova');
    reply = await tools.fx_export_godot.run({ name: 'Frost Nova' });
    assert.match(reply, /Exported "Frost Nova" \(10 files\) into the test folder/);
    assert.ok(exported[0].files['fx/frost_nova/frost_nova.tscn']);
    assert.match(await tools.fx_edit.run({ name: 'Ghost' }), /^Error: no effect named "Ghost"/);
    assert.ok(Fx.isFxTask('make a fire explosion with sparks') && Fx.isFxTask('Relay ultimate VFX') && !Fx.isFxTask('what is 2 + 2'));
});

let launched;
test.before(async () => { launched = await launchBrowser(); });
test.after(async () => { if (launched && launched.browser) await launched.browser.close(); });

test('in the page: an agent builds an effect from words, looks at it, and it plays in FX Studio', async t => {
    if (launched.skip) return t.skip(launched.skip);
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-fx-'));
    const backend = createMockBackend({ workspace });
    const url = await backend.listen();
    t.after(() => backend.close());
    const { page, errors } = await openPage(launched.browser, url, { steps: [
        [{ name: 'fx_build', arguments: { effect: { name: 'Storm Strike', impact: { at: [0, 0, 0], time: 0.2, targets: 2 }, emitters: [{ recipe: 'impact_flash', start: 0.2 }, { recipe: 'spark_burst', start: 0.2, color: ['#ffffff', '#7fdcff', '#1f4bff'] }, { recipe: 'shockwave', start: 0.2 }] } } }],
        [{ name: 'fx_look', arguments: { name: 'Storm Strike', times: [0.1, 0.25, 0.5] } }],
        [{ name: 'fx_edit', arguments: { name: 'Storm Strike', emitters: [{ name: 'Spark burst', spawn: { burst: 220 } }] } }],
        'Storm Strike is ready in FX Studio.'
    ] });
    await page.uncheck('#isSandboxCheckbox').catch(() => {});
    await page.evaluate(() => { window.describeToolImagesInWords = async (images) => `\n[seen ${images.length} picture(s), ${images[0].length} bytes]`; });
    await sendPrompt(page, 'Make a blue lightning strike VFX with sparks and a shockwave');
    await waitForChat(page, /Storm Strike is ready/, 60000);
    const calls = await page.evaluate(() => window.__modelCalls);
    assert.ok(calls[0].tools.includes('fx_build') && calls[0].tools.includes('fx_look') && calls[0].tools.includes('fx_export_godot'));
    assert.match(calls[0].system, /\[FX Studio\]/);
    const lookResult = calls[2].messages.filter(m => m.role === 'tool').pop().content;
    assert.match(lookResult, /Frames of "Storm Strike" at 0\.10, 0\.25, 0\.50 s/);
    assert.match(lookResult, /seen 1 picture\(s\), \d{4,} bytes/, 'a real rendered picture');
    const saved = await page.evaluate(() => fxStore.get('Storm Strike'));
    assert.equal(saved.emitters.find(e => e.name === 'Spark burst').spawn.burst, 220);
    // the FX tab shows it, with the preview drawing particles
    await page.evaluate(() => switchView('fx'));
    await page.waitForFunction(() => /particles/.test(document.querySelector('#view-fx .fx-hud')?.textContent || ''), null, { timeout: 20000 });
    assert.equal(await page.evaluate(() => document.querySelector('#view-fx select').value), 'Storm Strike');
    assert.ok((await page.evaluate(() => document.querySelectorAll('#view-fx .fx-em').length)) === 3);
    // an unrelated question gets no fx tools
    await page.evaluate(() => switchView('chat'));
    await sendPrompt(page, 'What is 2 + 2?');
    await waitForChat(page, /Done\./);
    const last = await page.evaluate(() => window.__modelCalls[window.__modelCalls.length - 1]);
    assert.ok(!last.tools.includes('fx_build'), 'no fx tools for an unrelated question');
    assert.deepEqual(errors, []);
});
