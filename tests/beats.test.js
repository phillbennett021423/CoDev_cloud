// The beat maker (desktop/media/image/codev_beats.py and the music_beat tool):
//  1. with Python and its audio libraries here: a short beat is written, played,
//     mixed and checked, then listened to like a reference song, and the tempo and
//     key heard are the ones it was made at;
//  2. with Docker and a media image: music_beat runs in the container and the beat
//     comes back under the reply;
//  3. the page's 🎵 button records music without voice filters and never sends it
//     to speech-to-text, and only music_beat gets the user's OpenAI key.
// Run: node --test tests/beats.test.js (CODEV_PYTHON picks the Python to use).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { createMedia } = require('../desktop/media');

const ROOT = path.join(__dirname, '..');
const BEATS = path.join(ROOT, 'desktop', 'media', 'image', 'codev_beats.py');
const python = process.env.CODEV_PYTHON || 'python3';
const hasLibs = spawnSync(python, ['-c', 'import numpy, scipy, librosa, soundfile'], { encoding: 'utf8' }).status === 0;
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const dockerUp = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8' }).status === 0;
const testImage = process.env.CODEV_MEDIA_IMAGE || 'codev-media:local';
const hasImage = dockerUp && spawnSync('docker', ['image', 'inspect', testImage], { encoding: 'utf8' }).status === 0;

function runBeats(spec, dir) {
    const file = path.join(dir, `spec-${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(file, JSON.stringify(spec));
    const reply = spawnSync(python, [BEATS, file, '--no-demucs'], { encoding: 'utf8', timeout: 600000, maxBuffer: 64 * 1024 * 1024 });
    assert.equal(reply.status, 0, reply.stderr.slice(-2000));
    return JSON.parse(reply.stdout.slice(reply.stdout.indexOf('{')));
}

test('a beat is made, checked, and heard back at its own tempo and key', { skip: !hasLibs || !hasFfmpeg ? `needs ffmpeg and ${python} with numpy, scipy, librosa and soundfile` : false, timeout: 900000 }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-beats-'));
    try {
        const made = runBeats({ output: path.join(dir, 'out', 'ref'), count: 1, seconds: 45, mood: 'hype', bpm: 150, key: 'G minor', hats: 'busy', seed: 11 }, dir);
        const beat = made.beats[0];
        assert.equal(beat.bpm, 150);
        assert.equal(beat.key, 'G minor');
        assert.ok(beat.checks.passed, JSON.stringify(beat.checks));
        assert.ok(beat.checks.loudness_lufs <= -7 && beat.checks.loudness_lufs >= -12);
        assert.ok(beat.checks.peak_db <= -0.9);
        for (const ext of ['.mp3', '.wav', '.mid', '-drums.mp3', '-808.mp3', '-melody.mp3', '-chords.mp3']) {
            assert.ok(fs.statSync(path.join(dir, 'out', `ref-1${ext}`)).size > 100, ext);
        }
        assert.equal(fs.readFileSync(path.join(dir, 'out', 'ref-1.mid')).subarray(0, 4).toString(), 'MThd');
        // Now use it as the song to be inspired by: the listener should hear what it was made with.
        const inspired = runBeats({ input: path.join(dir, 'out', 'ref-1.mp3'), output: path.join(dir, 'out', 'new'), count: 1, seconds: 40, seed: 5 }, dir);
        assert.ok(Math.abs(inspired.heard.bpm - 150) <= 2, `heard ${inspired.heard.bpm} BPM`);
        assert.equal(inspired.heard.key, 'G minor');
        assert.equal(inspired.heard.feel, 'halftime');
        assert.ok(inspired.heard_in_words.some(line => /^Tempo: about 15\d BPM/.test(line)), inspired.heard_in_words.join('\n'));
        assert.equal(inspired.beats[0].bpm, inspired.heard.bpm);
        assert.ok(inspired.beats[0].checks.melody_overlap_with_reference < 0.3);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('any length: a 5-minute beat gets more sections instead of one long loop', { skip: !hasLibs ? 'needs Python with numpy' : false }, () => {
    const code = `import sys; sys.path.insert(0, ${JSON.stringify(path.dirname(BEATS))}); import numpy as np, codev_beats as b, json
rng = np.random.default_rng(1)
print(json.dumps([b.arrange(n, rng) for n in (32, 64, 172)]))`;
    const reply = spawnSync(python, ['-c', code], { encoding: 'utf8' });
    assert.equal(reply.status, 0, reply.stderr);
    const [short, mid, long] = JSON.parse(reply.stdout);
    for (const plan of [short, mid, long]) {
        assert.equal(plan[0].name, 'intro');
        assert.equal(plan[plan.length - 1].name, 'outro');
    }
    const bars = plan => plan.reduce((n, s) => n + s.bars, 0);
    assert.ok(Math.abs(bars(long) - 172) <= 8, `${bars(long)} bars`);
    assert.ok(long.some(s => s.name === 'bridge'), 'a long beat has a bridge');
    assert.ok(long.filter(s => s.name === 'verse').length >= 3);
});

test('music_beat in the media container', { skip: !hasImage ? `needs Docker and the ${testImage} image` : false, timeout: 900000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-media-beats-'));
    try {
        const media = createMedia({ dataDir: dir, image: testImage });
        const tools = await media.listTools();
        const tool = tools.find(t => t.name === 'music_beat');
        assert.ok(tool, 'music_beat is offered');
        assert.ok(tool.inputSchema.properties.reference);
        const result = await media.callTool('music_beat', { count: 1, seconds: 35, mood: 'dark', seed: 3, name: 'test' }, {});
        assert.equal(result.isError, false, result.content[0].text);
        const files = result._meta['codev/mediaFiles'].map(f => f.name);
        assert.deepEqual(files, ['outputs/beats/test-1.mp3']);
        assert.match(result.content[0].text, /Beat 1: outputs\/beats\/test-1\.mp3/);
        assert.ok(fs.existsSync(path.join(dir, 'media', 'outputs', 'beats', 'test-1.mid')));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('the 🎵 button records music, not speech, and the OpenAI key only goes to music_beat', () => {
    const page = fs.readFileSync(path.join(ROOT, 'mobile', 'www', 'index.html'), 'utf8');
    assert.match(page, /id="musicBtn"[^>]*onclick="toggleMusicRecording\(\)"/);
    const start = page.indexOf('async function toggleMusicRecording');
    const end = page.indexOf('async function transcribeWithWhisper');
    assert.ok(start > 0 && end > start);
    const music = page.slice(start, end);
    assert.match(music, /echoCancellation: false, noiseSuppression: false, autoGainControl: false/);
    assert.doesNotMatch(music, /transcribeWith|transcribeSpeech|prepareAudio\(/, 'music is never sent to speech-to-text');
    assert.match(music, /music_beat with reference/);
    const studio = fs.readFileSync(path.join(ROOT, 'mobile', 'www', 'agent-ui', 'media-studio.js'), 'utf8');
    assert.match(studio, /tool\.name === "music_beat" \? \{ "codev\/openaiKey"/);
    const manifest = fs.readFileSync(path.join(ROOT, 'mobile', 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
    assert.match(manifest, /android\.permission\.RECORD_AUDIO/);
});
