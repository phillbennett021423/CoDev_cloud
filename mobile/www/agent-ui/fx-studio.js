// FX Studio: CoDev's own Niagara-style effects maker.
//
// An effect is plain JSON: a timeline of emitters (sparks, glows, rings, smoke,
// afterimages...), lights, camera shake, hit-stop and an optional dash track for the
// character, so an agent can write one from a plain-words description and the user can
// tweak it in the 🎆 FX Studio tab. This file has everything that isn't drawing:
//
//   CodevFx.RECIPES / CodevFx.PRESETS        tuned building blocks and whole effects
//   CodevFx.normalizeEffect(spec)            fills defaults, expands recipes, clamps to budget
//   CodevFx.createSim(effect, seed)          the particle simulation (seek/step), shared by the
//                                            live preview and the tests, so they can't disagree
//   CodevFx.exportGodot(effect)              { path: text } files for a Godot 4 project:
//                                            GPUParticles3D scene, shaders, player script,
//                                            afterimage script and a demo scene
//   CodevFx.createFxStore(storage)           the user's effects, kept in localStorage
//   CodevFx.buildFxTools(store, deps)        fx_build / fx_edit / fx_get / fx_look / fx_export_godot
//
// The simulation follows Godot's ParticleProcessMaterial rules (world-space particles,
// linear damping, gravity, scale and color over lifetime), so what plays in the preview is
// what plays in the game. The preview's shapes are drawn by the same formulas as the
// exported fx_particle.gdshader.
//
// Runs in the page (window.CodevFx) and in Node (tests), like story-studio.js.
(function (root, factory) {
    if (typeof module === "object" && module.exports) module.exports = factory();
    else root.CodevFx = factory();
})(typeof self !== "undefined" ? self : this, function () {
    "use strict";

    const STORE_KEY = "codev_fx_studio";
    const MAX_EFFECTS = 60;
    const MAX_EMITTERS = 24;
    const MAX_PER_EMITTER = 1500;     // live particles in one emitter
    const MAX_TOTAL = 4000;           // live particles in a whole effect (Continuum targets 4 GB / 30 FPS devices)
    const MAX_DURATION = 12;
    const STEP = 1 / 60;

    const KINDS = {
        soft: { id: 0, label: "Soft glow", note: "round glow with a hot core: energy, embers, dust" },
        spark: { id: 1, label: "Spark streak", note: "thin streak stretched along its velocity: sparks, speed lines, debris" },
        ring: { id: 2, label: "Ring", note: "thin ring: shockwaves (lay it flat with facing \"flat\")" },
        flare: { id: 3, label: "Flare", note: "star flare with rays: impact flashes, glints" },
        smoke: { id: 4, label: "Smoke", note: "billowy puff: smoke, dust clouds (use blend \"alpha\" for dark smoke)" },
        shard: { id: 5, label: "Shard", note: "diamond shard: crystal or glass bits, energy shards" },
        arc: { id: 6, label: "Slash arc", note: "crescent: sword slashes, strike arcs" },
        glow: { id: 7, label: "Wide glow", note: "very soft wide glow: auras, light blooms" },
        ghost: { id: 8, label: "Afterimage", note: "copies of the character's pose left behind: dashes, teleports (attach \"actor\")" }
    };
    const SHAPES = ["point", "sphere", "sphere_surface", "box", "ring", "disc", "line"];
    const ATTACH = ["world", "actor", "impact"];
    const FACING = ["camera", "velocity", "flat"];
    const EASES = ["linear", "quad_out", "expo_out", "expo_in", "quad_in_out"];

    // ---------- small helpers ----------
    const num = (v, d) => (typeof v === "number" && isFinite(v) ? v : (typeof v === "string" && v.trim() !== "" && isFinite(+v) ? +v : d));
    const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
    const vec3 = (v, d) => (Array.isArray(v) && v.length >= 3 ? [num(v[0], d[0]), num(v[1], d[1]), num(v[2], d[2])] : d.slice());
    function range(v, d, lo, hi) {
        let a, b;
        if (Array.isArray(v)) { a = num(v[0], d[0]); b = num(v[1] ?? v[0], d[1]); }
        else if (typeof v === "number") { a = b = v; }
        else { a = d[0]; b = d[1]; }
        if (a > b) [a, b] = [b, a];
        return [clamp(a, lo, hi), clamp(b, lo, hi)];
    }
    const slug = s => String(s || "effect").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "effect";
    const clone = v => JSON.parse(JSON.stringify(v));

    function hexToRgb(hex) {
        const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || "").trim());
        if (!m) return NAMED[String(hex || "").toLowerCase().trim()] ? hexToRgb(NAMED[String(hex).toLowerCase().trim()]) : [1, 1, 1];
        let h = m[1];
        if (h.length === 3) h = h.split("").map(c => c + c).join("");
        return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
    }
    const NAMED = { white: "#ffffff", black: "#000000", red: "#ff2020", orange: "#ff7a1a", yellow: "#ffd23a", gold: "#ffb52e", green: "#36ff6a",
        cyan: "#38f0ff", blue: "#2a6bff", purple: "#9b3cff", violet: "#b45cff", pink: "#ff4fb8", magenta: "#ff2bd6", grey: "#808080", gray: "#808080" };
    const toHex = rgb => "#" + rgb.map(c => Math.round(clamp(c, 0, 1) * 255).toString(16).padStart(2, "0")).join("");

    // A gradient is [[t, "#hex", alpha], ...]; a curve is [[t, value], ...]. Both sorted by t.
    function normGradient(g, fallback) {
        if (typeof g === "string") g = [[0, g, 1], [1, g, 0]];
        if (!Array.isArray(g) || !g.length) g = fallback;
        const stops = g.map((s, i, all) => {
            if (typeof s === "string") return [all.length === 1 ? 0 : i / (all.length - 1), toHex(hexToRgb(s)), 1];
            if (s && !Array.isArray(s)) return [clamp(num(s.t, 0), 0, 1), toHex(hexToRgb(s.color)), clamp(num(s.alpha ?? s.a, 1), 0, 1)];
            return [clamp(num(s[0], 0), 0, 1), toHex(hexToRgb(s[1])), clamp(num(s[2], 1), 0, 1)];
        }).sort((a, b) => a[0] - b[0]).slice(0, 8);
        return stops.length ? stops : clone(fallback);
    }
    function normCurve(c, fallback) {
        if (!Array.isArray(c) || !c.length) c = fallback;
        const pts = c.map((p, i, all) => (Array.isArray(p) ? [clamp(num(p[0], 0), 0, 1), clamp(num(p[1], 1), 0, 10)] : [all.length === 1 ? 0 : i / (all.length - 1), clamp(num(p, 1), 0, 10)]))
            .sort((a, b) => a[0] - b[0]).slice(0, 8);
        return pts.length ? pts : clone(fallback);
    }
    function sampleCurve(pts, t) {
        if (t <= pts[0][0]) return pts[0][1];
        for (let i = 1; i < pts.length; i++) {
            if (t <= pts[i][0]) {
                const a = pts[i - 1], b = pts[i], span = b[0] - a[0];
                return span <= 0 ? b[1] : a[1] + (b[1] - a[1]) * ((t - a[0]) / span);
            }
        }
        return pts[pts.length - 1][1];
    }
    // -> [r, g, b, a] in 0..1
    function sampleGradient(stops, t, out) {
        out = out || [0, 0, 0, 0];
        let a = stops[0], b = stops[stops.length - 1];
        if (t <= a[0]) b = a;
        else if (t >= b[0]) a = b;
        else for (let i = 1; i < stops.length; i++) if (t <= stops[i][0]) { a = stops[i - 1]; b = stops[i]; break; }
        const span = b[0] - a[0], f = span > 0 ? (t - a[0]) / span : 0;
        const ca = a._rgb || (a._rgb = hexToRgb(a[1])), cb = b._rgb || (b._rgb = hexToRgb(b[1]));
        out[0] = ca[0] + (cb[0] - ca[0]) * f; out[1] = ca[1] + (cb[1] - ca[1]) * f; out[2] = ca[2] + (cb[2] - ca[2]) * f;
        out[3] = a[2] + (b[2] - a[2]) * f;
        return out;
    }
    function ease(name, t) {
        t = clamp(t, 0, 1);
        switch (name) {
            case "quad_out": return 1 - (1 - t) * (1 - t);
            case "expo_out": return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
            case "expo_in": return t <= 0 ? 0 : Math.pow(2, 10 * t - 10);
            case "quad_in_out": return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
            default: return t;
        }
    }

    // ---------- recipes: tuned building blocks an agent (or the user) starts from ----------
    // Each is a partial emitter; an emitter written as { "recipe": "spark_burst", ...overrides }
    // gets the recipe's values with the overrides on top.
    const RECIPES = {
        dash_streaks: { about: "speed lines streaming off a dashing character", emitter: {
            name: "Dash streaks", attach: "actor", start: 0, spawn: { rate: 260, duration: 0.3 },
            shape: { type: "box", size: [0.7, 1.6, 0.4] }, offset: [0, 1, 0], lifetime: [0.12, 0.26],
            velocity: { dir: [0, 0, -1], spread: 6, speed: [6, 14] }, drag: 10, size: [0.025, 0.05], size_curve: [[0, 1], [1, 0]],
            stretch: 9, kind: "spark", facing: "velocity", blend: "add", intensity: 6,
            color: [[0, "#ffffff", 1], [0.3, "#7fe8ff", 1], [1, "#1f5bff", 0]] } },
        afterimages: { about: "afterimages: glowing copies of the character's pose left along a dash", emitter: {
            name: "Afterimages", attach: "actor", start: 0, spawn: { rate: 45, duration: 0.3 }, lifetime: [0.32, 0.32],
            velocity: { speed: [0, 0] }, size: [1, 1], size_curve: [[0, 1], [1, 1]], kind: "ghost", blend: "add", intensity: 2.5,
            color: [[0, "#bff6ff", 0.9], [0.35, "#3fb4ff", 0.55], [1, "#1338ff", 0]] } },
        dash_wind: { about: "soft energy mist trailing a dash", emitter: {
            name: "Dash wind", attach: "actor", start: 0, spawn: { rate: 70, duration: 0.3 }, shape: { type: "sphere", radius: 0.45 }, offset: [0, 1, 0],
            lifetime: [0.25, 0.45], velocity: { dir: [0, 0.2, -1], spread: 25, speed: [0.5, 2] }, drag: 2, size: [0.5, 0.9],
            size_curve: [[0, 0.4], [1, 1.2]], kind: "soft", blend: "add", intensity: 1.2, color: [[0, "#57c8ff", 0.45], [1, "#1438ff", 0]] } },
        impact_flash: { about: "a bright flash at the moment of impact", emitter: {
            name: "Impact flash", attach: "impact", start: 0, spawn: { burst: 1 }, offset: [0, 1, 0], lifetime: [0.11, 0.11],
            velocity: { speed: [0, 0] }, size: [2.2, 2.2], size_curve: [[0, 0.4], [0.15, 1], [1, 0.25]], rotation: [0, 360],
            kind: "flare", blend: "add", intensity: 3.5, color: [[0, "#ffffff", 1], [0.4, "#ffd0c0", 0.9], [1, "#ff2020", 0]] } },
        hit_core: { about: "a white-hot glow core at impact", emitter: {
            name: "Hit core", attach: "impact", start: 0, spawn: { burst: 1 }, offset: [0, 1, 0], lifetime: [0.2, 0.2],
            velocity: { speed: [0, 0] }, size: [0.9, 0.9], size_curve: [[0, 1], [1, 0.3]], kind: "glow", blend: "add", intensity: 2.5,
            color: [[0, "#ffffff", 1], [0.5, "#ff6040", 0.6], [1, "#ff1010", 0]] } },
        spark_burst: { about: "hot sparks spraying out of an impact", emitter: {
            name: "Spark burst", attach: "impact", start: 0, spawn: { burst: 140 }, shape: { type: "sphere", radius: 0.15 }, offset: [0, 1, 0],
            lifetime: [0.3, 0.75], velocity: { dir: [0, 0.3, 1], spread: 80, speed: [8, 24] }, gravity: [0, -14, 0], drag: 14,
            size: [0.045, 0.09], size_curve: [[0, 1], [0.7, 0.8], [1, 0]], stretch: 7, kind: "spark", facing: "velocity", blend: "add", intensity: 7,
            color: [[0, "#ffffff", 1], [0.15, "#ffe08a", 1], [0.45, "#ff3a1a", 1], [1, "#8a0000", 0]] } },
        shockwave: { about: "a ring blasting outward along the ground", emitter: {
            name: "Shockwave", attach: "impact", start: 0, spawn: { burst: 1 }, offset: [0, 0.06, 0], lifetime: [0.4, 0.4],
            velocity: { speed: [0, 0] }, size: [7, 7], size_curve: [[0, 0.08], [0.35, 0.75], [1, 1]], kind: "ring", facing: "flat", blend: "add", intensity: 5,
            color: [[0, "#ffffff", 1], [0.3, "#ff4a2a", 0.85], [1, "#ff0000", 0]] } },
        air_ring: { about: "a vertical ring of air bursting outward, facing the camera", emitter: {
            name: "Air ring", attach: "impact", start: 0, spawn: { burst: 1 }, offset: [0, 1, 0], lifetime: [0.25, 0.25],
            velocity: { speed: [0, 0] }, size: [3.5, 3.5], size_curve: [[0, 0.2], [1, 1]], kind: "ring", blend: "add", intensity: 1.6,
            color: [[0, "#ffffff", 0.9], [1, "#ff5a3a", 0]] } },
        slash_arc: { about: "a crescent slash trail at the strike", emitter: {
            name: "Slash arc", attach: "impact", start: -0.03, spawn: { burst: 1 }, offset: [0, 1.1, -0.2], lifetime: [0.2, 0.2],
            velocity: { speed: [0, 0] }, size: [3, 3], size_curve: [[0, 0.7], [0.3, 1], [1, 1.1]], rotation: [-35, -35], kind: "arc", blend: "add", intensity: 7,
            color: [[0, "#ffffff", 1], [0.4, "#ff5050", 0.9], [1, "#ff0000", 0]] } },
        embers: { about: "glowing embers drifting up after a hit", emitter: {
            name: "Embers", attach: "impact", start: 0.02, spawn: { burst: 40 }, shape: { type: "sphere", radius: 0.5 }, offset: [0, 1, 0],
            lifetime: [0.7, 1.4], velocity: { dir: [0, 1, 0], spread: 70, speed: [1, 4] }, gravity: [0, 1.2, 0], drag: 2.5, turbulence: { strength: 2.5, scale: 1.2 },
            size: [0.03, 0.07], size_curve: [[0, 1], [1, 0]], kind: "soft", blend: "add", intensity: 5,
            color: [[0, "#fff0c0", 1], [0.3, "#ff6a20", 1], [1, "#a00000", 0]] } },
        smoke_puff: { about: "a dark smoke puff left by an impact", emitter: {
            name: "Smoke", attach: "impact", start: 0.03, spawn: { burst: 10 }, shape: { type: "sphere", radius: 0.35 }, offset: [0, 0.9, 0],
            lifetime: [0.9, 1.5], velocity: { dir: [0, 1, 0], spread: 80, speed: [0.6, 2] }, drag: 1.6, gravity: [0, 0.4, 0],
            size: [1, 1.6], size_curve: [[0, 0.5], [1, 1.6]], rotation: [0, 360], spin: [-40, 40], kind: "smoke", blend: "alpha", intensity: 1,
            color: [[0, "#4a3a38", 0.0], [0.12, "#3a2e2c", 0.5], [1, "#1a1616", 0]] } },
        debris: { about: "chunks kicked off the ground", emitter: {
            name: "Debris", attach: "impact", start: 0, spawn: { burst: 24 }, shape: { type: "disc", radius: 0.6 }, offset: [0, 0.1, 0],
            lifetime: [0.6, 1], velocity: { dir: [0, 1, 0.3], spread: 40, speed: [4, 9] }, gravity: [0, -18, 0], size: [0.05, 0.12], rotation: [0, 360], spin: [-400, 400],
            kind: "shard", blend: "alpha", intensity: 1, color: [[0, "#5a4a42", 1], [1, "#2a2220", 1]] } },
        charge_up: { about: "energy gathering inward before a release", emitter: {
            name: "Charge", attach: "actor", start: 0, spawn: { rate: 120, duration: 0.6 }, shape: { type: "sphere_surface", radius: 1.6 }, offset: [0, 1, 0],
            lifetime: [0.35, 0.5], velocity: { radial: -4, speed: [0, 0] }, size: [0.04, 0.08], stretch: 5, kind: "spark", facing: "velocity", blend: "add", intensity: 6,
            color: [[0, "#2a6bff", 0], [0.3, "#7fe8ff", 1], [1, "#ffffff", 1]] } },
        aura: { about: "a steady glowing aura around a character", emitter: {
            name: "Aura", attach: "actor", start: 0, spawn: { rate: 40, duration: 99 }, shape: { type: "box", size: [0.8, 1.8, 0.5] }, offset: [0, 1, 0],
            lifetime: [0.5, 0.9], velocity: { dir: [0, 1, 0], spread: 15, speed: [0.5, 1.5] }, turbulence: { strength: 1, scale: 2 },
            size: [0.3, 0.6], size_curve: [[0, 0.3], [0.5, 1], [1, 0]], kind: "soft", blend: "add", intensity: 1.6,
            color: [[0, "#57c8ff", 0], [0.4, "#3a8cff", 0.6], [1, "#1438ff", 0]] } }
    };

    // Whole effects to start from (also how an agent learns what a finished one looks like).
    const PRESETS = {
        relay_ultimate: {
            name: "Relay Ultimate", duration: 1.8,
            about: "Relay dashes in leaving blue afterimages, strikes with a red spark explosion, and the enemies are knocked back.",
            actor: { show: true, from: [0, 0, -6], to: [0, 0, 1.4], start: 0.05, end: 0.33, ease: "expo_out" },
            impact: { at: [0, 0, 2.2], time: 0.33, targets: 3, spread: 1.4, knockback: 7 },
            camera: { shake: [{ at: 0.33, strength: 0.35, duration: 0.35 }], hitstop: { at: 0.33, duration: 0.07 } },
            lights: [
                { name: "Dash light", attach: "actor", offset: [0, 1, 0], at: 0.05, duration: 0.35, color: "#3a9cff", energy: 3, range: 4 },
                { name: "Hit light", attach: "impact", offset: [0, 1.2, 0], at: 0.33, duration: 0.45, color: "#ff2a1a", energy: 8, range: 7 }
            ],
            emitters: [
                { recipe: "afterimages", start: 0.05, spawn: { rate: 45, duration: 0.28 } },
                { recipe: "dash_streaks", start: 0.05, spawn: { rate: 260, duration: 0.28 } },
                { recipe: "dash_wind", start: 0.05, spawn: { rate: 70, duration: 0.28 } },
                { recipe: "slash_arc", start: 0.3 },
                { recipe: "impact_flash", start: 0.33 },
                { recipe: "hit_core", start: 0.33 },
                { recipe: "spark_burst", start: 0.33 },
                { recipe: "spark_burst", name: "Blue clash sparks", start: 0.33, spawn: { burst: 35 }, velocity: { dir: [0, 0.4, -1], spread: 60, speed: [5, 14] },
                    color: [[0, "#ffffff", 1], [0.25, "#8fe9ff", 1], [1, "#1f4bff", 0]], intensity: 7 },
                { recipe: "shockwave", start: 0.33 },
                { recipe: "air_ring", start: 0.34 },
                { recipe: "embers", start: 0.36 },
                { recipe: "smoke_puff", start: 0.36 },
                { recipe: "debris", start: 0.33 }
            ]
        },
        fire_burst: {
            name: "Fire Burst", duration: 1.6, about: "An explosion of fire with sparks, embers and smoke.",
            impact: { at: [0, 0, 0], time: 0.1, targets: 0 },
            camera: { shake: [{ at: 0.1, strength: 0.25, duration: 0.3 }] },
            lights: [{ name: "Blast light", attach: "impact", offset: [0, 1, 0], at: 0.1, duration: 0.6, color: "#ff8a2a", energy: 12, range: 9 }],
            emitters: [
                { recipe: "impact_flash", start: 0.1, color: [[0, "#ffffff", 1], [0.4, "#ffd27a", 0.9], [1, "#ff5a00", 0]] },
                { recipe: "hit_core", start: 0.1, size: [2.4, 2.4], color: [[0, "#fff4d0", 1], [0.5, "#ff8a20", 0.7], [1, "#ff2a00", 0]] },
                { recipe: "spark_burst", start: 0.1, velocity: { dir: [0, 1, 0], spread: 110, speed: [6, 18] }, color: [[0, "#ffffff", 1], [0.3, "#ffc040", 1], [1, "#ff3000", 0]] },
                { recipe: "embers", start: 0.12, spawn: { burst: 70 } },
                { recipe: "smoke_puff", start: 0.15, spawn: { burst: 16 }, size: [1.4, 2.2] },
                { recipe: "shockwave", start: 0.1, color: [[0, "#fff0c0", 1], [0.3, "#ff8a2a", 0.8], [1, "#ff3000", 0]] }
            ]
        },
        blue_aura: {
            name: "Blue Aura", duration: 3, loop: true, about: "A steady blue power aura around a standing character.",
            actor: { show: true, from: [0, 0, 0], to: [0, 0, 0], start: 0, end: 0 },
            emitters: [{ recipe: "aura" }, { recipe: "charge_up", spawn: { rate: 30, duration: 99 }, intensity: 3 }]
        }
    };

    // ---------- normalizing ----------
    function deepMerge(base, over) {
        if (!over || typeof over !== "object" || Array.isArray(over)) return over === undefined ? base : over;
        const out = base && typeof base === "object" && !Array.isArray(base) ? { ...base } : {};
        for (const [k, v] of Object.entries(over)) out[k] = v && typeof v === "object" && !Array.isArray(v) ? deepMerge(out[k], v) : v;
        return out;
    }

    function normalizeEmitter(raw, i, warnings) {
        raw = raw && typeof raw === "object" ? raw : {};
        let src = raw;
        if (raw.recipe) {
            const r = RECIPES[raw.recipe];
            if (!r) warnings.push(`Emitter ${i + 1}: there is no recipe "${raw.recipe}" (recipes: ${Object.keys(RECIPES).join(", ")}).`);
            else { const { recipe, ...over } = raw; src = deepMerge(clone(r.emitter), over); src.recipe = recipe; }
        }
        const kind = KINDS[src.kind] ? src.kind : "soft";
        if (src.kind && !KINDS[src.kind]) warnings.push(`Emitter ${i + 1}: unknown kind "${src.kind}", used "soft".`);
        const spawnIn = src.spawn && typeof src.spawn === "object" ? src.spawn : { burst: 20 };
        const spawn = spawnIn.rate !== undefined
            ? { rate: clamp(num(spawnIn.rate, 30), 0, 5000), duration: clamp(num(spawnIn.duration, 0.5), 0.01, 99) }
            : { burst: Math.round(clamp(num(spawnIn.burst, 20), 1, MAX_PER_EMITTER)) };
        const shapeIn = src.shape && typeof src.shape === "object" ? src.shape : {};
        const shape = {
            type: SHAPES.includes(shapeIn.type) ? shapeIn.type : "point",
            radius: clamp(num(shapeIn.radius, 0.3), 0, 50),
            size: vec3(shapeIn.size, [1, 1, 1]).map(v => clamp(Math.abs(v), 0, 100)),
            axis: vec3(shapeIn.axis, [0, 1, 0])
        };
        const velIn = src.velocity && typeof src.velocity === "object" ? src.velocity : {};
        const velocity = {
            dir: vec3(velIn.dir, [0, 1, 0]),
            spread: clamp(num(velIn.spread, 180), 0, 180),
            speed: range(velIn.speed, [1, 3], -200, 200),
            radial: clamp(num(velIn.radial, 0), -200, 200),
            inherit: clamp(num(velIn.inherit, 0), 0, 1)
        };
        const turbIn = src.turbulence && typeof src.turbulence === "object" ? src.turbulence : null;
        const e = {
            name: String(src.name || (src.recipe ? RECIPES[src.recipe]?.emitter.name : "") || `Emitter ${i + 1}`).slice(0, 60),
            enabled: src.enabled !== false,
            ...(src.recipe && RECIPES[src.recipe] ? { recipe: src.recipe } : {}),
            attach: ATTACH.includes(src.attach) ? src.attach : "world",
            offset: vec3(src.offset, [0, 0, 0]),
            start: clamp(num(src.start, 0), -1, MAX_DURATION),
            spawn, shape, velocity,
            lifetime: range(src.lifetime, [0.5, 1], 0.02, 20),
            gravity: vec3(src.gravity, [0, 0, 0]).map(v => clamp(v, -200, 200)),
            drag: clamp(num(src.drag, 0), 0, 500),
            turbulence: turbIn ? { strength: clamp(num(turbIn.strength, 1), 0, 50), scale: clamp(num(turbIn.scale, 1), 0.05, 20) } : null,
            size: range(src.size, [0.1, 0.2], 0.001, 100),
            size_curve: normCurve(src.size_curve, [[0, 1], [1, 1]]),
            stretch: clamp(num(src.stretch, kind === "spark" ? 6 : 1), 1, 40),
            rotation: range(src.rotation, [0, 0], -720, 720),
            spin: range(src.spin, [0, 0], -2000, 2000),
            kind,
            facing: FACING.includes(src.facing) ? src.facing : (kind === "spark" ? "velocity" : "camera"),
            blend: src.blend === "alpha" ? "alpha" : "add",
            intensity: clamp(num(src.intensity, 1), 0, 50),
            color: normGradient(src.color, [[0, "#ffffff", 1], [1, "#ffffff", 0]])
        };
        if (kind === "ghost") { e.attach = "actor"; e.facing = "camera"; }
        if (e.kind === "spark" && e.facing === "camera") e.stretch = 1;
        return e;
    }

    function peakCount(e) {
        if (e.spawn.burst) return e.spawn.burst;
        return Math.ceil(e.spawn.rate * Math.min(e.lifetime[1], e.spawn.duration)) + 1;
    }

    function normalizeEffect(spec) {
        const warnings = [];
        if (typeof spec === "string") { try { spec = JSON.parse(spec); } catch (err) { throw new Error(`The effect isn't valid JSON: ${err.message}`); } }
        if (!spec || typeof spec !== "object") throw new Error("The effect must be a JSON object with name and emitters.");
        if (spec.preset && PRESETS[spec.preset]) spec = deepMerge(clone(PRESETS[spec.preset]), (({ preset, ...rest }) => rest)(spec));
        const name = String(spec.name || "Untitled effect").slice(0, 60);
        let emitters = Array.isArray(spec.emitters) ? spec.emitters.slice(0, MAX_EMITTERS) : [];
        if (Array.isArray(spec.emitters) && spec.emitters.length > MAX_EMITTERS) warnings.push(`Only the first ${MAX_EMITTERS} emitters are kept.`);
        emitters = emitters.map((e, i) => normalizeEmitter(e, i, warnings));
        // Unique names, so edits by name and the Godot node names work.
        const seen = new Map();
        for (const e of emitters) { const n = seen.get(e.name) || 0; seen.set(e.name, n + 1); if (n) e.name = `${e.name} ${n + 1}`; }
        const a = spec.actor && typeof spec.actor === "object" ? spec.actor : null;
        const actor = a ? {
            show: a.show !== false,
            from: vec3(a.from, [0, 0, 0]), to: vec3(a.to ?? a.from, vec3(a.from, [0, 0, 0])),
            start: clamp(num(a.start, 0), 0, MAX_DURATION), end: clamp(num(a.end, num(a.start, 0)), 0, MAX_DURATION),
            ease: EASES.includes(a.ease) ? a.ease : "expo_out"
        } : null;
        if (actor && actor.end < actor.start) actor.end = actor.start;
        const im = spec.impact && typeof spec.impact === "object" ? spec.impact : null;
        const impact = {
            at: vec3(im?.at, actor ? [actor.to[0], 0, actor.to[2] + 0.8] : [0, 0, 0]),
            time: clamp(num(im?.time, actor ? actor.end : 0), 0, MAX_DURATION),
            targets: Math.round(clamp(num(im?.targets, 0), 0, 6)),
            spread: clamp(num(im?.spread, 1.4), 0, 10),
            knockback: clamp(num(im?.knockback, 6), 0, 60)
        };
        const cam = spec.camera && typeof spec.camera === "object" ? spec.camera : {};
        const camera = {
            shake: (Array.isArray(cam.shake) ? cam.shake : []).slice(0, 6).map(s => ({
                at: clamp(num(s?.at, 0), 0, MAX_DURATION), strength: clamp(num(s?.strength, 0.3), 0, 3), duration: clamp(num(s?.duration, 0.3), 0.02, 3) })),
            hitstop: cam.hitstop ? { at: clamp(num(cam.hitstop.at, impact.time), 0, MAX_DURATION), duration: clamp(num(cam.hitstop.duration, 0.06), 0, 0.5) } : null
        };
        const lights = (Array.isArray(spec.lights) ? spec.lights : []).slice(0, 6).map((l, i) => ({
            name: String(l?.name || `Light ${i + 1}`).slice(0, 40),
            attach: ATTACH.includes(l?.attach) ? l.attach : "impact",
            offset: vec3(l?.offset, [0, 1, 0]),
            at: clamp(num(l?.at, impact.time), 0, MAX_DURATION),
            duration: clamp(num(l?.duration, 0.4), 0.02, MAX_DURATION),
            color: toHex(hexToRgb(l?.color || "#ffffff")),
            energy: clamp(num(l?.energy, 6), 0, 64),
            range: clamp(num(l?.range, 6), 0.5, 60)
        }));
        const seenLights = new Set();
        for (const l of lights) { let n = l.name, k = 2; while (seenLights.has(n)) n = `${l.name} ${k++}`; l.name = n; seenLights.add(n); }
        // Budget: scale every emitter down together when the whole effect is too heavy.
        let total = emitters.filter(e => e.enabled && e.kind !== "ghost").reduce((s, e) => s + Math.min(MAX_PER_EMITTER, peakCount(e)), 0);
        if (total > MAX_TOTAL) {
            const f = MAX_TOTAL / total;
            for (const e of emitters) {
                if (e.kind === "ghost") continue;
                if (e.spawn.burst) e.spawn.burst = Math.max(1, Math.floor(e.spawn.burst * f));
                else e.spawn.rate = Math.max(1, e.spawn.rate * f);
            }
            warnings.push(`The effect had about ${total} particles alive at once, over the ${MAX_TOTAL} budget for low-end devices, so every emitter was scaled down.`);
        }
        const lastEvent = Math.max(0.2, ...emitters.map(e => e.start + (e.spawn.burst ? 0 : Math.min(e.spawn.duration, 3)) + e.lifetime[1]),
            ...lights.map(l => l.at + l.duration), actor ? actor.end : 0);
        const duration = clamp(num(spec.duration, lastEvent), 0.2, MAX_DURATION);
        return {
            effect: {
                version: 1, name, about: String(spec.about || "").slice(0, 600), duration, loop: !!spec.loop,
                actor, impact, camera, lights, emitters
            },
            warnings
        };
    }

    // ---------- positions over time ----------
    function actorPos(effect, t, out) {
        out = out || [0, 0, 0];
        const a = effect.actor;
        if (!a) { out[0] = out[1] = out[2] = 0; return out; }
        const span = a.end - a.start;
        const f = span <= 0 ? (t >= a.start ? 1 : 0) : ease(a.ease, (t - a.start) / span);
        for (let k = 0; k < 3; k++) out[k] = a.from[k] + (a.to[k] - a.from[k]) * f;
        return out;
    }
    function anchorPos(effect, attach, t, out) {
        if (attach === "actor") return actorPos(effect, t, out);
        out = out || [0, 0, 0];
        if (attach === "impact") { out[0] = effect.impact.at[0]; out[1] = effect.impact.at[1]; out[2] = effect.impact.at[2]; }
        else out[0] = out[1] = out[2] = 0;
        return out;
    }
    // Where each dummy target stands and how far it has been knocked back at time t.
    function targetStates(effect, t) {
        const im = effect.impact, n = im.targets, out = [];
        const origin = effect.actor ? effect.actor.to : [im.at[0], 0, im.at[2] - 2];
        for (let i = 0; i < n; i++) {
            const side = n === 1 ? 0 : (i / (n - 1) - 0.5) * 2;
            const base = [im.at[0] + side * im.spread, 0, im.at[2] + 0.4 + Math.abs(side) * -0.3];
            let dir = [base[0] - origin[0], 0, base[2] - origin[2]];
            const len = Math.hypot(dir[0], dir[2]) || 1; dir = [dir[0] / len, 0, dir[2] / len];
            const k = t - im.time;
            let push = 0, lift = 0, tilt = 0;
            if (k > 0 && im.knockback > 0) {
                const T = 0.55;
                const f = ease("expo_out", k / T);
                push = f * im.knockback * 0.45;
                lift = Math.sin(clamp(k / T, 0, 1) * Math.PI) * 0.35 * Math.min(1, im.knockback / 6);
                tilt = Math.sin(clamp(k / (T * 1.4), 0, 1) * Math.PI) * 0.6;
            }
            out.push({ pos: [base[0] + dir[0] * push, base[1] + lift, base[2] + dir[2] * push], dir, tilt, hit: k > 0 });
        }
        return out;
    }

    // ---------- simulation ----------
    function mulberry32(a) {
        return function () {
            a |= 0; a = (a + 0x6D2B79F5) | 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }
    function randomDir(rand, dir, spreadDeg, out) {
        let [x, y, z] = dir; const l = Math.hypot(x, y, z) || 1; x /= l; y /= l; z /= l;
        const cosMax = Math.cos(spreadDeg * Math.PI / 180);
        const cz = 1 - rand() * (1 - cosMax), sz = Math.sqrt(Math.max(0, 1 - cz * cz)), phi = rand() * Math.PI * 2;
        // basis around (x, y, z)
        let ax = Math.abs(x) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        let ux = y * ax[2] - z * ax[1], uy = z * ax[0] - x * ax[2], uz = x * ax[1] - y * ax[0];
        const ul = Math.hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul;
        const vx = y * uz - z * uy, vy = z * ux - x * uz, vz = x * uy - y * ux;
        const c = Math.cos(phi) * sz, s = Math.sin(phi) * sz;
        out[0] = x * cz + ux * c + vx * s; out[1] = y * cz + uy * c + vy * s; out[2] = z * cz + uz * c + vz * s;
        return out;
    }
    function shapePoint(rand, shape, out) {
        const r = shape.radius;
        switch (shape.type) {
            case "sphere": case "sphere_surface": {
                const u = rand() * 2 - 1, phi = rand() * Math.PI * 2, s = Math.sqrt(1 - u * u);
                const rr = shape.type === "sphere" ? r * Math.cbrt(rand()) : r;
                out[0] = s * Math.cos(phi) * rr; out[1] = u * rr; out[2] = s * Math.sin(phi) * rr; break;
            }
            case "box": out[0] = (rand() - 0.5) * shape.size[0]; out[1] = (rand() - 0.5) * shape.size[1]; out[2] = (rand() - 0.5) * shape.size[2]; break;
            case "ring": case "disc": {
                const phi = rand() * Math.PI * 2, rr = shape.type === "disc" ? r * Math.sqrt(rand()) : r;
                out[0] = Math.cos(phi) * rr; out[1] = 0; out[2] = Math.sin(phi) * rr; break;
            }
            case "line": out[0] = 0; out[1] = 0; out[2] = (rand() - 0.5) * shape.size[2]; break;
            default: out[0] = out[1] = out[2] = 0;
        }
        return out;
    }
    // Cheap smooth flow field, the same in the preview and close to Godot's turbulence.
    function flow(x, y, z, t, scale, out) {
        const s = 1 / Math.max(0.05, scale);
        out[0] = Math.sin(y * s * 1.7 + t * 1.3) + Math.cos(z * s * 1.1 - t * 0.7);
        out[1] = Math.sin(z * s * 1.3 + t * 0.9) + Math.cos(x * s * 1.9 + t * 1.1);
        out[2] = Math.sin(x * s * 1.5 - t * 1.2) + Math.cos(y * s * 1.2 + t * 0.6);
        return out;
    }

    function createEmitterState(e) {
        const cap = Math.min(MAX_PER_EMITTER, peakCount(e) + 4);
        return {
            e, cap, count: 0, carry: 0, fired: false,
            pos: new Float32Array(cap * 3), vel: new Float32Array(cap * 3),
            age: new Float32Array(cap), life: new Float32Array(cap), size: new Float32Array(cap),
            rot: new Float32Array(cap), spin: new Float32Array(cap)
        };
    }

    function createSim(effect, seed = 1) {
        let rand, time, states;
        const tmp = [0, 0, 0], tmp2 = [0, 0, 0], tmp3 = [0, 0, 0];
        function reset() {
            rand = mulberry32(seed >>> 0 || 1); time = 0;
            states = effect.emitters.filter(e => e.enabled).map(createEmitterState);
        }
        function spawnOne(st, t, frac) {
            const e = st.e;
            if (st.count >= st.cap) return;
            const i = st.count++;
            const anchor = anchorPos(effect, e.attach, t - frac, tmp);
            const p = shapePoint(rand, e.shape, tmp2);
            const px = anchor[0] + e.offset[0] + p[0], py = anchor[1] + e.offset[1] + p[1], pz = anchor[2] + e.offset[2] + p[2];
            const d = randomDir(rand, e.velocity.dir, e.velocity.spread, tmp3);
            const sp = e.velocity.speed[0] + (e.velocity.speed[1] - e.velocity.speed[0]) * rand();
            let vx = d[0] * sp, vy = d[1] * sp, vz = d[2] * sp;
            if (e.velocity.radial) {
                const l = Math.hypot(p[0], p[1], p[2]) || 1;
                vx += p[0] / l * e.velocity.radial; vy += p[1] / l * e.velocity.radial; vz += p[2] / l * e.velocity.radial;
            }
            if (e.velocity.inherit && e.attach === "actor") {
                const a0 = actorPos(effect, t - 0.01, [0, 0, 0]), a1 = actorPos(effect, t, [0, 0, 0]);
                vx += (a1[0] - a0[0]) * 100 * e.velocity.inherit; vy += (a1[1] - a0[1]) * 100 * e.velocity.inherit; vz += (a1[2] - a0[2]) * 100 * e.velocity.inherit;
            }
            st.pos[i * 3] = px; st.pos[i * 3 + 1] = py; st.pos[i * 3 + 2] = pz;
            st.vel[i * 3] = vx; st.vel[i * 3 + 1] = vy; st.vel[i * 3 + 2] = vz;
            st.life[i] = e.lifetime[0] + (e.lifetime[1] - e.lifetime[0]) * rand();
            st.age[i] = frac;
            st.size[i] = e.size[0] + (e.size[1] - e.size[0]) * rand();
            st.rot[i] = (e.rotation[0] + (e.rotation[1] - e.rotation[0]) * rand()) * Math.PI / 180;
            st.spin[i] = (e.spin[0] + (e.spin[1] - e.spin[0]) * rand()) * Math.PI / 180;
        }
        function step(dt) {
            const t0 = time, t1 = time + dt;
            for (const st of states) {
                const e = st.e;
                // age and move
                for (let i = 0; i < st.count; i++) {
                    st.age[i] += dt;
                    if (st.age[i] >= st.life[i]) {
                        const j = --st.count;   // swap-remove
                        if (i !== j) {
                            for (let k = 0; k < 3; k++) { st.pos[i * 3 + k] = st.pos[j * 3 + k]; st.vel[i * 3 + k] = st.vel[j * 3 + k]; }
                            st.age[i] = st.age[j]; st.life[i] = st.life[j]; st.size[i] = st.size[j]; st.rot[i] = st.rot[j]; st.spin[i] = st.spin[j];
                        }
                        i--; continue;
                    }
                    if (e.kind === "ghost") continue;
                    let vx = st.vel[i * 3] + e.gravity[0] * dt, vy = st.vel[i * 3 + 1] + e.gravity[1] * dt, vz = st.vel[i * 3 + 2] + e.gravity[2] * dt;
                    if (e.turbulence) {
                        const f = flow(st.pos[i * 3], st.pos[i * 3 + 1], st.pos[i * 3 + 2], t1, e.turbulence.scale, tmp);
                        vx += f[0] * e.turbulence.strength * dt; vy += f[1] * e.turbulence.strength * dt; vz += f[2] * e.turbulence.strength * dt;
                    }
                    if (e.drag) {   // Godot's damping: speed drops by drag units per second
                        const sp = Math.hypot(vx, vy, vz);
                        if (sp > 0) { const ns = Math.max(0, sp - e.drag * dt) / sp; vx *= ns; vy *= ns; vz *= ns; }
                    }
                    st.vel[i * 3] = vx; st.vel[i * 3 + 1] = vy; st.vel[i * 3 + 2] = vz;
                    st.pos[i * 3] += vx * dt; st.pos[i * 3 + 1] += vy * dt; st.pos[i * 3 + 2] += vz * dt;
                    st.rot[i] += st.spin[i] * dt;
                }
                // spawn
                if (e.spawn.burst) {
                    if (!st.fired && t1 >= e.start && t0 <= e.start + 1e-6 + dt) {
                        st.fired = true;
                        for (let n = 0; n < e.spawn.burst; n++) spawnOne(st, t1, Math.max(0, t1 - Math.max(e.start, t0)));
                    }
                } else {
                    const a = Math.max(t0, e.start), b = Math.min(t1, e.start + e.spawn.duration);
                    if (b > a) {
                        st.carry += (b - a) * e.spawn.rate;
                        while (st.carry >= 1) { st.carry -= 1; spawnOne(st, t1, rand() * (b - a)); }
                    }
                }
            }
            time = t1;
        }
        function seek(t) {
            t = clamp(t, 0, effect.duration + 2);
            if (t < time - 1e-6) reset();
            while (time + STEP <= t + 1e-6) step(STEP);
            if (t - time > 1e-6) step(t - time);
            return api;
        }
        // Everything the renderer needs, per emitter: positions, velocities, size, color, rotation.
        function frame() {
            const col = [0, 0, 0, 0];
            return states.map(st => {
                const e = st.e, n = st.count;
                const pos = st.pos.subarray(0, n * 3), vel = st.vel.subarray(0, n * 3);
                const size = new Float32Array(n), color = new Float32Array(n * 4), rot = st.rot.slice(0, n), age = new Float32Array(n);
                for (let i = 0; i < n; i++) {
                    const u = clamp(st.age[i] / st.life[i], 0, 1);
                    age[i] = u;
                    size[i] = st.size[i] * sampleCurve(e.size_curve, u);
                    sampleGradient(e.color, u, col);
                    color[i * 4] = col[0]; color[i * 4 + 1] = col[1]; color[i * 4 + 2] = col[2]; color[i * 4 + 3] = col[3];
                }
                return { emitter: e, count: n, pos, vel, size, color, rot, age };
            });
        }
        function alive() { return states.reduce((s, st) => s + st.count, 0); }
        reset();
        const api = { reset, step, seek, frame, alive, get time() { return time; } };
        return api;
    }

    // Light energy at time t (quick rise, smooth fall), shake offset, hit-stop: for the preview.
    function lightEnergy(l, t) {
        const k = t - l.at;
        if (k < 0 || k > l.duration) return 0;
        const u = k / l.duration;
        return l.energy * (u < 0.08 ? u / 0.08 : Math.pow(1 - (u - 0.08) / 0.92, 2));
    }
    function shakeAt(effect, t) {
        let amp = 0;
        for (const s of effect.camera.shake) {
            const k = t - s.at;
            if (k >= 0 && k <= s.duration) amp = Math.max(amp, s.strength * Math.pow(1 - k / s.duration, 2));
        }
        if (!amp) return [0, 0];
        return [Math.sin(t * 91.7) * amp * 0.6 + Math.sin(t * 57.3) * amp * 0.4, Math.cos(t * 83.1) * amp * 0.6 + Math.sin(t * 41.9) * amp * 0.4];
    }

    // ---------- summaries ----------
    function describeEffect(effect) {
        const lines = [`${effect.name}: ${effect.duration.toFixed(2)} s${effect.loop ? ", loops" : ""}, ${effect.emitters.length} emitter(s), ${effect.lights.length} light(s).`];
        if (effect.actor) lines.push(`Dash: from ${effect.actor.from.join(", ")} to ${effect.actor.to.join(", ")}, ${effect.actor.start}-${effect.actor.end} s.`);
        if (effect.impact.targets || effect.impact.time) lines.push(`Impact at ${effect.impact.time} s, ${effect.impact.targets} target(s), knockback ${effect.impact.knockback}.`);
        for (const e of effect.emitters) {
            const count = e.spawn.burst ? `burst ${e.spawn.burst}` : `${Math.round(e.spawn.rate)}/s for ${e.spawn.duration} s`;
            lines.push(`- ${e.name}${e.enabled ? "" : " (off)"}: ${e.kind}, ${count}, at ${e.start} s on ${e.attach}, life ${e.lifetime.join("-")} s, size ${e.size.join("-")}, colors ${e.color.map(c => c[1]).join(" > ")}`);
        }
        return lines.join("\n");
    }

    // ---------- Godot 4 export ----------
    const f = v => { const n = Math.round(num(v, 0) * 10000) / 10000; return Number.isInteger(n) ? `${n}.0` : String(n); };
    const v3 = a => `Vector3(${f(a[0])}, ${f(a[1])}, ${f(a[2])})`;
    const gdStr = s => JSON.stringify(String(s));
    const nodeName = s => String(s).replace(/[^A-Za-z0-9 _-]/g, "").replace(/\s+/g, "_").slice(0, 40) || "Node";

    // The same shape formulas as the preview's fragment shader (fx-studio-view.js).
    const SHAPE_GLSL = `
float fx_hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float fx_noise(vec2 p) {
	vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
	return mix(mix(fx_hash(i), fx_hash(i + vec2(1.0, 0.0)), f.x), mix(fx_hash(i + vec2(0.0, 1.0)), fx_hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fx_shape(int kind, vec2 p, float seed) {
	float r = length(p);
	if (kind == 0) { return exp(-r * r * 5.0) * 0.75 + exp(-r * r * 22.0) * 0.6; }
	if (kind == 1) { float core = exp(-p.x * p.x * 70.0); float along = clamp(1.0 - abs(p.y), 0.0, 1.0); return core * along * along * (0.6 + 0.4 * clamp(p.y + 1.0, 0.0, 1.0)); }
	if (kind == 2) { float d = (r - 0.82) / 0.07; return exp(-d * d) + exp(-r * r * 3.0) * 0.08; }
	if (kind == 3) { float rays = exp(-abs(p.x) * 38.0) * exp(-abs(p.y) * 2.6) + exp(-abs(p.y) * 38.0) * exp(-abs(p.x) * 2.6);
		vec2 q = vec2(p.x + p.y, p.x - p.y) * 0.7071; rays += 0.45 * (exp(-abs(q.x) * 40.0) * exp(-abs(q.y) * 4.5) + exp(-abs(q.y) * 40.0) * exp(-abs(q.x) * 4.5));
		return clamp(exp(-r * r * 9.0) + rays * 0.9, 0.0, 2.0); }
	if (kind == 4) { float n = fx_noise(p * 2.6 + seed * 17.0) * 0.6 + fx_noise(p * 5.3 - seed * 9.0) * 0.4; return smoothstep(1.0, 0.25, r + (n - 0.5) * 0.55) * (0.55 + 0.45 * n); }
	if (kind == 5) { float d = abs(p.x) * 2.4 + abs(p.y); return smoothstep(1.0, 0.85, d) * (0.65 + 0.35 * (1.0 - d)); }
	if (kind == 6) { vec2 c = p - vec2(0.0, -0.35); float d = length(c); float band = exp(-pow((d - 0.78) / 0.11, 2.0));
		float ang = atan(c.x, c.y); float sweep = smoothstep(1.45, 0.2, abs(ang)); float edge = exp(-pow((d - 0.86) / 0.035, 2.0)) * 0.8;
		return (band * 0.85 + edge) * sweep * smoothstep(-0.55, -0.1, p.y); }
	return exp(-r * r * 1.8);
}
`;

    function particleShader(blend) {
        return `// FX Studio particle shader (made by CoDev). Draws the particle's shape in code, so no textures are needed.
shader_type spatial;
render_mode unshaded, ${blend === "alpha" ? "blend_mix" : "blend_add"}, depth_draw_never, cull_disabled;

// 0 soft, 1 spark, 2 ring, 3 flare, 4 smoke, 5 shard, 6 arc, 7 glow
uniform int shape = 0;
uniform float intensity = 1.0;
${SHAPE_GLSL}
void fragment() {
	vec2 p = UV * 2.0 - 1.0;
	p.y = -p.y;
	float seed = fract(COLOR.r * 3.1 + COLOR.g * 7.7);
	float m = fx_shape(shape, p, seed);
	ALBEDO = COLOR.rgb * intensity;
	ALPHA = clamp(m * COLOR.a, 0.0, 1.0);
}
`;
    }

    const GHOST_SHADER = `// FX Studio afterimage shader (made by CoDev): a glowing fresnel copy of the character.
shader_type spatial;
render_mode unshaded, blend_add, depth_draw_never, cull_back;

uniform vec4 tint : source_color = vec4(0.25, 0.7, 1.0, 1.0);
uniform float intensity = 2.5;
uniform float fade = 1.0;

void fragment() {
	float fres = pow(1.0 - clamp(dot(NORMAL, VIEW), 0.0, 1.0), 2.2);
	ALBEDO = tint.rgb * intensity * (0.25 + fres * 1.6);
	ALPHA = clamp(fade * tint.a * (0.18 + fres), 0.0, 1.0);
}
`;

    const AFTERIMAGE_GD = `# FX Studio afterimages (made by CoDev).
# Leaves glowing copies of a character's current pose behind it. Skinned meshes are
# baked in their current animation pose, so the copies hold the pose they were made in.
extends Node3D

@export var interval := 0.025
@export var lifetime := 0.32
@export var tint := Color(0.25, 0.7, 1.0, 1.0)
@export var end_tint := Color(0.07, 0.2, 1.0, 0.0)
@export var intensity := 2.5
@export var max_copies := 16

const GHOST_SHADER := preload("fx_ghost.gdshader")

var _source: Node3D
var _active := false
var _clock := 0.0
var _ghosts: Array = []   # [{node, age}]

func begin(source: Node3D) -> void:
	_source = source
	_active = source != null
	_clock = interval

func end() -> void:
	_active = false

func _process(delta: float) -> void:
	if _active and is_instance_valid(_source):
		_clock += delta
		while _clock >= interval:
			_clock -= interval
			_snapshot()
	for g in _ghosts.duplicate():
		g.age += delta
		var u: float = clamp(g.age / lifetime, 0.0, 1.0)
		var c: Color = tint.lerp(end_tint, u)
		for mi in g.meshes:
			var mat: ShaderMaterial = mi.material_override
			mat.set_shader_parameter("tint", c)
			mat.set_shader_parameter("fade", 1.0 - u)
		if u >= 1.0:
			g.node.queue_free()
			_ghosts.erase(g)

func _snapshot() -> void:
	if _ghosts.size() >= max_copies:
		var old = _ghosts.pop_front()
		old.node.queue_free()
	var holder := Node3D.new()
	holder.top_level = true
	add_child(holder)
	var meshes: Array = []
	for mi in _find_meshes(_source):
		var copy := MeshInstance3D.new()
		var mesh: Mesh = mi.mesh
		if mi.skeleton != NodePath("") and mi.skin != null and mi.has_method("bake_mesh_from_current_skeleton_pose"):
			mesh = mi.bake_mesh_from_current_skeleton_pose()
		copy.mesh = mesh
		var mat := ShaderMaterial.new()
		mat.shader = GHOST_SHADER
		mat.set_shader_parameter("tint", tint)
		mat.set_shader_parameter("intensity", intensity)
		copy.material_override = mat
		copy.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		holder.add_child(copy)
		copy.global_transform = mi.global_transform
		meshes.append(copy)
	_ghosts.append({"node": holder, "age": 0.0, "meshes": meshes})

func _find_meshes(n: Node) -> Array:
	var out: Array = []
	if n is MeshInstance3D and n.visible and n.mesh != null:
		out.append(n)
	for c in n.get_children():
		if c is GPUParticles3D or c == self:
			continue
		out.append_array(_find_meshes(c))
	return out
`;

    function playerScript(effect, emitterNodes, lightNodes) {
        const a = effect.actor;
        const emitters = emitterNodes.map(x => `\t{"path": ${gdStr(x.path)}, "start": ${f(x.e.start)}, "stop": ${x.e.spawn.burst ? "-1.0" : f(x.e.start + x.e.spawn.duration)}, "ghost": ${x.e.kind === "ghost"}},`).join("\n");
        const lights = lightNodes.map(x => `\t{"path": ${gdStr(x.path)}, "at": ${f(x.l.at)}, "duration": ${f(x.l.duration)}, "energy": ${f(x.l.energy)}},`).join("\n");
        const shakes = effect.camera.shake.map(s => `\t{"at": ${f(s.at)}, "strength": ${f(s.strength)}, "duration": ${f(s.duration)}},`).join("\n");
        const hs = effect.camera.hitstop;
        return `# ${effect.name}: FX Studio player (made by CoDev).
# Put this scene where the attacker starts, with its +Z axis pointing at the enemy,
# then call play(). It runs the effect's timeline: starts each emitter on time, moves the
# dash anchor, flashes the lights, shakes the camera, does the hit-stop and knocks back
# every body in the enemy group near the impact.
#
#   var fx = preload("res://fx/${slug(effect.name)}/${slug(effect.name)}.tscn").instantiate()
#   add_child(fx)
#   fx.global_transform = player.global_transform   # +Z of the effect = the way the player faces
#   fx.source_character = fx.get_path_to(player)    # afterimages copy this character's pose
#   fx.play()
#
# Signals: cue("hit") at the impact (play your hit sound or deal damage there), finished.
extends Node3D

signal cue(name: String)
signal finished

@export var autoplay := false
@export var loop := ${effect.loop}
## The character the afterimages copy (and that move_character moves along the dash).
@export var source_character: NodePath
## Move source_character along the dash path too (off if your own movement code does the dash).
@export var move_character := false
@export var enemy_group := "enemies"
@export var knockback_force := ${f(effect.impact.knockback)}
@export var knockback_radius := ${f(Math.max(1.5, effect.impact.spread + 1.2))}
@export var camera_shake := true
@export var hit_stop := true

const DURATION := ${f(effect.duration)}
const HIT_TIME := ${f(effect.impact.time)}
const DASH := ${a ? `{"from": ${v3(a.from)}, "to": ${v3(a.to)}, "start": ${f(a.start)}, "end": ${f(a.end)}, "ease": ${gdStr(a.ease)}}` : "{}"}
const EMITTERS := [
${emitters}
]
const LIGHTS := [
${lights}
]
const SHAKES := [
${shakes}
]
const HITSTOP := ${hs ? `{"at": ${f(hs.at)}, "duration": ${f(hs.duration)}}` : "{}"}

var _t := -1.0
var _started := {}
var _hit_done := false
var _hitstop_done := false
var _cam_base := Vector2.ZERO
var _cam: Camera3D

func _ready() -> void:
	for l in LIGHTS:
		var light := get_node_or_null(l.path) as Light3D
		if light:
			light.light_energy = 0.0
	if autoplay:
		play()

func play() -> void:
	_t = 0.0
	_started.clear()
	_hit_done = false
	_hitstop_done = false
	for em in EMITTERS:
		var n := get_node_or_null(em.path)
		if n is GPUParticles3D:
			n.emitting = false
	_place_dash(0.0)

func stop() -> void:
	_t = -1.0
	for em in EMITTERS:
		var n := get_node_or_null(em.path)
		if n is GPUParticles3D:
			n.emitting = false
		elif n and n.has_method("end"):
			n.end()
	_restore_camera()

func is_playing() -> bool:
	return _t >= 0.0

func _process(delta: float) -> void:
	if _t < 0.0:
		return
	var t0 := _t
	_t += delta
	_place_dash(_t)
	for i in EMITTERS.size():
		var em: Dictionary = EMITTERS[i]
		var n := get_node_or_null(em.path)
		if n == null:
			continue
		if not _started.has(i) and _t >= em.start:
			_started[i] = true
			if em.ghost:
				n.begin(_source())
			else:
				n.restart()
				n.emitting = true
		if _started.has(i) and em.stop >= 0.0 and t0 < em.stop and _t >= em.stop:
			if em.ghost:
				n.end()
			else:
				n.emitting = false
	for l in LIGHTS:
		var light := get_node_or_null(l.path) as Light3D
		if light:
			var k: float = (_t - l.at) / l.duration
			light.light_energy = 0.0 if k < 0.0 or k > 1.0 else l.energy * (k / 0.08 if k < 0.08 else pow(1.0 - (k - 0.08) / 0.92, 2.0))
	if not _hit_done and _t >= HIT_TIME and HIT_TIME > 0.0:
		_hit_done = true
		cue.emit("hit")
		_knockback()
	if hit_stop and not _hitstop_done and HITSTOP.has("at") and _t >= HITSTOP.at:
		_hitstop_done = true
		_do_hitstop(HITSTOP.duration)
	if camera_shake:
		_shake()
	if _t >= DURATION:
		_restore_camera()
		if loop:
			play()
		else:
			_t = -1.0
			finished.emit()

func _source() -> Node3D:
	if source_character != NodePath(""):
		var n := get_node_or_null(source_character) as Node3D
		if n:
			return n
	return get_node_or_null("Actor/Stand-in") as Node3D

func _ease(name: String, x: float) -> float:
	x = clamp(x, 0.0, 1.0)
	match name:
		"quad_out": return 1.0 - (1.0 - x) * (1.0 - x)
		"expo_out": return 1.0 if x >= 1.0 else 1.0 - pow(2.0, -10.0 * x)
		"expo_in": return 0.0 if x <= 0.0 else pow(2.0, 10.0 * x - 10.0)
		"quad_in_out": return 2.0 * x * x if x < 0.5 else 1.0 - pow(-2.0 * x + 2.0, 2.0) / 2.0
	return x

func _place_dash(t: float) -> void:
	if not DASH.has("from"):
		return
	var span: float = DASH.end - DASH.start
	var k: float = (1.0 if t >= DASH.start else 0.0) if span <= 0.0 else _ease(DASH.ease, (t - DASH.start) / span)
	var p: Vector3 = DASH.from.lerp(DASH.to, k)
	var actor := get_node_or_null("Actor") as Node3D
	if actor:
		actor.position = p
	if move_character and source_character != NodePath(""):
		var ch := get_node_or_null(source_character) as Node3D
		if ch:
			ch.global_position = global_transform * p

func _knockback() -> void:
	var impact := get_node_or_null("Impact") as Node3D
	if impact == null or knockback_force <= 0.0:
		return
	var center := impact.global_position
	for body in get_tree().get_nodes_in_group(enemy_group):
		if not (body is Node3D):
			continue
		var d: Vector3 = body.global_position - center
		if d.length() > knockback_radius:
			continue
		var dir := Vector3(d.x, 0.0, d.z)
		if dir.length() < 0.01:
			dir = global_transform.basis.z
		dir = (dir.normalized() + Vector3.UP * 0.35).normalized()
		var impulse := dir * knockback_force
		if body.has_method("apply_knockback"):
			body.apply_knockback(impulse)
		elif body is RigidBody3D:
			body.apply_central_impulse(impulse * body.mass)
		elif body is CharacterBody3D:
			body.velocity += impulse

func _do_hitstop(duration: float) -> void:
	Engine.time_scale = 0.05
	await get_tree().create_timer(duration, true, false, true).timeout
	Engine.time_scale = 1.0

func _shake() -> void:
	var amp := 0.0
	for s in SHAKES:
		var k: float = _t - s.at
		if k >= 0.0 and k <= s.duration:
			amp = max(amp, s.strength * pow(1.0 - k / s.duration, 2.0))
	var cam := get_viewport().get_camera_3d()
	if cam == null:
		return
	if cam != _cam:
		_cam = cam
		_cam_base = Vector2(cam.h_offset, cam.v_offset)
	cam.h_offset = _cam_base.x + (sin(_t * 91.7) * 0.6 + sin(_t * 57.3) * 0.4) * amp * 0.25
	cam.v_offset = _cam_base.y + (cos(_t * 83.1) * 0.6 + sin(_t * 41.9) * 0.4) * amp * 0.25

func _restore_camera() -> void:
	if _cam and is_instance_valid(_cam):
		_cam.h_offset = _cam_base.x
		_cam.v_offset = _cam_base.y
`;
    }

    const DUMMY_GD = `# FX Studio demo target (made by CoDev): gets knocked back and gets up again.
extends Node3D

var _vel := Vector3.ZERO
var _home := Vector3.ZERO
var _spin := 0.0
var _t := 0.0

func _ready() -> void:
	_home = position
	add_to_group("enemies")

func apply_knockback(impulse: Vector3) -> void:
	_vel = impulse
	_spin = 1.0
	_t = 0.0

func _process(delta: float) -> void:
	_t += delta
	if _vel.length() > 0.01 or position.distance_to(_home) > 0.01:
		_vel.y -= 18.0 * delta
		position += _vel * delta
		if position.y < 0.0:
			position.y = 0.0
			_vel = _vel * Vector3(0.55, 0.0, 0.55)
		_vel.x = move_toward(_vel.x, 0.0, 10.0 * delta)
		_vel.z = move_toward(_vel.z, 0.0, 10.0 * delta)
		rotation.x = lerp(rotation.x, -0.6 * _spin, 12.0 * delta)
		_spin = move_toward(_spin, 0.0, delta * 1.5)
		if _t > 1.6:
			position = position.lerp(_home, 3.0 * delta)
`;

    // Builds the .tscn text. Sub-resources first, then nodes.
    function exportGodot(effect, options = {}) {
        const s = slug(effect.name);
        const dir = String(options.folder || `fx/${s}`).replace(/\\/g, "/").replace(/^res:\/\//, "").replace(/^\/+|\/+$/g, "");
        const res = `res://${dir}`;
        const subs = [];
        let subId = 0;
        const sub = (type, body) => { const id = `${type}_${++subId}`; subs.push(`[sub_resource type="${type}" id="${id}"]\n${body}\n`); return id; };
        const ext = [
            { id: "1_player", type: "Script", path: `${res}/fx_player.gd` },
            { id: "2_add", type: "Shader", path: `${res}/fx_particle_add.gdshader` },
            { id: "3_mix", type: "Shader", path: `${res}/fx_particle_mix.gdshader` },
            { id: "4_after", type: "Script", path: `${res}/fx_afterimage.gd` }
        ];
        const nodes = [];
        const emitterNodes = [], lightNodes = [];
        const parentOf = attach => (attach === "actor" ? "Actor" : attach === "impact" ? "Impact" : ".");
        const usedNames = new Set(["Actor", "Impact", "Stand-in"]);
        const uniq = n => { let x = n, k = 2; while (usedNames.has(x)) x = `${n}_${k++}`; usedNames.add(x); return x; };
        const imp = effect.impact.at;
        nodes.push(`[node name="${nodeName(effect.name)}" type="Node3D"]\nscript = ExtResource("1_player")\n`);
        nodes.push(`[node name="Actor" type="Node3D" parent="."]\n${effect.actor ? `transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, ${f(effect.actor.from[0])}, ${f(effect.actor.from[1])}, ${f(effect.actor.from[2])})\n` : ""}`);
        if (effect.actor) {
            // A stand-in body for the afterimages when the game doesn't pass its own character.
            const cap = sub("CapsuleMesh", "radius = 0.3\nheight = 1.75");
            nodes.push(`[node name="Stand-in" type="MeshInstance3D" parent="Actor"]\ntransform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0.875, 0)\nvisible = false\nmesh = SubResource("${cap}")\n`);
        }
        nodes.push(`[node name="Impact" type="Node3D" parent="."]\ntransform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, ${f(imp[0])}, ${f(imp[1])}, ${f(imp[2])})\n`);

        for (const e of effect.emitters) {
            if (!e.enabled) continue;
            const name = uniq(nodeName(e.name));
            const parent = parentOf(e.attach);
            const path = parent === "." ? name : `${parent}/${name}`;
            emitterNodes.push({ e, path });
            const off = `transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, ${f(e.offset[0])}, ${f(e.offset[1])}, ${f(e.offset[2])})\n`;
            if (e.kind === "ghost") {
                const c0 = hexToRgb(e.color[0][1]), cN = hexToRgb(e.color[e.color.length - 1][1]);
                nodes.push(`[node name="${name}" type="Node3D" parent="${parent}"]\nscript = ExtResource("4_after")\ninterval = ${f(e.spawn.rate ? 1 / e.spawn.rate : 0.03)}\nlifetime = ${f(e.lifetime[1])}\ntint = Color(${f(c0[0])}, ${f(c0[1])}, ${f(c0[2])}, ${f(e.color[0][2])})\nend_tint = Color(${f(cN[0])}, ${f(cN[1])}, ${f(cN[2])}, ${f(e.color[e.color.length - 1][2])})\nintensity = ${f(e.intensity)}\n`);
                continue;
            }
            // Color over life
            const grad = sub("Gradient", `offsets = PackedFloat32Array(${e.color.map(c => f(c[0])).join(", ")})\ncolors = PackedColorArray(${e.color.map(c => { const r = hexToRgb(c[1]); return `${f(r[0])}, ${f(r[1])}, ${f(r[2])}, ${f(c[2])}`; }).join(", ")})`);
            const gradTex = sub("GradientTexture1D", `gradient = SubResource("${grad}")`);
            // Size over life (Godot curves stay in 0..1, so the peak goes into the scale)
            const peak = Math.max(...e.size_curve.map(p => p[1]), 0.0001);
            const curve = sub("Curve", `_data = [${e.size_curve.map(p => `Vector2(${f(p[0])}, ${f(p[1] / peak)}), 0.0, 0.0, 1, 1`).join(", ")}]\npoint_count = ${e.size_curve.length}`);
            const curveTex = sub("CurveTexture", `curve = SubResource("${curve}")`);
            const lines = [];
            const sh = e.shape;
            if (sh.type === "sphere") lines.push("emission_shape = 1", `emission_sphere_radius = ${f(sh.radius)}`);
            else if (sh.type === "sphere_surface") lines.push("emission_shape = 2", `emission_sphere_radius = ${f(sh.radius)}`);
            else if (sh.type === "box") lines.push("emission_shape = 3", `emission_box_extents = ${v3(sh.size.map(x => x / 2))}`);
            else if (sh.type === "line") lines.push("emission_shape = 3", `emission_box_extents = ${v3([0, 0, sh.size[2] / 2])}`);
            else if (sh.type === "ring" || sh.type === "disc") lines.push("emission_shape = 6", "emission_ring_axis = Vector3(0, 1, 0)", "emission_ring_height = 0.0",
                `emission_ring_radius = ${f(sh.radius)}`, `emission_ring_inner_radius = ${sh.type === "ring" ? f(sh.radius) : "0.0"}`);
            const dl = Math.hypot(...e.velocity.dir) || 1;
            lines.push(`direction = ${v3(e.velocity.dir.map(x => x / dl))}`, `spread = ${f(e.velocity.spread)}`,
                `initial_velocity_min = ${f(e.velocity.speed[0])}`, `initial_velocity_max = ${f(e.velocity.speed[1])}`);
            if (e.velocity.radial) lines.push(`radial_velocity_min = ${f(e.velocity.radial)}`, `radial_velocity_max = ${f(e.velocity.radial)}`);
            if (e.velocity.inherit) lines.push(`inherit_velocity_ratio = ${f(e.velocity.inherit)}`);
            lines.push(`gravity = ${v3(e.gravity)}`);
            if (e.drag) lines.push(`damping_min = ${f(e.drag)}`, `damping_max = ${f(e.drag)}`);
            if (e.rotation[0] || e.rotation[1]) lines.push(`angle_min = ${f(e.rotation[0])}`, `angle_max = ${f(e.rotation[1])}`);
            if (e.spin[0] || e.spin[1]) lines.push(`angular_velocity_min = ${f(e.spin[0])}`, `angular_velocity_max = ${f(e.spin[1])}`);
            if (e.facing === "flat") lines.push("particle_flag_rotate_y = true");
            lines.push(`scale_min = ${f(e.size[0] * peak)}`, `scale_max = ${f(e.size[1] * peak)}`, `scale_curve = SubResource("${curveTex}")`,
                `color_ramp = SubResource("${gradTex}")`);
            if (e.lifetime[1] > 0 && e.lifetime[0] < e.lifetime[1]) lines.push(`lifetime_randomness = ${f(1 - e.lifetime[0] / e.lifetime[1])}`);
            if (e.turbulence) lines.push("turbulence_enabled = true", `turbulence_noise_strength = ${f(Math.min(20, e.turbulence.strength))}`,
                `turbulence_noise_scale = ${f(e.turbulence.scale * 4)}`, `turbulence_influence_min = 0.05`, `turbulence_influence_max = ${f(Math.min(0.5, 0.05 * e.turbulence.strength))}`);
            const ppm = sub("ParticleProcessMaterial", lines.join("\n"));
            const mat = sub("ShaderMaterial", `render_priority = 0\nshader = ExtResource("${e.blend === "alpha" ? "3_mix" : "2_add"}")\nshader_parameter/shape = ${KINDS[e.kind].id}\nshader_parameter/intensity = ${f(e.intensity)}`);
            const quad = sub("QuadMesh", `material = SubResource("${mat}")\nsize = Vector2(1, ${f(e.facing === "velocity" ? e.stretch : 1)})${e.facing === "flat" ? "\norientation = 1" : ""}`);
            const amount = Math.max(1, Math.min(MAX_PER_EMITTER, peakCount(e)));
            const align = e.facing === "velocity" ? 3 : e.facing === "flat" ? 0 : 1;
            nodes.push(`[node name="${name}" type="GPUParticles3D" parent="${parent}"]\n${off}emitting = false\namount = ${amount}\nlifetime = ${f(e.lifetime[1])}\n`
                + (e.spawn.burst ? "one_shot = true\nexplosiveness = 1.0\n" : "")
                + `local_coords = false\ntransform_align = ${align}\nvisibility_aabb = AABB(-12, -6, -12, 24, 14, 24)\nprocess_material = SubResource("${ppm}")\ndraw_pass_1 = SubResource("${quad}")\n`);
        }
        for (const l of effect.lights) {
            const name = uniq(nodeName(l.name));
            const parent = parentOf(l.attach);
            lightNodes.push({ l, path: parent === "." ? name : `${parent}/${name}` });
            const c = hexToRgb(l.color);
            nodes.push(`[node name="${name}" type="OmniLight3D" parent="${parent}"]\ntransform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, ${f(l.offset[0])}, ${f(l.offset[1])}, ${f(l.offset[2])})\nlight_color = Color(${f(c[0])}, ${f(c[1])}, ${f(c[2])}, 1)\nlight_energy = 0.0\nomni_range = ${f(l.range)}\nshadow_enabled = false\n`);
        }
        const head = `[gd_scene load_steps=${ext.length + subs.length + 1} format=3]\n\n${ext.map(x => `[ext_resource type="${x.type}" path="${x.path}" id="${x.id}"]`).join("\n")}\n\n`;
        const scene = head + subs.join("\n") + "\n" + nodes.join("\n");

        const files = {};
        files[`${dir}/${s}.tscn`] = scene;
        files[`${dir}/fx_player.gd`] = playerScript(effect, emitterNodes, lightNodes);
        files[`${dir}/fx_particle_add.gdshader`] = particleShader("add");
        files[`${dir}/fx_particle_mix.gdshader`] = particleShader("alpha");
        files[`${dir}/fx_ghost.gdshader`] = GHOST_SHADER;
        files[`${dir}/fx_afterimage.gd`] = AFTERIMAGE_GD;
        files[`${dir}/fx_demo_dummy.gd`] = DUMMY_GD;
        files[`${dir}/${s}_demo.tscn`] = demoScene(effect, s, res);
        files[`${dir}/${s}.fx.json`] = JSON.stringify(effect, null, 2);
        files[`${dir}/README.txt`] = readme(effect, s, res);
        return { folder: dir, scene: `${res}/${s}.tscn`, demo: `${res}/${s}_demo.tscn`, files };
    }

    // Transform3D for a node at pos looking at target (Godot cameras look down -Z).
    function lookAt(pos, target) {
        let z = [pos[0] - target[0], pos[1] - target[1], pos[2] - target[2]];
        const zl = Math.hypot(...z); z = z.map(c => c / zl);
        let x = [z[2], 0, -z[0]];   // up x z
        const xl = Math.hypot(...x) || 1; x = x.map(c => c / xl);
        const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
        return `transform = Transform3D(${[x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2], pos[0], pos[1], pos[2]].map(f).join(", ")})`;
    }

    // A ready-to-run demo: camera, glow, floor, a stand-in hero and targets. Press F6 on it.
    function demoScene(effect, s, res) {
        const t = effect.impact;
        const targets = targetStates({ ...effect, impact: { ...t, knockback: 0 } }, 0);
        const from = effect.actor ? effect.actor.from : [0, 0, -3];
        // Side-on view of the whole dash and the hit, like a fighting-game replay camera.
        const zMid = effect.actor ? (from[2] + t.at[2]) / 2 + 0.6 : t.at[2];
        const span = effect.actor ? Math.abs(t.at[2] - from[2]) : 4;
        const center = [t.at[0], 0.9, zMid];
        const camPos = [center[0] - (4.5 + span * 0.55), 2.4, center[2] - 1.2];
        const lines = [];
        lines.push(`[gd_scene load_steps=12 format=3]

[ext_resource type="PackedScene" path="${res}/${s}.tscn" id="1_fx"]
[ext_resource type="Script" path="${res}/fx_demo_dummy.gd" id="2_dummy"]

[sub_resource type="ProceduralSkyMaterial" id="Sky_1"]
sky_top_color = Color(0.02, 0.025, 0.05, 1)
sky_horizon_color = Color(0.06, 0.06, 0.09, 1)
ground_bottom_color = Color(0.01, 0.01, 0.015, 1)
ground_horizon_color = Color(0.06, 0.06, 0.09, 1)

[sub_resource type="Sky" id="Sky_2"]
sky_material = SubResource("Sky_1")

[sub_resource type="Environment" id="Env_1"]
background_mode = 2
sky = SubResource("Sky_2")
ambient_light_source = 3
ambient_light_color = Color(0.35, 0.38, 0.5, 1)
ambient_light_energy = 0.7
tonemap_mode = 3
glow_enabled = true
glow_intensity = 1.0
glow_strength = 1.1
glow_bloom = 0.08
glow_blend_mode = 1
glow_hdr_threshold = 0.9

[sub_resource type="StandardMaterial3D" id="Floor_mat"]
albedo_color = Color(0.07, 0.075, 0.09, 1)
roughness = 0.42
metallic = 0.0

[sub_resource type="PlaneMesh" id="Floor_mesh"]
material = SubResource("Floor_mat")
size = Vector2(240, 240)

[sub_resource type="StandardMaterial3D" id="Hero_mat"]
albedo_color = Color(0.12, 0.2, 0.35, 1)
metallic = 0.3
roughness = 0.4
emission_enabled = true
emission = Color(0.05, 0.2, 0.6, 1)
emission_energy_multiplier = 0.3

[sub_resource type="CapsuleMesh" id="Hero_mesh"]
material = SubResource("Hero_mat")
radius = 0.3
height = 1.75

[sub_resource type="StandardMaterial3D" id="Dummy_mat"]
albedo_color = Color(0.45, 0.1, 0.1, 1)
roughness = 0.6
emission_enabled = true
emission = Color(0.25, 0.03, 0.03, 1)
emission_energy_multiplier = 0.2

[sub_resource type="CapsuleMesh" id="Dummy_mesh"]
material = SubResource("Dummy_mat")
radius = 0.32
height = 1.8

[node name="Demo" type="Node3D"]

[node name="WorldEnvironment" type="WorldEnvironment" parent="."]
environment = SubResource("Env_1")

[node name="Sun" type="DirectionalLight3D" parent="."]
transform = Transform3D(0.866, -0.354, 0.354, 0, 0.707, 0.707, -0.5, -0.612, 0.612, 0, 6, 0)
rotation_degrees = Vector3(-50, -120, 0)
light_energy = 0.9
shadow_enabled = true

[node name="Floor" type="MeshInstance3D" parent="."]
mesh = SubResource("Floor_mesh")

[node name="Camera3D" type="Camera3D" parent="."]
${lookAt(camPos, center)}
fov = 50.0

[node name="Hero" type="Node3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, ${f(from[0])}, 0, ${f(from[2])})

[node name="Body" type="MeshInstance3D" parent="Hero"]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0.875, 0)
mesh = SubResource("Hero_mesh")
`);
        targets.forEach((tg, i) => lines.push(`[node name="Target${i + 1}" type="Node3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, ${f(tg.pos[0])}, 0, ${f(tg.pos[2])})
script = ExtResource("2_dummy")

[node name="Body" type="MeshInstance3D" parent="Target${i + 1}"]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0.9, 0)
mesh = SubResource("Dummy_mesh")
`));
        lines.push(`[node name="FX" parent="." instance=ExtResource("1_fx")]
autoplay = true
loop = true
source_character = NodePath("../Hero")
move_character = true
`);
        return lines.join("\n");
    }

    function readme(effect, s, res) {
        return `${effect.name} (made in CoDev FX Studio)
${effect.about ? `\n${effect.about}\n` : ""}
Files
  ${s}.tscn            the effect. Instance it, then call play().
  ${s}_demo.tscn       open it and press F6 (Run Current Scene) to watch it loop.
  fx_player.gd         runs the timeline: emitters, dash, lights, shake, hit-stop, knockback.
  fx_afterimage.gd     afterimages that copy your character's pose (skinned meshes are baked).
  fx_particle_*.gdshader, fx_ghost.gdshader   the particle and afterimage looks, no textures.
  ${s}.fx.json         the effect itself. Paste it into FX Studio to keep editing.

Use it in your game
  var fx = preload("${res}/${s}.tscn").instantiate()
  get_tree().current_scene.add_child(fx)
  fx.global_transform = player.global_transform   # the effect's +Z is the way the player faces
  fx.source_character = fx.get_path_to(player)    # afterimages copy the player's pose
  fx.move_character = true                        # or leave false and move the player yourself
  fx.cue.connect(func(n): if n == "hit": deal_damage())
  fx.play()

Enemies in the "${"enemies"}" group near the impact are knocked back: a body with an
apply_knockback(impulse: Vector3) method gets that call, a RigidBody3D gets an impulse and a
CharacterBody3D gets the push added to its velocity.

Glow: the effect is made to be seen with glow on. In your WorldEnvironment turn on Glow
(the demo uses intensity 1.0, strength 1.1, HDR threshold 0.9, blend mode Screen).
`;
    }

    // ---------- the user's effects ----------
    function createFxStore(storage) {
        const read = () => { try { const v = JSON.parse(storage?.getItem(STORE_KEY) || "null"); return v && Array.isArray(v.effects) ? v : { effects: [], current: "" }; } catch { return { effects: [], current: "" }; } };
        let data = read();
        const listeners = new Set();
        const save = () => { try { storage?.setItem(STORE_KEY, JSON.stringify(data)); } catch { /* full or blocked: kept for this session */ } listeners.forEach(fn => { try { fn(); } catch { /* a view's problem */ } }); };
        const find = name => data.effects.find(x => x.name.toLowerCase() === String(name || "").toLowerCase().trim());
        return {
            list: () => data.effects.slice(),
            get: name => find(name) || null,
            current: () => find(data.current) || data.effects[0] || null,
            setCurrent(name) { if (find(name)) { data.current = find(name).name; save(); } },
            put(effect) {
                const i = data.effects.findIndex(x => x.name.toLowerCase() === effect.name.toLowerCase());
                const rec = { ...effect, updatedAt: Date.now() };
                if (i >= 0) data.effects[i] = rec; else data.effects.unshift(rec);
                data.effects = data.effects.slice(0, MAX_EFFECTS);
                data.current = effect.name;
                save();
                return rec;
            },
            remove(name) { data.effects = data.effects.filter(x => x.name.toLowerCase() !== String(name).toLowerCase()); if (data.current === name) data.current = ""; save(); },
            onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
        };
    }

    // ---------- agent tools ----------
    const FX_TASK = /\b(vfx|fx|particles?|niagara|effects?|explosions?|sparks?|afterimages?|after-images?|shockwaves?|trails?|impacts?|auras?|magic|ultimate|ult|slash|dash|flames?|fire|smoke|lightning|beam|projectile|muzzle|hit ?spark|knock ?back)\b/i;
    function isFxTask(task) { return FX_TASK.test(String(task || "")); }

    function schemaDoc() {
        return `EFFECT JSON (all distances in meters, times in seconds, +Y up, +Z = the way the attacker faces):
{ "name", "about", "duration", "loop",
  "actor": { "from":[x,y,z], "to":[x,y,z], "start", "end", "ease":"expo_out|quad_out|linear|expo_in|quad_in_out" }   (the dashing character; leave out for a static effect)
  "impact": { "at":[x,y,z], "time", "targets":0-6, "spread", "knockback" }   (where/when the hit lands; targets = dummy enemies in the preview)
  "camera": { "shake":[{ "at", "strength":0-1, "duration" }], "hitstop":{ "at", "duration":0.03-0.1 } }
  "lights": [{ "name", "attach":"world|actor|impact", "offset", "at", "duration", "color":"#hex", "energy", "range" }]
  "emitters": [ EMITTER ] }
EMITTER (start from a recipe and override only what differs: { "recipe":"spark_burst", "start":0.33, "color":[...] }):
{ "name", "recipe", "attach":"world|actor|impact", "offset":[x,y,z], "start",
  "spawn": { "burst":N } or { "rate":per_second, "duration" },
  "shape": { "type":"point|sphere|sphere_surface|box|ring|disc|line", "radius", "size":[x,y,z] },
  "lifetime":[min,max], "velocity": { "dir":[x,y,z], "spread":0-180 degrees, "speed":[min,max], "radial", "inherit":0-1 },
  "gravity":[x,y,z], "drag" (speed lost per second), "turbulence": { "strength", "scale" },
  "size":[min,max], "size_curve":[[t,v],...], "stretch" (sparks: length/width), "rotation":[min,max], "spin":[min,max] (degrees),
  "kind":"${Object.keys(KINDS).join("|")}", "facing":"camera|velocity|flat", "blend":"add|alpha", "intensity" (HDR glow 1-12),
  "color":[[t,"#hex",alpha],...] (color over the particle's life) }
KINDS: ${Object.entries(KINDS).map(([k, v]) => `${k} = ${v.note}`).join("; ")}.
RECIPES: ${Object.entries(RECIPES).map(([k, v]) => `${k} (${v.about})`).join("; ")}.
PRESETS (whole effects; "preset":"relay_ultimate" plus overrides starts from one): ${Object.entries(PRESETS).map(([k, v]) => `${k} (${v.about})`).join(" ")}
AAA TIPS: layer 6-12 emitters: anticipation (charge/streaks) > a sharp flash (≤0.15 s) > fast sparks with drag > a ring > slower embers and smoke. Time everything to the impact. Use intensity 5-10 for hot cores so they bloom, and gradients that go white > color > dark color > alpha 0. Keep the whole effect under ${MAX_TOTAL} live particles.`;
    }

    function buildFxTools(store, deps = {}) {
        const open = name => { try { deps.open && deps.open(name); } catch { /* the view isn't there */ } };
        const result = (effect, warnings, extra = "") => `${describeEffect(effect)}${warnings.length ? `\nWarnings:\n- ${warnings.join("\n- ")}` : ""}${extra}`;
        const lookNote = deps.look ? "\nIt's playing in FX Studio now. Call fx_look to see frames of it and judge it against the user's description before you finish." : "";
        const tools = [
            {
                name: "fx_build",
                description: "Create (or replace, by name) a real-time VFX / particle effect in CoDev's FX Studio, Niagara-style, from a full effect JSON. "
                    + "Use it whenever the user describes an effect (a special attack, explosion, magic, aura, impact, trail, dash...). It plays live in the 🎆 FX Studio tab and can be exported to Godot. "
                    + "Build it from recipes and layer several emitters timed to the impact; then call fx_look to check it.\n" + schemaDoc(),
                inputSchema: { type: "object", properties: { effect: { type: "object", description: "The whole effect JSON as described." } }, required: ["effect"] },
                run: async ({ effect }) => {
                    const { effect: fx, warnings } = normalizeEffect(effect);
                    if (!fx.emitters.length) return "Error: the effect has no emitters. Add some (start from recipes).";
                    store.put(fx); open(fx.name);
                    return `Saved "${fx.name}" in FX Studio.\n${result(fx, warnings)}${lookNote}`;
                }
            },
            {
                name: "fx_edit",
                description: "Change an FX Studio effect without rewriting it: set top-level fields, change emitters by name (only the fields given), add emitters, or remove them. Use it for tweaks the user asks for (\"more sparks\", \"make it red\", \"slower\").",
                inputSchema: { type: "object", properties: {
                    name: { type: "string", description: "The effect's name (fx_get lists them)." },
                    set: { type: "object", description: "Top-level fields to replace, like {\"duration\":2, \"impact\":{...}, \"camera\":{...}, \"lights\":[...]}." },
                    emitters: { type: "array", description: "Changes by emitter name: [{\"name\":\"Spark burst\", \"spawn\":{\"burst\":150}, \"color\":[...]}]. Fields not given stay as they are.", items: { type: "object" } },
                    add: { type: "array", description: "New emitters (recipes work), added at the end.", items: { type: "object" } },
                    remove: { type: "array", description: "Names of emitters to delete.", items: { type: "string" } }
                }, required: ["name"] },
                run: async ({ name, set, emitters, add, remove }) => {
                    const cur = store.get(name);
                    if (!cur) return `Error: no effect named "${name}". Effects: ${store.list().map(e => e.name).join(", ") || "(none yet)"}.`;
                    let next = clone(cur);
                    if (set && typeof set === "object") for (const [k, v] of Object.entries(set)) if (k !== "emitters") next[k] = v && typeof v === "object" && !Array.isArray(v) && next[k] && typeof next[k] === "object" ? deepMerge(next[k], v) : v;
                    const missing = [];
                    for (const ch of Array.isArray(emitters) ? emitters : []) {
                        const i = next.emitters.findIndex(e => e.name.toLowerCase() === String(ch?.name || "").toLowerCase());
                        if (i < 0) { missing.push(ch?.name); continue; }
                        const { name: _n, rename, ...rest } = ch;
                        next.emitters[i] = deepMerge(next.emitters[i], rest);
                        if (rename) next.emitters[i].name = String(rename);
                    }
                    if (Array.isArray(remove)) next.emitters = next.emitters.filter(e => !remove.some(r => String(r).toLowerCase() === e.name.toLowerCase()));
                    if (Array.isArray(add)) next.emitters.push(...add);
                    const renamed = next.name !== cur.name;
                    const { effect: fx, warnings } = normalizeEffect(next);
                    if (renamed) store.remove(cur.name);
                    store.put(fx); open(fx.name);
                    if (missing.length) warnings.push(`No emitter named ${missing.map(m => `"${m}"`).join(", ")}; those changes were skipped.`);
                    return `Updated "${fx.name}".\n${result(fx, warnings)}${lookNote}`;
                }
            },
            {
                name: "fx_get",
                description: "List the effects in FX Studio, or get one effect's full JSON by name (to see exactly what's in it before editing).",
                inputSchema: { type: "object", properties: { name: { type: "string", description: "Leave out to list them all." } } },
                run: async ({ name } = {}) => {
                    if (!name) { const all = store.list(); return all.length ? all.map(e => `- ${e.name}: ${e.emitters.length} emitters, ${e.duration} s${e.about ? `: ${e.about}` : ""}`).join("\n") : "No effects yet. Make one with fx_build (presets: " + Object.keys(PRESETS).join(", ") + ")."; }
                    const e = store.get(name);
                    if (!e) return `Error: no effect named "${name}".`;
                    const { updatedAt, ...rest } = e;
                    return JSON.stringify(rest);
                }
            },
            {
                name: "fx_export_godot",
                description: "Export an FX Studio effect to the user's Godot 4 project: a GPUParticles3D scene with its shaders, a player script (timeline, dash, lights, camera shake, hit-stop, knockback of the \"enemies\" group), pose-copying afterimages and a demo scene to press F6 on. "
                    + "Writes into the project folder connected in CoDev (under fx/<name>/ unless folder is given), or saves a zip when no folder is connected.",
                inputSchema: { type: "object", properties: {
                    name: { type: "string", description: "The effect's name." },
                    folder: { type: "string", description: "Optional folder inside the Godot project, like \"vfx/relay\". Default fx/<effect name>." }
                }, required: ["name"] },
                run: async ({ name, folder }) => {
                    const e = store.get(name);
                    if (!e) return `Error: no effect named "${name}".`;
                    const out = exportGodot(e, { folder });
                    if (!deps.exportFiles) return `Error: exporting needs the CoDev app.`;
                    const where = await deps.exportFiles(out);
                    return `Exported "${e.name}" (${Object.keys(out.files).length} files) ${where}.\nScene: ${out.scene}\nDemo (open it and press F6): ${out.demo}\nIn code: preload("${out.scene}").instantiate(), set source_character to the player, then play().`;
                }
            }
        ];
        if (deps.look) tools.push({
            name: "fx_look",
            description: "See an FX Studio effect: renders frames of it at the given times (default: spread over its timeline, with the impact) as one picture, so you can judge it like an artist and fix what's off with fx_edit.",
            inputSchema: { type: "object", properties: {
                name: { type: "string", description: "The effect's name." },
                times: { type: "array", items: { type: "number" }, description: "Up to 6 times in seconds." }
            }, required: ["name"] },
            run: async ({ name, times }, ctx) => {
                const e = store.get(name);
                if (!e) return `Error: no effect named "${name}".`;
                let ts = Array.isArray(times) ? times.map(Number).filter(isFinite).slice(0, 6) : [];
                if (!ts.length) {
                    const hit = e.impact.time;
                    ts = hit ? [Math.max(0, hit * 0.5), hit - 0.01, hit + 0.04, hit + 0.12, hit + 0.35, Math.min(e.duration, hit + 0.8)] : [0.1, 0.25, 0.5, 0.8, 1.2, 1.6].map(x => x * e.duration / 1.6);
                }
                return deps.look(e, ts, ctx);
            }
        });
        return tools;
    }

    function fxPromptBlock(store) {
        const all = store.list();
        return `[FX Studio] CoDev has a Niagara-style effects maker. To make or change a visual effect, use fx_build / fx_edit (never describe one in words only), check it with fx_look, and export with fx_export_godot when the user wants it in Godot.${all.length ? ` Effects so far: ${all.slice(0, 12).map(e => e.name).join(", ")}.` : ""}`;
    }

    return {
        KINDS, SHAPES, RECIPES, PRESETS, MAX_TOTAL, MAX_PER_EMITTER,
        normalizeEffect, createSim, actorPos, anchorPos, targetStates, lightEnergy, shakeAt, sampleGradient, sampleCurve, hexToRgb, ease,
        describeEffect, exportGodot, createFxStore, buildFxTools, fxPromptBlock, isFxTask, schemaDoc, slug, SHAPE_GLSL
    };
});
