// FX Studio view: the 🎆 FX Studio tab. A live WebGL preview of an effect (three.js,
// HDR with a bloom pass like Unreal's, ACES tone mapping), a transport bar (play, slow
// motion, scrub with the hit marked), the emitter stack with a tweak panel for each
// emitter, a "describe it" box that hands the words to CoDev's agent, and Godot export.
//
//   CodevFxView.mount(container, store, deps) -> { refresh(), open(name), look(effect, times) }
//     deps: loadThree() -> { THREE, OrbitControls }, askAgent(text), exportFiles(out) -> "where",
//           saveZip(name, files), log(text)
//
// All simulation is CodevFx.createSim (agent-ui/fx-studio.js); this file only draws it.
// Text from the user or a model is set with textContent.
(function (root, factory) {
    if (typeof module === "object" && module.exports) module.exports = factory(require("./fx-studio.js"));
    else root.CodevFxView = factory(root.CodevFx);
})(typeof self !== "undefined" ? self : this, function (Fx) {
    "use strict";

    const el = (tag, props = {}, ...children) => {
        const node = document.createElement(tag);
        for (const [k, v] of Object.entries(props)) {
            if (k === "style" && typeof v === "object") Object.assign(node.style, v);
            else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
            else if (k === "text") node.textContent = v;
            else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? "" : v);
        }
        for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c.nodeType ? c : document.createTextNode(String(c)));
        return node;
    };

    const CSS = `
.fx-root { display: flex; flex-direction: column; gap: 10px; min-height: 100%; }
.fx-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.fx-bar h2 { margin: 0 8px 0 0; font-size: 18px; }
.fx-bar select, .fx-bar button, .fx-side button, .fx-side select, .fx-side input, .fx-side textarea, .fx-transport select, .fx-transport button {
  background: var(--bg-card); color: var(--text-main); border: 1px solid var(--border-color); border-radius: 8px; padding: 6px 10px; font: inherit; font-size: 13px; }
.fx-bar button:hover, .fx-side button:hover, .fx-transport button:hover { border-color: var(--accent); }
.fx-bar .fx-primary, .fx-side .fx-primary { background: linear-gradient(135deg, #2563eb, #7c3aed); border-color: transparent; font-weight: 600; }
.fx-main { display: flex; gap: 12px; flex: 1; min-height: 0; }
.fx-stage { flex: 1 1 62%; display: flex; flex-direction: column; min-width: 0; background: #05070c; border: 1px solid var(--border-color); border-radius: 12px; overflow: hidden; }
.fx-canvas-wrap { position: relative; flex: 1; min-height: 300px; }
.fx-canvas-wrap canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; touch-action: none; }
.fx-hud { position: absolute; left: 10px; top: 8px; font: 12px ui-monospace, monospace; color: #9fb3c8; pointer-events: none; text-shadow: 0 1px 2px #000; }
.fx-msg { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: var(--text-muted); text-align: center; padding: 20px; }
.fx-transport { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-top: 1px solid var(--border-color); background: var(--bg-panel); }
.fx-scrub { position: relative; flex: 1; height: 26px; }
.fx-scrub input { width: 100%; margin: 0; position: absolute; top: 5px; }
.fx-mark { position: absolute; top: 0; width: 2px; height: 8px; border-radius: 1px; background: #ff3b30; pointer-events: none; }
.fx-transport select { width: auto; max-width: 120px; }
.fx-transport label { white-space: nowrap; }
.fx-time { font: 12px ui-monospace, monospace; color: var(--text-muted); min-width: 92px; text-align: right; }
.fx-side > * { flex: none; }
.fx-side { flex: 1 1 38%; max-width: 440px; display: flex; flex-direction: column; gap: 10px; min-width: 0; overflow-y: auto; }
.fx-card { background: var(--bg-panel); border: 1px solid var(--border-color); border-radius: 12px; padding: 10px 12px; }
.fx-card h3 { margin: 0 0 8px; font-size: 13px; text-transform: uppercase; letter-spacing: .06em; color: var(--text-muted); }
.fx-card textarea { width: 100%; box-sizing: border-box; min-height: 64px; resize: vertical; }
.fx-row { display: flex; gap: 8px; align-items: center; margin-top: 8px; flex-wrap: wrap; }
.fx-em { border: 1px solid var(--border-color); border-radius: 10px; margin-bottom: 6px; background: var(--bg-card); }
.fx-em-head { display: flex; align-items: center; gap: 8px; padding: 7px 9px; cursor: pointer; user-select: none; }
.fx-em-head .fx-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
.fx-swatch { width: 26px; height: 12px; border-radius: 3px; flex: none; }
.fx-tag { font-size: 11px; color: var(--text-muted); flex: none; }
.fx-em-body { padding: 4px 9px 10px; display: grid; grid-template-columns: auto 1fr 1fr; gap: 6px 8px; align-items: center; font-size: 12px; }
.fx-em-body label { color: var(--text-muted); }
.fx-em-body input[type=number] { width: 100%; box-sizing: border-box; padding: 4px 6px; }
.fx-em-body select { padding: 4px 6px; }
.fx-colors { grid-column: 1 / -1; display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.fx-colors input[type=color] { width: 34px; height: 26px; padding: 0; border: 1px solid var(--border-color); border-radius: 6px; background: none; }
.fx-note { font-size: 12px; color: var(--text-muted); }
.fx-warn { font-size: 12px; color: var(--warning); white-space: pre-wrap; }
@media (max-width: 900px) {
  .fx-main { flex-direction: column; }
  .fx-side { max-width: none; overflow: visible; }
  .fx-canvas-wrap { min-height: 260px; height: 46vh; }
}`;

    // ---------- shaders ----------
    const FULL_VS = `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
    const DOWN_FS = `uniform sampler2D tSrc; uniform vec2 texel; uniform float threshold; uniform bool first; varying vec2 vUv;
vec3 pick(vec2 o) { vec3 c = texture2D(tSrc, vUv + o * texel).rgb; if (first) { float b = max(c.r, max(c.g, c.b)); float k = max(b - threshold, 0.0) / max(b, 1e-4); c *= k; c /= 1.0 + max(c.r, max(c.g, c.b)) * 0.02; } return c; }
void main() {
  vec3 a = pick(vec2(-1.0, -1.0)) + pick(vec2(1.0, -1.0)) + pick(vec2(-1.0, 1.0)) + pick(vec2(1.0, 1.0));
  vec3 b = pick(vec2(0.0)) ;
  vec3 c = pick(vec2(-2.0, 0.0)) + pick(vec2(2.0, 0.0)) + pick(vec2(0.0, -2.0)) + pick(vec2(0.0, 2.0));
  gl_FragColor = vec4(a * 0.125 + b * 0.375 + c * 0.0625, 1.0);
}`;
    const UP_FS = `uniform sampler2D tSrc; uniform vec2 texel; uniform float radius; varying vec2 vUv;
void main() {
  vec2 d = texel * radius;
  vec3 c = texture2D(tSrc, vUv).rgb * 4.0;
  c += (texture2D(tSrc, vUv + vec2(-d.x, 0.0)).rgb + texture2D(tSrc, vUv + vec2(d.x, 0.0)).rgb + texture2D(tSrc, vUv + vec2(0.0, -d.y)).rgb + texture2D(tSrc, vUv + vec2(0.0, d.y)).rgb) * 2.0;
  c += texture2D(tSrc, vUv + vec2(-d.x, -d.y)).rgb + texture2D(tSrc, vUv + vec2(d.x, -d.y)).rgb + texture2D(tSrc, vUv + vec2(-d.x, d.y)).rgb + texture2D(tSrc, vUv + vec2(d.x, d.y)).rgb;
  gl_FragColor = vec4(c / 16.0, 1.0);
}`;
    const COMP_FS = `uniform sampler2D tScene; uniform sampler2D tBloom; uniform float strength; uniform float exposure; varying vec2 vUv;
vec3 aces(vec3 x) { const float a = 2.51; const float b = 0.03; const float c = 2.43; const float d = 0.59; const float e = 0.14; return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0); }
vec3 toSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
void main() {
  vec3 c = texture2D(tScene, vUv).rgb + texture2D(tBloom, vUv).rgb * strength;
  c = aces(c * exposure);
  float v = smoothstep(1.25, 0.35, length(vUv - 0.5) * 1.35);
  c *= mix(0.72, 1.0, v);
  gl_FragColor = vec4(toSrgb(c), 1.0);
}`;
    const PART_VS = `attribute vec3 iPos; attribute vec3 iVel; attribute float iSize; attribute float iRot; attribute vec4 iCol;
uniform int facing; uniform float stretch; varying vec2 vUv; varying vec4 vCol; varying float vSeed;
void main() {
  vUv = uv; vCol = vec4(pow(iCol.rgb, vec3(2.2)), iCol.a); vSeed = fract(iRot * 0.159 + iPos.x * 0.37);
  vec2 c = position.xy;
  float cs = cos(iRot), sn = sin(iRot);
  if (facing == 2) {
    vec2 r = vec2(c.x * cs - c.y * sn, c.x * sn + c.y * cs) * iSize;
    gl_Position = projectionMatrix * viewMatrix * vec4(iPos + vec3(r.x, 0.0, r.y), 1.0);
    return;
  }
  vec4 mv = viewMatrix * vec4(iPos, 1.0);
  if (facing == 1) {
    vec2 d = (viewMatrix * vec4(iVel, 0.0)).xy; float l = length(d);
    d = l > 1e-4 ? d / l : vec2(0.0, 1.0);
    vec2 n = vec2(-d.y, d.x);
    mv.xy += n * c.x * iSize + d * c.y * iSize * stretch;
  } else {
    mv.xy += vec2(c.x * cs - c.y * sn, c.x * sn + c.y * cs) * iSize;
  }
  gl_Position = projectionMatrix * mv;
}`;
    const PART_FS = `uniform int kind; uniform float intensity; varying vec2 vUv; varying vec4 vCol; varying float vSeed;
${Fx.SHAPE_GLSL}
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float m = fx_shape(kind, p, vSeed);
  float a = clamp(m * vCol.a, 0.0, 1.0);
  if (a < 0.002) discard;
  gl_FragColor = vec4(vCol.rgb * intensity, a);
}`;
    const GHOST_VS = `varying vec3 vN; varying vec3 vV;
void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`;
    const GHOST_FS = `uniform vec3 tint; uniform float alpha; uniform float intensity; varying vec3 vN; varying vec3 vV;
void main() { float fres = pow(1.0 - clamp(dot(normalize(vN), normalize(vV)), 0.0, 1.0), 2.2);
  gl_FragColor = vec4(pow(tint, vec3(2.2)) * intensity * (0.25 + fres * 1.6), clamp(alpha * (0.18 + fres), 0.0, 1.0)); }`;

    // ---------- the renderer: one WebGL context, reused for the view and for stills ----------
    function createFxRenderer(lib) {
        const { THREE } = lib;
        const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: "high-performance", preserveDrawingBuffer: false });
        renderer.setPixelRatio(Math.min(2, (typeof devicePixelRatio === "number" ? devicePixelRatio : 1)));
        renderer.toneMapping = THREE.NoToneMapping;
        renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0x020308);
        scene.fog = new THREE.Fog(0x020308, 18, 46);
        const camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.05, 200);

        // Stage: a dark glossy floor with a faint grid, so lights and sparks read.
        const floorMat = new THREE.MeshStandardMaterial({ color: 0x15171d, roughness: 0.48, metalness: 0.35 });
        const floor = new THREE.Mesh(new THREE.PlaneGeometry(120, 120), floorMat);
        floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
        const grid = new THREE.GridHelper(60, 60, 0x2a3242, 0x1a2030);
        grid.position.y = 0.002; grid.material.transparent = true; grid.material.opacity = 0.35; scene.add(grid);
        scene.add(new THREE.HemisphereLight(0x8aa4ff, 0x0a0a10, 0.35));
        const key = new THREE.DirectionalLight(0xdfe8ff, 1.1);
        key.position.set(-6, 9, -3); key.castShadow = true;
        key.shadow.mapSize.set(1024, 1024);
        Object.assign(key.shadow.camera, { left: -10, right: 10, top: 10, bottom: -10, near: 0.5, far: 40 });
        scene.add(key);
        const rim = new THREE.DirectionalLight(0x5a7dff, 0.55); rim.position.set(5, 5, -6); scene.add(rim);

        // A stand-in hero and dummies (simple mannequins), shared geometry.
        const geo = {
            torso: new THREE.CapsuleGeometry(0.24, 0.5, 6, 12), head: new THREE.SphereGeometry(0.15, 16, 12),
            limb: new THREE.CapsuleGeometry(0.075, 0.5, 4, 8), leg: new THREE.CapsuleGeometry(0.095, 0.62, 4, 8)
        };
        function mannequin(material, pose) {
            const g = new THREE.Group();
            const mesh = (gm, parent, x, y, z) => { const m = new THREE.Mesh(gm, material); m.position.set(x, y, z); m.castShadow = true; parent.add(m); return m; };
            // a limb hangs from a pivot (shoulder or hip), so rotating the pivot swings it
            const limb = (gm, parent, len, px, py, pz, rx, rz) => { const pv = new THREE.Group(); pv.position.set(px, py, pz); pv.rotation.set(rx, 0, rz); parent.add(pv); mesh(gm, pv, 0, -len / 2, 0); return pv; };
            const dash = pose === "dash";
            const body = new THREE.Group(); body.position.y = 0.95; body.rotation.x = dash ? 0.55 : 0.04; g.add(body);
            mesh(geo.torso, body, 0, 0.4, 0); mesh(geo.head, body, 0, 1.02, dash ? 0.06 : 0);
            limb(geo.limb, body, 0.65, -0.32, 0.74, 0, dash ? 1.05 : 0.08, dash ? -0.25 : -0.12);
            limb(geo.limb, body, 0.65, 0.32, 0.74, 0, dash ? -1.45 : -0.08, dash ? 0.15 : 0.12);
            limb(geo.leg, g, 0.82, -0.13, 0.95, 0, dash ? 0.95 : 0.02, 0.03);
            limb(geo.leg, g, 0.82, 0.13, 0.95, 0, dash ? -0.75 : -0.02, -0.03);
            return g;
        }
        const heroMat = new THREE.MeshStandardMaterial({ color: 0x1b2a44, roughness: 0.35, metalness: 0.6, emissive: 0x0a2a66, emissiveIntensity: 0.6 });
        const hero = mannequin(heroMat, "dash"); scene.add(hero);
        const dummyMat = new THREE.MeshStandardMaterial({ color: 0x5a1c1c, roughness: 0.6, metalness: 0.1 });
        const dummies = Array.from({ length: 6 }, () => { const d = mannequin(dummyMat, "stand"); d.visible = false; scene.add(d); return d; });
        const ghostPool = [];
        function ghostAt(i) {
            while (ghostPool.length <= i) {
                const mat = new THREE.ShaderMaterial({ vertexShader: GHOST_VS, fragmentShader: GHOST_FS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
                    uniforms: { tint: { value: new THREE.Color() }, alpha: { value: 1 }, intensity: { value: 2.5 } } });
                const g = mannequin(mat, "dash"); g.traverse(o => { o.castShadow = false; }); scene.add(g);
                ghostPool.push({ group: g, mat });
            }
            return ghostPool[i];
        }
        const lights = Array.from({ length: 6 }, () => { const l = new THREE.PointLight(0xffffff, 0, 8, 2); l.castShadow = false; scene.add(l); return l; });

        // Post: HDR scene -> bloom mip chain -> ACES composite.
        const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
        const quadScene = new THREE.Scene();
        const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); quadScene.add(quad);
        const mk = (fs, uniforms, blending) => new THREE.ShaderMaterial({ vertexShader: FULL_VS, fragmentShader: fs, uniforms, depthTest: false, depthWrite: false, blending: blending || THREE.NoBlending, transparent: !!blending });
        const downMat = mk(DOWN_FS, { tSrc: { value: null }, texel: { value: new THREE.Vector2() }, threshold: { value: 1.1 }, first: { value: false } });
        const upMat = mk(UP_FS, { tSrc: { value: null }, texel: { value: new THREE.Vector2() }, radius: { value: 1.0 } }, THREE.AdditiveBlending);
        const compMat = mk(COMP_FS, { tScene: { value: null }, tBloom: { value: null }, strength: { value: 0.45 }, exposure: { value: 1.0 } });
        const LEVELS = 6;
        let rtScene = null, mips = [], width = 0, height = 0;
        function setSize(w, h) {
            w = Math.max(64, Math.floor(w)); h = Math.max(64, Math.floor(h));
            if (w === width && h === height) return;
            width = w; height = h;
            renderer.setSize(w, h, false);
            const pr = renderer.getPixelRatio();
            const W = Math.floor(w * pr), H = Math.floor(h * pr);
            if (rtScene) rtScene.dispose();
            mips.forEach(m => m.dispose());
            rtScene = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, samples: 4 });
            mips = [];
            let mw = W, mh = H;
            for (let i = 0; i < LEVELS; i++) { mw = Math.max(1, mw >> 1); mh = Math.max(1, mh >> 1); mips.push(new THREE.WebGLRenderTarget(mw, mh, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false })); }
            camera.aspect = w / h; camera.updateProjectionMatrix();
        }
        function pass(material, target, clear = true) {
            quad.material = material;
            renderer.setRenderTarget(target);
            renderer.autoClear = clear;
            renderer.render(quadScene, quadCam);
            renderer.autoClear = true;
        }
        function post() {
            let src = rtScene.texture, sw = rtScene.width, sh = rtScene.height;
            for (let i = 0; i < mips.length; i++) {
                downMat.uniforms.tSrc.value = src; downMat.uniforms.texel.value.set(1 / sw, 1 / sh); downMat.uniforms.first.value = i === 0;
                pass(downMat, mips[i]);
                src = mips[i].texture; sw = mips[i].width; sh = mips[i].height;
            }
            for (let i = mips.length - 1; i > 0; i--) {
                upMat.uniforms.tSrc.value = mips[i].texture; upMat.uniforms.texel.value.set(1 / mips[i].width, 1 / mips[i].height);
                pass(upMat, mips[i - 1], false);
            }
            compMat.uniforms.tScene.value = rtScene.texture; compMat.uniforms.tBloom.value = mips[0].texture;
            pass(compMat, null);
        }

        // Particle batches per emitter, rebuilt when the effect changes.
        let batches = [], effect = null, sim = null;
        const quadGeo = new THREE.PlaneGeometry(1, 1);
        function clearBatches() { for (const b of batches) { if (!b) continue; scene.remove(b.mesh); b.mesh.geometry.dispose(); b.mesh.material.dispose(); } batches = []; }
        function setEffect(fx) {
            effect = fx; sim = Fx.createSim(fx, 7);
            clearBatches();
            for (const e of fx.emitters) {
                if (!e.enabled || e.kind === "ghost") { batches.push(null); continue; }
                const cap = Fx.MAX_PER_EMITTER;
                const g = new THREE.InstancedBufferGeometry();
                g.index = quadGeo.index; g.setAttribute("position", quadGeo.getAttribute("position")); g.setAttribute("uv", quadGeo.getAttribute("uv"));
                const attr = (name, size) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * size), size); a.setUsage(THREE.DynamicDrawUsage); g.setAttribute(name, a); return a; };
                const at = { iPos: attr("iPos", 3), iVel: attr("iVel", 3), iSize: attr("iSize", 1), iRot: attr("iRot", 1), iCol: attr("iCol", 4) };
                g.instanceCount = 0;
                const mat = new THREE.ShaderMaterial({
                    vertexShader: PART_VS, fragmentShader: PART_FS, transparent: true, depthWrite: false, side: THREE.DoubleSide,
                    blending: e.blend === "alpha" ? THREE.NormalBlending : THREE.AdditiveBlending,
                    uniforms: { kind: { value: Fx.KINDS[e.kind].id }, intensity: { value: e.intensity }, facing: { value: e.facing === "velocity" ? 1 : e.facing === "flat" ? 2 : 0 }, stretch: { value: e.facing === "velocity" ? e.stretch : 1 } }
                });
                const mesh = new THREE.Mesh(g, mat); mesh.frustumCulled = false;
                mesh.renderOrder = e.blend === "alpha" ? 1 : 2;
                scene.add(mesh);
                batches.push({ mesh, at, e });
            }
            // order of batches must follow sim.frame(), which lists enabled emitters only
            batches = batches.filter((b, i) => fx.emitters[i].enabled);
        }
        const tmpV = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3();
        function draw(t) {
            if (!effect) return;
            sim.seek(t);
            const frames = sim.frame();
            let ghostN = 0;
            frames.forEach((fr, k) => {
                const b = batches[k];
                if (fr.emitter.kind === "ghost") {
                    for (let i = 0; i < fr.count; i++) {
                        const gh = ghostAt(ghostN++);
                        gh.group.visible = true;
                        gh.group.position.set(fr.pos[i * 3] - fr.emitter.offset[0], fr.pos[i * 3 + 1] - fr.emitter.offset[1], fr.pos[i * 3 + 2] - fr.emitter.offset[2]);
                        gh.mat.uniforms.tint.value.setRGB(fr.color[i * 4], fr.color[i * 4 + 1], fr.color[i * 4 + 2]);
                        gh.mat.uniforms.alpha.value = fr.color[i * 4 + 3];
                        gh.mat.uniforms.intensity.value = fr.emitter.intensity;
                    }
                    return;
                }
                if (!b) return;
                const n = Math.min(fr.count, Fx.MAX_PER_EMITTER);
                b.at.iPos.array.set(fr.pos.subarray(0, n * 3)); b.at.iVel.array.set(fr.vel.subarray(0, n * 3));
                b.at.iSize.array.set(fr.size.subarray(0, n)); b.at.iRot.array.set(fr.rot.subarray(0, n)); b.at.iCol.array.set(fr.color.subarray(0, n * 4));
                for (const a of Object.values(b.at)) { a.needsUpdate = true; a.clearUpdateRanges(); a.addUpdateRange(0, n * a.itemSize); }
                b.mesh.geometry.instanceCount = n;
            });
            for (let i = ghostN; i < ghostPool.length; i++) ghostPool[i].group.visible = false;
            // hero and targets
            hero.visible = !!(effect.actor && effect.actor.show);
            if (hero.visible) { const p = Fx.actorPos(effect, t); hero.position.set(p[0], p[1], p[2]); hero.rotation.y = 0; }
            const ts = Fx.targetStates(effect, t);
            dummies.forEach((d, i) => {
                const s = ts[i]; d.visible = !!s;
                if (!s) return;
                d.position.set(s.pos[0], s.pos[1], s.pos[2]);
                d.rotation.set(s.dir[2] * -s.tilt, 0, s.dir[0] * s.tilt);
                d.rotation.x = -s.tilt * Math.sign(s.dir[2] || 1);
            });
            // lights
            lights.forEach((l, i) => {
                const L = effect.lights[i];
                if (!L) { l.intensity = 0; return; }
                const a = Fx.anchorPos(effect, L.attach, t);
                l.position.set(a[0] + L.offset[0], a[1] + L.offset[1], a[2] + L.offset[2]);
                l.color.set(L.color); l.distance = L.range * 1.6;
                l.intensity = Fx.lightEnergy(L, t) * 2.5;
            });
            // camera shake (offset only for this frame)
            const [sx, sy] = Fx.shakeAt(effect, t);
            const saved = camera.position.clone();
            if (sx || sy) {
                camera.updateMatrixWorld();
                right.setFromMatrixColumn(camera.matrixWorld, 0); up.setFromMatrixColumn(camera.matrixWorld, 1);
                camera.position.addScaledVector(right, sx * 0.18).addScaledVector(up, sy * 0.18);
            }
            renderer.setRenderTarget(rtScene);
            renderer.render(scene, camera);
            camera.position.copy(saved);
            post();
            return frames.reduce((s, f) => s + f.count, 0);
        }
        // Frames the dash and the hit from the side.
        function frameCamera(target) {
            const fx = effect;
            const a = fx && fx.actor, im = fx ? fx.impact : { at: [0, 0, 0] };
            const z0 = a ? Math.min(a.from[2], im.at[2]) : im.at[2] - 2, z1 = a ? Math.max(a.from[2], im.at[2]) : im.at[2] + 2;
            const span = Math.max(4, z1 - z0);
            const c = new THREE.Vector3(im.at[0], 0.95, a ? z0 * 0.38 + z1 * 0.62 + 0.5 : im.at[2]);
            camera.position.set(c.x - (3.4 + span * 0.6), 2.7, c.z - span * 0.1);
            camera.lookAt(c);
            if (target) target.copy(c);
            return c;
        }
        function snapshot(type = "image/jpeg", q = 0.85) { return renderer.domElement.toDataURL(type, q); }
        return { renderer, canvas: renderer.domElement, camera, setSize, setEffect, draw, frameCamera, snapshot, get effect() { return effect; }, get size() { return [width, height]; } };
    }

    // ---------- the tab ----------
    function mount(container, store, deps = {}) {
        if (!document.getElementById("fx-studio-css")) document.head.append(el("style", { id: "fx-studio-css", text: CSS }));
        container.textContent = "";
        const state = { t: 0, playing: true, speed: 1, loop: true, open: new Set(), lib: null, fxr: null, controls: null, last: 0, hold: 0, fpsT: 0, fpsN: 0, fps: 0, raf: 0, visible: true };

        // seed with the Relay preset the first time
        if (!store.list().length) {
            for (const key of ["relay_ultimate", "fire_burst", "blue_aura"]) store.put(Fx.normalizeEffect({ preset: key }).effect);
            store.setCurrent("Relay Ultimate");
        }

        const pick = el("select", { title: "Your effects", onchange: () => { store.setCurrent(pick.value); load(); } });
        const presetPick = el("select", { title: "Start a new effect from a preset", onchange: () => {
            if (!presetPick.value) return;
            const base = Fx.normalizeEffect({ preset: presetPick.value }).effect;
            let name = base.name, k = 2; while (store.get(name)) name = `${base.name} ${k++}`;
            base.name = name; store.put(base); presetPick.value = ""; load();
        } }, el("option", { value: "", text: "＋ New from preset…" }), ...Object.entries(Fx.PRESETS).map(([k, p]) => el("option", { value: k, text: p.name })));
        const exportBtn = el("button", { class: "fx-primary", text: "⬇ Export to Godot", title: "Write the effect into your Godot project (the folder connected in Project Files), or download it as a zip", onclick: () => doExport() });
        const delBtn = el("button", { text: "🗑", title: "Delete this effect", onclick: () => {
            const cur = store.current(); if (!cur) return;
            if (!confirm(`Delete "${cur.name}"?`)) return;
            store.remove(cur.name); load();
        } });
        const top = el("div", { class: "fx-bar" }, el("h2", { text: "🎆 FX Studio" }), pick, presetPick, delBtn, exportBtn);

        const canvasWrap = el("div", { class: "fx-canvas-wrap" });
        const hud = el("div", { class: "fx-hud" });
        const msg = el("div", { class: "fx-msg", text: "Loading the 3D preview…" });
        canvasWrap.append(hud, msg);
        const playBtn = el("button", { text: "⏸", title: "Play / pause (space)", onclick: () => { state.playing = !state.playing; if (state.playing && state.t >= duration()) state.t = 0; syncTransport(); } });
        const restartBtn = el("button", { text: "⟲", title: "Play from the start", onclick: () => { state.t = 0; state.playing = true; state.hold = 0; syncTransport(); } });
        const scrub = el("input", { type: "range", min: 0, max: 1000, value: 0, oninput: () => { state.playing = false; state.t = scrub.value / 1000 * duration(); syncTransport(); } });
        const scrubWrap = el("div", { class: "fx-scrub" }, scrub);
        const speedPick = el("select", { title: "Playback speed", onchange: () => { state.speed = +speedPick.value; } },
            ...[[1, "1×"], [0.5, "½×"], [0.25, "¼× slow-mo"], [0.1, "0.1× super slow"]].map(([v, l]) => el("option", { value: v, text: l })));
        const loopBox = el("input", { type: "checkbox", checked: true, onchange: () => { state.loop = loopBox.checked; } });
        const camBtn = el("button", { text: "🎥", title: "Reset the camera", onclick: () => { if (state.fxr) { state.fxr.frameCamera(state.controls.target); state.controls.update(); } } });
        const timeLabel = el("span", { class: "fx-time" });
        const transport = el("div", { class: "fx-transport" }, playBtn, restartBtn, scrubWrap, timeLabel, speedPick, el("label", { class: "fx-note", title: "Loop" }, loopBox, " loop"), camBtn);
        const stage = el("div", { class: "fx-stage" }, canvasWrap, transport);

        // Describe it
        const describe = el("textarea", { placeholder: "Describe an effect in your own words, like: \"Relay dashes in leaving blue afterimages, then a red spark explosion on hit that knocks the enemies back\"" });
        const describeBtn = el("button", { class: "fx-primary", text: "✨ Build it", onclick: () => {
            const words = describe.value.trim(); if (!words) { describe.focus(); return; }
            const cur = store.current();
            const tweak = /\b(it|this|more|less|bigger|smaller|faster|slower|brighter|darker|change|make it)\b/i.test(words) && cur;
            deps.askAgent && deps.askAgent(tweak
                ? `In FX Studio, change the effect "${cur.name}": ${words}\nUse fx_get and fx_edit, then fx_look to check it looks right.`
                : `Make this visual effect in FX Studio: ${words}\nBuild it with fx_build from the recipes (layered and timed to the impact, AAA quality), then fx_look to check it and fix anything that looks off.`);
        } });
        const describeCard = el("div", { class: "fx-card" }, el("h3", { text: "Describe it" }), describe,
            el("div", { class: "fx-row" }, describeBtn, el("span", { class: "fx-note", text: "CoDev's agent builds or changes the effect, looks at it and fixes it." })));

        // Timeline card
        const tlCard = el("div", { class: "fx-card" });
        const stackCard = el("div", { class: "fx-card" });
        const warnBox = el("div", { class: "fx-warn" });
        const jsonArea = el("textarea", { style: { minHeight: "140px", fontFamily: "ui-monospace, monospace", fontSize: "11px" } });
        const jsonCard = el("details", { class: "fx-card" }, el("summary", { text: "Effect JSON (copy, paste, share)" }), jsonArea,
            el("div", { class: "fx-row" }, el("button", { text: "Apply JSON", onclick: () => {
                try { const { effect, warnings } = Fx.normalizeEffect(jsonArea.value); store.put(effect); warnBox.textContent = warnings.join("\n"); load(); }
                catch (err) { warnBox.textContent = err.message; }
            } }), el("button", { text: "Copy", onclick: () => { try { navigator.clipboard.writeText(jsonArea.value); } catch { /* no clipboard */ } } })));
        const side = el("div", { class: "fx-side" }, describeCard, tlCard, stackCard, warnBox, jsonCard);
        container.append(el("div", { class: "fx-root" }, top, el("div", { class: "fx-main" }, stage, side)));

        const duration = () => (state.fxr && state.fxr.effect ? state.fxr.effect.duration : 1);

        function commit(effect, keepTime = true) {
            const { effect: fx, warnings } = Fx.normalizeEffect(effect);
            store.put(fx);
            warnBox.textContent = warnings.join("\n");
            const t = state.t;
            if (state.fxr) state.fxr.setEffect(fx);
            if (keepTime) state.t = Math.min(t, fx.duration);
            renderSide(fx);
        }

        function numInput(value, onset, step = 0.01) {
            return el("input", { type: "number", value: String(Math.round(value * 1000) / 1000), step, onchange: ev => { const v = parseFloat(ev.target.value); if (isFinite(v)) onset(v); } });
        }
        function select(options, value, onset) {
            const s = el("select", { onchange: () => onset(s.value) }, ...options.map(o => el("option", { value: o, text: o })));
            s.value = value; return s;
        }

        function renderSide(fx) {
            // timeline
            tlCard.textContent = "";
            tlCard.append(el("h3", { text: "Timeline" }));
            const grid = el("div", { class: "fx-em-body", style: { padding: "0" } });
            const edit = mut => { const next = JSON.parse(JSON.stringify(store.current())); mut(next); commit(next); };
            grid.append(el("label", { text: "Length (s)" }), numInput(fx.duration, v => edit(n => { n.duration = v; })), el("span"));
            grid.append(el("label", { text: "Hit at (s)" }), numInput(fx.impact.time, v => edit(n => { n.impact.time = v; })), el("span"));
            grid.append(el("label", { text: "Targets / knockback" }), numInput(fx.impact.targets, v => edit(n => { n.impact.targets = v; }), 1), numInput(fx.impact.knockback, v => edit(n => { n.impact.knockback = v; }), 0.5));
            if (fx.actor) grid.append(el("label", { text: "Dash start / end (s)" }), numInput(fx.actor.start, v => edit(n => { n.actor.start = v; })), numInput(fx.actor.end, v => edit(n => { n.actor.end = v; })));
            const shake = fx.camera.shake[0];
            grid.append(el("label", { text: "Shake / hit-stop" }), numInput(shake ? shake.strength : 0, v => edit(n => { n.camera.shake = v > 0 ? [{ at: n.impact.time, strength: v, duration: shake ? shake.duration : 0.3 }] : []; })),
                numInput(fx.camera.hitstop ? fx.camera.hitstop.duration : 0, v => edit(n => { n.camera.hitstop = v > 0 ? { at: n.impact.time, duration: v } : null; })));
            tlCard.append(grid);
            if (fx.about) tlCard.append(el("div", { class: "fx-note", style: { marginTop: "8px" }, text: fx.about }));

            // stack
            stackCard.textContent = "";
            stackCard.append(el("h3", { text: `Emitters (${fx.emitters.length})` }));
            fx.emitters.forEach((e, idx) => {
                const c0 = e.color[0][1], c1 = e.color[Math.min(e.color.length - 1, 1)][1], c2 = e.color[e.color.length - 1][1];
                const toggle = el("input", { type: "checkbox", checked: e.enabled, title: "On / off", onclick: ev => ev.stopPropagation(), onchange: ev => edit(n => { n.emitters[idx].enabled = ev.target.checked; }) });
                const head = el("div", { class: "fx-em-head", onclick: () => { state.open.has(e.name) ? state.open.delete(e.name) : state.open.add(e.name); renderSide(store.current()); } },
                    toggle, el("span", { class: "fx-swatch", style: { background: `linear-gradient(90deg, ${c0}, ${c1}, ${c2})` } }),
                    el("span", { class: "fx-name", text: e.name }), el("span", { class: "fx-tag", text: `${Fx.KINDS[e.kind].label} · ${e.start.toFixed(2)}s` }));
                const box = el("div", { class: "fx-em" }, head);
                if (state.open.has(e.name)) {
                    const body = el("div", { class: "fx-em-body" });
                    const set = mut => edit(n => mut(n.emitters[idx]));
                    const row = (label, ...inputs) => { body.append(el("label", { text: label }), ...inputs); if (inputs.length < 2) body.append(el("span")); };
                    row("Kind / blend", select(Object.keys(Fx.KINDS), e.kind, v => set(x => { x.kind = v; })), select(["add", "alpha"], e.blend, v => set(x => { x.blend = v; })));
                    row("Attach / facing", select(["world", "actor", "impact"], e.attach, v => set(x => { x.attach = v; })), select(["camera", "velocity", "flat"], e.facing, v => set(x => { x.facing = v; })));
                    row("Start (s)", numInput(e.start, v => set(x => { x.start = v; })));
                    if (e.spawn.burst) row("Burst count", numInput(e.spawn.burst, v => set(x => { x.spawn = { burst: v }; }), 1));
                    else row("Rate / for (s)", numInput(e.spawn.rate, v => set(x => { x.spawn.rate = v; }), 1), numInput(e.spawn.duration, v => set(x => { x.spawn.duration = v; })));
                    row("Life min / max", numInput(e.lifetime[0], v => set(x => { x.lifetime = [v, x.lifetime[1]]; })), numInput(e.lifetime[1], v => set(x => { x.lifetime = [x.lifetime[0], v]; })));
                    row("Speed min / max", numInput(e.velocity.speed[0], v => set(x => { x.velocity.speed = [v, x.velocity.speed[1]]; }), 0.5), numInput(e.velocity.speed[1], v => set(x => { x.velocity.speed = [x.velocity.speed[0], v]; }), 0.5));
                    row("Spread° / drag", numInput(e.velocity.spread, v => set(x => { x.velocity.spread = v; }), 1), numInput(e.drag, v => set(x => { x.drag = v; }), 0.5));
                    row("Size min / max", numInput(e.size[0], v => set(x => { x.size = [v, x.size[1]]; })), numInput(e.size[1], v => set(x => { x.size = [x.size[0], v]; })));
                    row("Gravity Y / stretch", numInput(e.gravity[1], v => set(x => { x.gravity = [x.gravity[0], v, x.gravity[2]]; }), 0.5), numInput(e.stretch, v => set(x => { x.stretch = v; }), 0.5));
                    row("Glow intensity", numInput(e.intensity, v => set(x => { x.intensity = v; }), 0.5));
                    const colors = el("div", { class: "fx-colors" }, el("span", { class: "fx-note", text: "Color over life:" }));
                    e.color.forEach((stop, si) => colors.append(el("input", { type: "color", value: stop[1], title: `At ${Math.round(stop[0] * 100)}% of life, opacity ${stop[2]}`,
                        onchange: ev => set(x => { x.color[si][1] = ev.target.value; }) })));
                    body.append(colors);
                    body.append(el("div", { class: "fx-colors" },
                        el("button", { text: "Duplicate", onclick: () => edit(n => { const copy = JSON.parse(JSON.stringify(n.emitters[idx])); copy.name = `${copy.name} copy`; n.emitters.splice(idx + 1, 0, copy); }) }),
                        el("button", { text: "Remove", onclick: () => edit(n => { n.emitters.splice(idx, 1); }) })));
                    box.append(body);
                }
                stackCard.append(box);
            });
            const addPick = el("select", { onchange: () => { if (!addPick.value) return; edit(n => { n.emitters.push({ recipe: addPick.value, start: n.impact.time || 0 }); }); } },
                el("option", { value: "", text: "＋ Add a building block…" }), ...Object.entries(Fx.RECIPES).map(([k, r]) => el("option", { value: k, text: `${r.emitter.name}: ${r.about}` })));
            stackCard.append(el("div", { class: "fx-row" }, addPick));
            jsonArea.value = JSON.stringify((({ updatedAt, ...rest }) => rest)(store.current() || fx), null, 1);
            // markers on the scrub bar
            scrubWrap.querySelectorAll(".fx-mark").forEach(m => m.remove());
            const marks = [fx.impact.time, ...fx.emitters.filter(e => e.enabled).map(e => e.start)].filter((v, i, a) => v > 0 && a.indexOf(v) === i);
            marks.forEach((v, i) => scrubWrap.append(el("span", { class: "fx-mark", style: { left: `${(v / fx.duration) * 100}%`, background: i === 0 ? "#ff3b30" : "#5a7dff", opacity: i === 0 ? 1 : 0.6 }, title: i === 0 ? "Hit" : "" })));
        }

        function syncTransport() {
            playBtn.textContent = state.playing ? "⏸" : "▶";
            const d = duration();
            scrub.value = String(Math.round(state.t / d * 1000));
            timeLabel.textContent = `${state.t.toFixed(2)} / ${d.toFixed(2)} s`;
        }

        function load() {
            const list = store.list();
            pick.textContent = "";
            for (const e of list) pick.append(el("option", { value: e.name, text: e.name }));
            const cur = store.current();
            if (!cur) { warnBox.textContent = "No effects yet. Pick a preset or describe one."; return; }
            pick.value = cur.name;
            if (state.fxr) { state.fxr.setEffect(cur); state.fxr.frameCamera(state.controls.target); state.controls.update(); }
            state.t = 0; state.playing = true; state.hold = 0;
            renderSide(cur);
            syncTransport();
        }

        async function doExport() {
            const cur = store.current(); if (!cur) return;
            const out = Fx.exportGodot(cur);
            exportBtn.disabled = true;
            try {
                const where = deps.exportFiles ? await deps.exportFiles(out) : "";
                warnBox.textContent = `Exported ${Object.keys(out.files).length} files ${where}.\nOpen ${out.demo} in Godot and press F6 to watch it, or instance ${out.scene} and call play().`;
            } catch (err) { warnBox.textContent = `Export failed: ${err.message}`; }
            finally { exportBtn.disabled = false; }
        }

        // animation loop: runs only while the tab is on screen
        function tick(now) {
            state.raf = requestAnimationFrame(tick);
            if (!state.fxr || !container.offsetParent) { state.last = now; return; }
            const wrapW = canvasWrap.clientWidth, wrapH = canvasWrap.clientHeight;
            state.fxr.setSize(wrapW, wrapH);
            let dt = Math.min(0.1, (now - (state.last || now)) / 1000); state.last = now;
            const fx = state.fxr.effect;
            if (state.playing && fx) {
                const hs = fx.camera.hitstop;
                let step = dt * state.speed;
                if (hs && state.t < hs.at && state.t + step >= hs.at && state.hold <= 0) { state.t = hs.at; state.hold = hs.duration; step = 0; }
                if (state.hold > 0) { state.hold -= dt * state.speed; step *= 0.05; }
                state.t += step;
                if (state.t >= fx.duration) {
                    if (state.loop || fx.loop) { state.t = 0; state.hold = 0; }
                    else { state.t = fx.duration; state.playing = false; }
                }
                syncTransport();
            }
            state.controls.update();
            const count = state.fxr.draw(state.t) || 0;
            state.fpsN++; if (now - state.fpsT > 500) { state.fps = Math.round(state.fpsN * 1000 / (now - state.fpsT)); state.fpsN = 0; state.fpsT = now; }
            hud.textContent = `${count} particles · ${state.fps} fps`;
        }

        async function start() {
            try {
                state.lib = await deps.loadThree();
                state.fxr = createFxRenderer(state.lib);
                canvasWrap.prepend(state.fxr.canvas);
                state.controls = new state.lib.OrbitControls(state.fxr.camera, state.fxr.canvas);
                state.controls.enableDamping = true;
                state.controls.maxPolarAngle = Math.PI * 0.495;
                msg.remove();
                load();
                state.raf = requestAnimationFrame(tick);
            } catch (err) {
                msg.textContent = `The 3D preview couldn't start: ${err.message}`;
                deps.log && deps.log(`[FX Studio] ${err.message}`);
            }
        }
        container.addEventListener("keydown", ev => { if (ev.code === "Space" && ev.target.tagName !== "TEXTAREA" && ev.target.tagName !== "INPUT") { ev.preventDefault(); playBtn.click(); } });
        container.tabIndex = -1;
        const unsub = store.onChange(() => {
            // an agent changed the effects: show the change at once
            const cur = store.current();
            if (!cur) return;
            const names = store.list().map(e => e.name).join("|");
            if (names !== [...pick.options].map(o => o.value).join("|") || pick.value !== cur.name || (state.fxr && JSON.stringify(state.fxr.effect) !== JSON.stringify((({ updatedAt, ...r }) => r)(cur)))) {
                if (document.activeElement && side.contains(document.activeElement) && pick.value === cur.name) { renderSide(cur); if (state.fxr) state.fxr.setEffect(cur); }
                else load();
            }
        });
        start();

        // Frames of an effect at given times, as one contact sheet (for fx_look and the agent).
        async function look(effect, times) {
            for (let i = 0; i < 40 && !state.fxr; i++) await new Promise(r => setTimeout(r, 250));
            if (!state.fxr) throw new Error("the 3D preview isn't running");
            const fxr = state.fxr;
            const [w0, h0] = fxr.size;
            const prev = fxr.effect, camPos = fxr.camera.position.clone(), camQ = fxr.camera.quaternion.clone();
            fxr.setEffect(effect); fxr.frameCamera();
            fxr.setSize(640, 360);
            const shots = [];
            for (const t of times) { fxr.draw(Math.max(0, Math.min(effect.duration, t))); shots.push(fxr.snapshot("image/jpeg", 0.85)); }
            if (prev) fxr.setEffect(prev);
            fxr.camera.position.copy(camPos); fxr.camera.quaternion.copy(camQ);
            fxr.setSize(w0 || 640, h0 || 360);
            // stitch into a 3-column sheet
            const cols = Math.min(3, shots.length), rows = Math.ceil(shots.length / cols);
            const sheet = document.createElement("canvas"); sheet.width = 640 * cols; sheet.height = 360 * rows;
            const g = sheet.getContext("2d");
            for (let i = 0; i < shots.length; i++) {
                const img = new Image(); img.src = shots[i];
                await img.decode();
                g.drawImage(img, (i % cols) * 640, Math.floor(i / cols) * 360);
                g.fillStyle = "rgba(0,0,0,.55)"; g.fillRect((i % cols) * 640, Math.floor(i / cols) * 360, 92, 26);
                g.fillStyle = "#fff"; g.font = "16px sans-serif"; g.fillText(`t = ${times[i].toFixed(2)} s`, (i % cols) * 640 + 8, Math.floor(i / cols) * 360 + 19);
            }
            return sheet.toDataURL("image/jpeg", 0.82);
        }

        return {
            refresh() { load(); },
            open(name) { if (name) store.setCurrent(name); load(); },
            look,
            dispose() { cancelAnimationFrame(state.raf); unsub(); }
        };
    }

    return { mount, createFxRenderer };
});
