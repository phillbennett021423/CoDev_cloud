#!/usr/bin/env python3
"""CoDev's beat maker: hear a reference song, then make original instrumental beats.

One command, run inside the codev-media image with no network:

  codev_media.py beats SPEC.json
    {"input": "uploads/song.mp3" (optional: without it the beats come from the settings alone),
     "output": "outputs/beats/name", "count": 3, "seconds": 120 (30 to 330),
     "bpm"?, "key"? ("F# minor"), "mood"? (words: "dark", "bouncy", "hype", "sad", "chill", "eerie", "triumphant"),
     "instrument"? ("bell", "pluck", "keys", "pad", "flute", "strings", "lead", "choir"),
     "hats"? ("sparse" | "normal" | "busy"), "bounce"? (0-1), "energy"? (0-1),
     "seed"?, "vibe"? (words another model heard in the song)}

What happens, all on this computer, with no AI and no samples from anyone else:
  1. Listen: Demucs splits the song into drums, bass and melody; librosa measures
     the tempo, key, chords, where the kick, snare and hats land, how the 808
     moves, how busy the hats and melody are, and how bright and loud it is.
  2. Write: new chords, melody, drums and an 808 line in that key and tempo,
     with the same feel but not the same notes (checked below).
  3. Play: every sound is synthesised here (808s, kicks, claps, hats, bells,
     plucks, keys, pads...), so the beats belong to the user with no sample
     licence to worry about.
  4. Mix and master: EQ, sidechain, reverb, delay, glue compression, a limiter.
  5. Check: loudness, clipping, muddy low mids, the tempo heard back, and that
     the melody and drums aren't too close to the reference.

Each beat is saved as an MP3 and a WAV, its parts (drums, 808, melody, pad) as
MP3s, and a MIDI file; a JSON file keeps everything that was heard and made.
"""
import json
import math
import os
import random
import sys

import numpy as np

SR = 44100
MAX_SECONDS = 330  # 5.5 minutes: long enough for a full song, small enough for the 6 GB job limit
NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FLAT_TO_SHARP = {"Db": "C#", "Eb": "D#", "Gb": "F#", "Ab": "G#", "Bb": "A#", "Cb": "B", "Fb": "E"}
MINOR = [0, 2, 3, 5, 7, 8, 10]
MAJOR = [0, 2, 4, 5, 7, 9, 11]
HARMONIC_MINOR = [0, 2, 3, 5, 7, 8, 11]
INSTRUMENTS = ["bell", "pluck", "keys", "pad", "flute", "strings", "lead", "choir"]
MOODS = {
    # mood: (preferred instruments, progressions as scale degrees 0-6, brightness, swing)
    "dark": (["bell", "keys", "choir", "strings"], [[0, 5, 2, 6], [0, 3, 5, 4], [0, 0, 5, 4], [0, 1, 0, 5]], 0.35, 0.08),
    "eerie": (["bell", "choir", "pad"], [[0, 1, 0, 5], [0, 5, 1, 0], [0, 3, 1, 4]], 0.3, 0.06),
    "sad": (["keys", "pluck", "strings", "pad"], [[0, 5, 2, 6], [5, 6, 0, 0], [0, 3, 6, 2]], 0.45, 0.1),
    "bouncy": (["pluck", "bell", "flute", "lead"], [[0, 6, 5, 6], [0, 3, 4, 3], [0, 5, 6, 4]], 0.6, 0.16),
    "hype": (["lead", "strings", "bell", "choir"], [[0, 5, 6, 4], [0, 0, 5, 6], [0, 3, 5, 4]], 0.65, 0.05),
    "chill": (["keys", "pad", "pluck", "flute"], [[0, 3, 6, 2], [5, 6, 2, 0], [0, 6, 5, 3]], 0.5, 0.18),
    "triumphant": (["strings", "lead", "choir", "bell"], [[0, 5, 6, 0], [5, 6, 0, 0], [0, 3, 5, 6]], 0.7, 0.04),
}


class BeatError(Exception):
    pass


def say(text):
    print(text, file=sys.stderr, flush=True)


# ---------------------------------------------------------------- DSP helpers

def sos(kind, freq, order=2):
    from scipy.signal import butter
    nyq = SR / 2
    if kind == "band":
        lo, hi = freq
        return butter(order, [max(10, lo) / nyq, min(hi, nyq * 0.95) / nyq], btype="band", output="sos")
    return butter(order, min(freq, nyq * 0.95) / nyq, btype=kind, output="sos")


def filt(x, kind, freq, order=2):
    from scipy.signal import sosfilt
    y = sosfilt(sos(kind, freq, order), x, axis=-1)
    # Keep long buses in 32-bit floats: a 5-minute stereo bus is 100 MB, not 200.
    return y.astype(np.float32) if getattr(x, "dtype", None) == np.float32 else y


def db(x):
    return 20 * math.log10(max(float(x), 1e-12))


def undb(d):
    return 10 ** (d / 20)


def env_adsr(n, a, d, s, r, sustain_n=None):
    """A linear-attack, exponential decay/release envelope n samples long."""
    a_n = max(1, int(a * SR))
    d_n = max(1, int(d * SR))
    r_n = max(1, int(r * SR))
    hold = n - r_n if sustain_n is None else sustain_n
    hold = max(a_n, min(hold, n))
    e = np.empty(n, dtype=np.float64)
    t = np.arange(n)
    e[:] = s
    e[:a_n] = np.linspace(0, 1, a_n, endpoint=False)[:n]
    if d_n and a_n < n:
        k = np.arange(min(d_n * 6, n - a_n))
        e[a_n:a_n + len(k)] = s + (1 - s) * np.exp(-k / d_n)
    if hold < n:
        rel = np.exp(-(t[hold:] - hold) / r_n)
        e[hold:] = e[hold] * rel if hold < n else 0
    return e


def soft_clip(x, drive=1.0):
    return np.tanh(x * drive) / math.tanh(drive) if drive > 0 else x


def pan_stereo(x, pan=0.0):
    """Mono to stereo with an equal-power pan from -1 (left) to 1 (right)."""
    ang = (pan + 1) * math.pi / 4
    return np.stack([x * math.cos(ang), x * math.sin(ang)])


def place(buf, sound, at):
    """Adds sound (stereo or mono) into buf (stereo) from sample at."""
    if sound.ndim == 1:
        sound = np.stack([sound, sound])
    at = int(at)
    if at >= buf.shape[1] or at + sound.shape[1] <= 0:
        return
    s0 = max(0, -at)
    end = min(buf.shape[1], at + sound.shape[1])
    buf[:, at + s0:end] += sound[:, s0:s0 + end - at - s0]


def _comb(x, d, g):
    """y[n] = x[n] + g * y[n - d], a block of d samples at a time (O(n), unlike a long IIR)."""
    y = np.array(x, dtype=np.float64, copy=True)
    for i in range(d, len(y), d):
        j = min(i + d, len(y))
        y[i:j] += g * y[i - d:j - d]
    return y


def _allpass(x, d, g=0.5):
    """Schroeder allpass: y[n] = -g x[n] + x[n-d] + g y[n-d]."""
    y = -g * np.asarray(x, dtype=np.float64)
    y[d:] += x[:-d]
    for i in range(d, len(y), d):
        j = min(i + d, len(y))
        y[i:j] += g * y[i - d:j - d]
    return y


def reverb(x, size=0.7, damp=0.4, mix=0.25, predelay=0.012):
    """A Freeverb-style stereo reverb: eight combs and four allpasses per side."""
    mono = x.mean(axis=0) if x.ndim == 2 else x
    pre = int(predelay * SR)
    if pre:
        mono = np.concatenate([np.zeros(pre), mono])[:len(mono)]
    # Damping: darken what goes into the tank instead of inside each comb.
    mono = filt(mono, "low", 10000 - 6500 * damp, order=1)
    fb = 0.7 + 0.28 * size
    out = []
    for spread in (0, 23):
        acc = np.zeros_like(mono)
        for c in (1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617):
            acc += _comb(mono, c + spread, fb)
        acc /= 8
        for ap in (556, 441, 341, 225):
            acc = _allpass(acc, ap + spread)
        out.append(acc)
    wet = np.stack(out)
    wet = filt(wet, "high", 220)
    wet *= (1 - fb) * 2.2
    dry = x if x.ndim == 2 else np.stack([x, x])
    return dry * (1 - mix * 0.5) + wet * mix


def delay(x, seconds, feedback=0.3, mix=0.2, pingpong=True):
    d = int(seconds * SR)
    if d <= 0:
        return x
    out = x.copy()
    tap = x.copy()
    gain = mix
    for i in range(6):
        tap = np.concatenate([np.zeros((2, d)), tap[:, :-d]], axis=1)
        tap = filt(tap, "low", 6000)
        if pingpong:
            tap = tap[::-1]
        out += tap * gain
        gain *= feedback
        if gain < 0.01:
            break
    return out


def envelope_follow(x, attack=0.003, release=0.12):
    """Peak envelope of a mono signal, for sidechain and compression."""
    from scipy.signal import lfilter
    rect = np.abs(x)
    a_r = math.exp(-1 / (release * SR))
    env = lfilter([1 - a_r], [1, -a_r], rect)
    # A fast attack: the envelope never sits below a short max window of the signal.
    from scipy.ndimage import maximum_filter1d
    peak = maximum_filter1d(rect, size=max(1, int(attack * SR)))
    return np.maximum(env, peak * 0.9)


def compress(x, threshold_db=-18, ratio=3.0, attack=0.01, release=0.15, makeup_db=0.0):
    mono = x.mean(axis=0) if x.ndim == 2 else x
    env = envelope_follow(mono, attack, release)
    lvl = 20 * np.log10(np.maximum(env, 1e-9))
    over = np.maximum(0, lvl - threshold_db)
    gain_db = -over * (1 - 1 / ratio) + makeup_db
    return x * (10 ** (gain_db / 20))


def limiter(x, ceiling_db=-1.0, lookahead=0.005, release=0.08):
    from scipy.ndimage import maximum_filter1d, uniform_filter1d
    ceiling = undb(ceiling_db)
    peak = np.max(np.abs(x), axis=0)
    la = max(1, int(lookahead * SR))
    held = maximum_filter1d(peak, size=la * 2 + 1)
    gain = np.minimum(1.0, ceiling / np.maximum(held, 1e-9))
    # Smooth the gain (fast down, slower up) so it doesn't distort.
    from scipy.signal import lfilter
    a_r = math.exp(-1 / (release * SR))
    smooth = 1 - lfilter([1 - a_r], [1, -a_r], 1 - gain)
    smooth = np.minimum(smooth, uniform_filter1d(gain, size=la))
    y = x * smooth
    return np.clip(y, -ceiling, ceiling)


def loudness_lufs(x):
    """Integrated loudness, roughly per ITU-R BS.1770 (K-weighting, 400 ms gates)."""
    from scipy.signal import sosfilt
    st = x if x.ndim == 2 else np.stack([x, x])
    # K-weighting: a high shelf (+4 dB above 1.5 kHz) and a 38 Hz high-pass.
    from scipy.signal import iirfilter, tf2sos
    shelf = tf2sos(*iirfilter(1, 1500 / (SR / 2), btype="high", ftype="butter"))
    hp = sos("high", 38)
    k = sosfilt(hp, st, axis=-1)
    k = k + sosfilt(shelf, k, axis=-1) * (undb(4) - 1)
    block = int(0.4 * SR)
    hop = int(0.1 * SR)
    if k.shape[1] < block:
        return -70.0
    powers = []
    for i in range(0, k.shape[1] - block, hop):
        powers.append(np.mean(k[:, i:i + block] ** 2, axis=1).sum())
    powers = np.array(powers)
    lufs = -0.691 + 10 * np.log10(np.maximum(powers, 1e-12))
    gated = powers[lufs > -70]
    if not len(gated):
        return -70.0
    rel = -0.691 + 10 * np.log10(gated.mean()) - 10
    gated2 = powers[(lufs > -70) & (lufs > rel)]
    return float(-0.691 + 10 * np.log10(max(gated2.mean(), 1e-12)))


# ---------------------------------------------------------------- the sounds (all synthesised here)

def midi_hz(m):
    return 440.0 * 2 ** ((m - 69) / 12)


class Kit:
    """One beat's drum and 808 sounds, made fresh from a seed so each beat has its own kit."""

    def __init__(self, rng, mood, brightness):
        self.rng = rng
        r = rng.uniform
        self.kick_tune = r(46, 58)
        self.kick_click = r(0.4, 1.0)
        self.kick_decay = r(0.18, 0.32)
        self.snare_tone = r(170, 230)
        self.snare_snap = r(0.6, 1.0)
        self.clap_spread = r(0.008, 0.014)
        self.hat_bright = 7000 + 4000 * brightness + r(-500, 500)
        self.hat_decay = r(0.025, 0.05)
        self.drive_808 = r(1.6, 3.2) if mood in ("hype", "dark", "bouncy") else r(1.1, 2.0)
        self.decay_808 = r(1.2, 2.4)
        self.cache = {}

    def kick(self, vel=1.0):
        if "kick" not in self.cache:
            n = int(0.45 * SR)
            t = np.arange(n) / SR
            f = self.kick_tune + (170 - self.kick_tune) * np.exp(-t / 0.028)
            ph = 2 * np.pi * np.cumsum(f) / SR
            body = np.sin(ph) * np.exp(-t / self.kick_decay)
            click_n = int(0.006 * SR)
            click = np.zeros(n)
            click[:click_n] = self.rng.standard_normal(click_n) * np.linspace(1, 0, click_n)
            click = filt(click, "band", (1800, 7000)) * self.kick_click
            k = soft_clip(body * 1.4 + click * 0.5, 1.6)
            k[:32] *= np.linspace(0, 1, 32)
            self.cache["kick"] = k * 0.9
        return self.cache["kick"] * vel

    def snare(self, vel=1.0):
        if "snare" not in self.cache:
            n = int(0.35 * SR)
            t = np.arange(n) / SR
            tone = (np.sin(2 * np.pi * self.snare_tone * t) + 0.5 * np.sin(2 * np.pi * self.snare_tone * 1.62 * t)) * np.exp(-t / 0.05)
            noise = self.rng.standard_normal(n)
            noise = filt(noise, "band", (1500, 11000)) * np.exp(-t / (0.06 + 0.06 * self.snare_snap))
            s = soft_clip(tone * 0.6 + noise * 0.9, 1.3)
            self.cache["snare"] = s * 0.75
        return self.cache["snare"] * vel

    def clap(self, vel=1.0):
        if "clap" not in self.cache:
            n = int(0.4 * SR)
            t = np.arange(n) / SR
            noise = filt(self.rng.standard_normal(n), "band", (900, 6500))
            e = np.zeros(n)
            for i in range(4):
                start = int(i * self.clap_spread * SR)
                tail = 0.008 if i < 3 else 0.11
                e[start:] += np.exp(-(t[: n - start]) / tail) * (0.8 if i < 3 else 1.0)
            c = noise * e
            c = reverb(c, size=0.25, damp=0.5, mix=0.18, predelay=0.0).mean(axis=0)
            self.cache["clap"] = soft_clip(c * 1.2, 1.2) * 0.7
        return self.cache["clap"] * vel

    def hat(self, vel=1.0, open_=False):
        key = "ohat" if open_ else "hat"
        if key not in self.cache:
            dur = 0.32 if open_ else 0.09
            n = int(dur * SR)
            t = np.arange(n) / SR
            # Six square waves at the classic metallic ratios, plus noise.
            metal = np.zeros(n)
            for f in (205.3, 304.4, 369.6, 522.7, 540.0, 800.0):
                metal += np.sign(np.sin(2 * np.pi * f * 1.9 * t))
            mix = metal * 0.15 + self.rng.standard_normal(n) * 0.6
            mix = filt(mix, "high", self.hat_bright * 0.6, order=4)
            decay = 0.12 if open_ else self.hat_decay
            h = mix * np.exp(-t / decay)
            h[:16] *= np.linspace(0, 1, 16)
            self.cache[key] = h * (0.32 if open_ else 0.38)
        return self.cache[key] * vel

    def perc(self, vel=1.0):
        if "perc" not in self.cache:
            n = int(0.12 * SR)
            t = np.arange(n) / SR
            f = 900 * np.exp(-t / 0.02) + 420
            p = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.03)
            self.cache["perc"] = p * 0.35
        return self.cache["perc"] * vel

    def bass808(self, note, length, glide_to=None, glide_at=0.75, vel=1.0):
        """An 808: a sine with a pitch punch, saturated for harmonics so phones can hear it."""
        n = int(length * SR)
        if n <= 0:
            return np.zeros(1)
        t = np.arange(n) / SR
        f0 = midi_hz(note)
        f = np.full(n, f0)
        if glide_to is not None:
            g0 = int(glide_at * n)
            glide_n = max(1, int(min(0.09, length * 0.3) * SR))
            seg = np.linspace(0, 1, min(glide_n, n - g0)) if g0 < n else np.array([])
            f[g0:g0 + len(seg)] = f0 * (2 ** ((glide_to - note) / 12)) ** seg
            f[g0 + len(seg):] = midi_hz(glide_to)
        f = f * (1 + 0.25 * np.exp(-t / 0.008))
        ph = 2 * np.pi * np.cumsum(f) / SR
        amp = np.exp(-t / self.decay_808)
        tail = min(n, int(0.03 * SR))
        amp[-tail:] *= np.linspace(1, 0, tail)
        amp[:64] *= np.linspace(0, 1, 64)
        b = soft_clip(np.sin(ph) * amp * 1.1, self.drive_808)
        # Keep the harmonics a phone speaker can play, and nothing fizzy.
        b = filt(b, "low", 2200)
        return b * 0.95 * vel


def instrument_note(kind, note, length, vel, rng, brightness=0.5):
    """One note of a melodic instrument, as mono samples (with its tail)."""
    tail = {"bell": 1.6, "pluck": 0.9, "keys": 0.9, "pad": 1.2, "flute": 0.25, "strings": 0.6, "lead": 0.25, "choir": 0.8}[kind]
    n = int((length + tail) * SR)
    t = np.arange(n) / SR
    f = midi_hz(note)
    hold_n = int(length * SR)
    if kind == "bell":
        # FM bell: an inharmonic 1:3.5 pair with a decaying index, plus a sine an octave up.
        idx = 3.0 * np.exp(-t / 0.35) + 0.4
        mod = np.sin(2 * np.pi * f * 3.5 * t) * idx
        y = np.sin(2 * np.pi * f * t + mod) * np.exp(-t / 1.1)
        y += 0.25 * np.sin(2 * np.pi * f * 2 * t) * np.exp(-t / 0.5)
    elif kind == "pluck":
        # Karplus-Strong: a noise burst through a tuned, damped delay loop.
        from scipy.signal import lfilter
        p = max(2, int(round(SR / f)))
        burst = np.zeros(n)
        burst[:p] = rng.uniform(-1, 1, p)
        burst[:p] = filt(burst[:p], "low", 2000 + 5000 * brightness)
        a = np.zeros(p + 2)
        a[0] = 1.0
        a[p] = -0.497
        a[p + 1] = -0.497
        y = lfilter([1.0], a, burst)
        y *= np.exp(-t / 0.9)
    elif kind == "keys":
        # An electric-piano tine: FM 1:1 with a bright attack, and a little bark at 14:1.
        idx = 1.6 * np.exp(-t / 0.25) + 0.25
        y = np.sin(2 * np.pi * f * t + idx * np.sin(2 * np.pi * f * t))
        y += 0.08 * np.sin(2 * np.pi * f * 14 * t) * np.exp(-t / 0.02)
        y *= np.exp(-t / 1.4)
    elif kind in ("pad", "strings", "choir"):
        # Detuned saws through a lowpass; strings add vibrato, choir adds formants.
        voices = 5 if kind == "pad" else 3
        y = np.zeros(n)
        vib = 1 + (0.004 * np.sin(2 * np.pi * 5.2 * t) * np.minimum(1, t / 0.4) if kind != "pad" else 0)
        for v in range(voices):
            det = 1 + (v - (voices - 1) / 2) * (0.006 if kind == "pad" else 0.004)
            ph = np.cumsum(f * det * vib) / SR + rng.uniform()
            y += 2 * (ph % 1) - 1
        y /= voices
        cutoff = {"pad": 1200, "strings": 2600, "choir": 1800}[kind] * (0.7 + 0.6 * brightness)
        y = filt(y, "low", cutoff, order=2)
        if kind == "choir":
            y = filt(y, "band", (500, 900)) * 1.4 + filt(y, "band", (1000, 1300)) * 0.8 + y * 0.2
    elif kind in ("flute", "lead"):
        vib = 1 + 0.006 * np.sin(2 * np.pi * 5.5 * t) * np.minimum(1, t / 0.3)
        ph = 2 * np.pi * np.cumsum(f * vib) / SR
        if kind == "flute":
            y = np.sin(ph) + 0.18 * np.sin(2 * ph) + 0.06 * np.sin(3 * ph)
            y += filt(rng.standard_normal(n), "band", (f * 1.5, min(f * 6, 12000))) * 0.06
        else:
            y = sum(np.sin(k * ph) / k for k in range(1, 9))
            y = filt(y, "low", 3000 + 3000 * brightness)
    else:
        raise BeatError(f"unknown instrument {kind}")
    a = {"bell": 0.002, "pluck": 0.001, "keys": 0.002, "pad": 0.35, "strings": 0.12, "choir": 0.2, "flute": 0.04, "lead": 0.01}[kind]
    rel = {"bell": 0.9, "pluck": 0.5, "keys": 0.4, "pad": 0.9, "strings": 0.4, "choir": 0.6, "flute": 0.12, "lead": 0.1}[kind]
    e = env_adsr(n, a, 0.3, 1.0, rel, sustain_n=hold_n)
    return y * e * vel


# ---------------------------------------------------------------- MIDI (a small writer, no libraries)

def write_midi(path, bpm, tracks):
    """tracks: [(name, channel, [(start_beat, length_beats, note, velocity 1-127)])]."""
    tpq = 480

    def vlq(v):
        out = [v & 0x7F]
        v >>= 7
        while v:
            out.insert(0, (v & 0x7F) | 0x80)
            v >>= 7
        return bytes(out)

    chunks = []
    tempo = int(60_000_000 / bpm)
    head = b"\x00\xff\x51\x03" + tempo.to_bytes(3, "big") + b"\x00\xff\x58\x04\x04\x02\x18\x08"
    chunks.append(head + b"\x00\xff\x2f\x00")
    for name, ch, notes in tracks:
        events = []
        for start, length, note, vel in notes:
            on = int(round(start * tpq))
            off = int(round((start + max(length, 0.05)) * tpq))
            events.append((on, 1, bytes([0x90 | ch, note & 0x7F, max(1, min(127, int(vel)))])))
            events.append((off, 0, bytes([0x80 | ch, note & 0x7F, 0])))
        events.sort(key=lambda e: (e[0], e[1]))
        data = b"\x00\xff\x03" + vlq(len(name.encode())) + name.encode()
        last = 0
        for tick, _, msg in events:
            data += vlq(tick - last) + msg
            last = tick
        chunks.append(data + b"\x00\xff\x2f\x00")
    with open(path, "wb") as f:
        f.write(b"MThd" + (6).to_bytes(4, "big") + (1).to_bytes(2, "big") + len(chunks).to_bytes(2, "big") + tpq.to_bytes(2, "big"))
        for c in chunks:
            f.write(b"MTrk" + len(c).to_bytes(4, "big") + c)


# ---------------------------------------------------------------- 1. listening to the reference

def key_name(root, mode):
    return f"{NOTE_NAMES[root % 12]} {mode}"


def parse_key(text):
    """'F# minor', 'Bbm', 'c major' -> (root 0-11, 'minor' | 'major'), or None."""
    s = str(text or "").strip().replace("♯", "#").replace("♭", "b")
    if not s:
        return None
    name = s[0].upper() + (s[1] if len(s) > 1 and s[1] in "#b" else "")
    rest = s[len(name):].strip().lower()
    name = FLAT_TO_SHARP.get(name, name)
    if name not in NOTE_NAMES:
        return None
    return NOTE_NAMES.index(name), ("major" if rest.startswith("maj") else "minor")


def detect_key(chroma):
    """Krumhansl-Schmuckler key finding on a 12-bin chroma profile."""
    major = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
    minor = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
    best = (-2, 0, "minor")
    for r in range(12):
        prof = np.roll(chroma, -r)
        for mode, tmpl in (("major", major), ("minor", minor)):
            c = np.corrcoef(prof, tmpl)[0, 1]
            if c > best[0]:
                best = (c, r, mode)
    return best[1], best[2], float(best[0])


def load_mono(path, sr=SR, offset=0.0, duration=None):
    import librosa
    y, _ = librosa.load(path, sr=sr, mono=True, offset=offset, duration=duration)
    return y.astype(np.float32)


def comb_tempo(y, sr, lo=70.0, hi=180.0):
    import librosa
    y = librosa.resample(np.asarray(y[: sr * 90], dtype=np.float32), orig_sr=sr, target_sr=22050)
    hop, fps = 256, 22050 / 256
    env = librosa.onset.onset_strength(y=y, sr=22050, hop_length=hop)
    low = librosa.onset.onset_strength(y=y, sr=22050, hop_length=hop, fmax=250, n_mels=24)
    e = env / (env.max() + 1e-9) + low / (low.max() + 1e-9)
    e = np.maximum(e - np.convolve(e, np.ones(32) / 32, mode="same"), 0)
    best = (-1.0, 120.0)
    for bpm in np.arange(lo, hi, 0.25):
        period = 60 / bpm * fps
        idx = np.arange(int((len(e) - 1 - period) / period)) * period
        if len(idx) < 8:
            continue
        score = max(float(e[np.round(idx + ph).astype(int)].mean()) for ph in np.arange(0, period, 1.0))
        if score > best[0]:
            best = (score, float(bpm))
    return best[1]


def listen(path, stems=None, max_seconds=240):
    """Everything the beat maker needs to know about the reference, as plain numbers."""
    import librosa
    say("[librosa] listening to the reference: tempo, key, drums, 808 and melody")
    mix = load_mono(path, duration=max_seconds)
    if len(mix) < SR * 8:
        raise BeatError("the song clip is shorter than 8 seconds; record or share at least 20 seconds of it")
    drums = load_mono(stems["drums"], duration=max_seconds) if stems and "drums" in stems else mix
    bass = load_mono(stems["bass"], duration=max_seconds) if stems and "bass" in stems else filt(mix, "low", 160, 4).astype(np.float32)
    other = load_mono(stems["other"], duration=max_seconds) if stems and "other" in stems else filt(mix, "band", (250, 5000), 2).astype(np.float32)
    sr = SR

    # Tempo: a comb over the drum onsets (all of them, plus the kick and 808 band):
    # every tempo from 70 to 180 BPM is tried at every phase, and the one whose
    # pulses land on the most hits wins. Busy trap hats fool ordinary beat trackers.
    tempo = comb_tempo(drums if stems else mix, sr)
    onset_env = librosa.onset.onset_strength(y=drums, sr=sr, hop_length=512)
    _, beat_frames = librosa.beat.beat_track(onset_envelope=onset_env, sr=sr, hop_length=512, bpm=tempo)
    beats = librosa.frames_to_time(beat_frames, sr=sr, hop_length=512)
    if len(beats) < 8:
        raise BeatError("couldn't hear a steady beat in the clip; try a part of the song with drums playing")

    # Drum hits by band: kicks low, snares and claps in the middle with noise, hats on top.
    hop = 256
    S = np.abs(librosa.stft(drums, n_fft=2048, hop_length=hop))
    freqs = librosa.fft_frequencies(sr=sr, n_fft=2048)
    bands = {"kick": (30, 150), "snare": (1500, 5000), "hat": (7000, 16000)}
    hits = {}
    for name, (lo, hi) in bands.items():
        sel = (freqs >= lo) & (freqs < hi)
        e = S[sel].sum(axis=0)
        flux = np.maximum(0, np.diff(e, prepend=e[0]))
        flux = flux / (flux.max() + 1e-9)
        peaks = librosa.util.peak_pick(flux, pre_max=3, post_max=3, pre_avg=8, post_avg=8, delta=0.12 if name != "hat" else 0.08, wait=4)
        hits[name] = librosa.frames_to_time(peaks, sr=sr, hop_length=hop)

    # The grid: the tracker's beats, split into 16ths; bars start where kicks line up best.
    bpm = tempo
    beat_len = 60.0 / bpm
    # Beats are usually counted between 100 and 165 BPM (trap around 130-160, with the
    # snare on beat 3); a tracker often hears half or double that.
    half_time = False
    while bpm < 100 and bpm * 2 <= 165:
        bpm, beat_len, half_time = bpm * 2, beat_len / 2, True
    if bpm > 165:
        bpm, beat_len = bpm / 2, beat_len * 2
    # Lock the grid: fine-tune the tempo and find where the 16th notes fall, from how
    # tightly all the hits line up (circular coherence), so long songs don't drift off it.
    every = np.sort(np.concatenate([hits["kick"], hits["snare"], hits["hat"]]))
    best = (-1.0, bpm, 0.0)
    for cand in np.arange(bpm - 1.0, bpm + 1.0001, 0.02):
        stp = 60.0 / cand / 4
        z = np.exp(2j * np.pi * every / stp).mean() if len(every) else 0
        if abs(z) > best[0]:
            best = (abs(z), float(cand), float(np.angle(z)))
    bpm = best[1]
    beat_len = 60.0 / bpm
    step = beat_len / 4
    t0 = (best[2] / (2 * np.pi)) * step % step

    def steps_of(times):
        idx = np.round((np.asarray(times) - t0) / step).astype(int)
        err = np.abs((np.asarray(times) - t0) / step - idx)
        return idx[(idx >= 0) & (err < 0.3)]

    bars = max(1.0, (len(mix) / sr) / (beat_len * 4))
    raw = {name: np.bincount(steps_of(hits[name]) % 16, minlength=16).astype(float) / bars for name in bands}
    # Where bar 1 starts, and the feel: the kick leads the bar, and the snare is on
    # beat 3 (half-time trap) or on 2 and 4 (a backbeat). Hats can't decide it.
    best = (-1e9, 0, "halftime")
    for phase in range(16):
        K = np.roll(raw["kick"], -phase)
        S = np.roll(raw["snare"], -phase)
        for feel_try, snare_score in (("halftime", S[8]), ("backbeat", (S[4] + S[12]) / 2)):
            score = K[0] + 1.2 * snare_score - 0.6 * S[0] - 0.3 * K[8 if feel_try == "halftime" else 4]
            if score > best[0]:
                best = (score, phase, feel_try)
    best_phase, feel = best[1], best[2]
    patterns = {name: np.roll(raw[name], -best_phase).round(2).tolist() for name in bands}
    hat_times = np.asarray(hits["hat"])
    if len(hat_times) > 4:
        gaps = np.diff(hat_times)
        roll_rate = float(np.mean(gaps < step * 0.75))
        hat_density = float(min(1.0, len(hat_times) / max(1, (len(mix) / sr) / step)))
    else:
        roll_rate, hat_density = 0.0, 0.0
    # Swing: how late the off 16ths land, as a share of a 16th.
    offs = [((t - t0) / step) % 2 for t in hat_times]
    late = [o - 1 for o in offs if 0.6 < o < 1.6]
    swing = float(np.clip(np.median(late) if late else 0.0, 0, 0.4))

    # Key and chords from the bass and the melody together.
    harm = bass * 0.6 + other
    chroma = librosa.feature.chroma_cqt(y=librosa.resample(harm, orig_sr=sr, target_sr=22050), sr=22050, hop_length=1024)
    root, mode, conf = detect_key(chroma.mean(axis=1))

    # The 808: its notes over time (pYIN on the bass stem), and how often it slides.
    b22 = librosa.resample(bass, orig_sr=sr, target_sr=11025)
    f0, voiced, _ = librosa.pyin(b22, fmin=28, fmax=200, sr=11025, frame_length=1024, hop_length=256)
    midi = librosa.hz_to_midi(f0)
    v = voiced & np.isfinite(midi)
    bass_notes = midi[v]
    glide = 0.0
    if v.sum() > 20:
        dm = np.abs(np.diff(midi[v]))
        glide = float(np.mean((dm > 0.3) & (dm < 1.2)))  # smooth movement between frames, not jumps
    bass_range = (float(np.percentile(bass_notes, 10)), float(np.percentile(bass_notes, 90))) if len(bass_notes) > 10 else (28.0, 40.0)
    bass_rms = librosa.feature.rms(y=bass, hop_length=512)[0]
    sustain = float(np.mean(bass_rms > bass_rms.max() * 0.25)) if bass_rms.max() > 0 else 0.0

    # The melody: how high it sits, how busy it is, and its interval shape (to stay away from).
    o22 = librosa.resample(other, orig_sr=sr, target_sr=22050)
    mf0, mvoiced, _ = librosa.pyin(o22[: 22050 * 60], fmin=150, fmax=1600, sr=22050, frame_length=2048, hop_length=512)
    mm = librosa.hz_to_midi(mf0)
    mv = mvoiced & np.isfinite(mm)
    mel = np.round(mm[mv]).astype(int) if mv.sum() else np.array([], dtype=int)
    changes = mel[np.r_[True, np.diff(mel) != 0]] if len(mel) else mel
    melody_notes_per_bar = float(len(changes) / max(1.0, (min(len(o22), 22050 * 60) / 22050) / (beat_len * 4)))
    melody_register = float(np.median(mel)) if len(mel) else 72.0
    melody_intervals = np.diff(changes).tolist() if len(changes) > 1 else []
    onset_m = librosa.onset.onset_strength(y=o22, sr=22050)
    sustained = float(np.mean(mv)) if len(mv) else 0.5

    # Brightness, loudness and energy over time (where the drop and the quiet parts are).
    cent = float(np.median(librosa.feature.spectral_centroid(y=mix[: sr * 60], sr=sr)))
    brightness = float(np.clip((cent - 1200) / 2800, 0, 1))
    bar_len = beat_len * 4
    rms = librosa.feature.rms(y=mix, hop_length=512)[0]
    bar_frames = max(1, int(bar_len * sr / 512))
    per_bar = [float(rms[i:i + bar_frames].mean()) for i in range(0, len(rms), bar_frames)]
    loud = loudness_lufs(np.stack([mix, mix]))
    dyn = float(np.std(per_bar) / (np.mean(per_bar) + 1e-9)) if per_bar else 0.0
    energy = float(np.clip((loud + 20) / 12, 0, 1))
    return {
        "seconds_heard": round(len(mix) / sr, 1),
        "bpm": round(bpm, 1), "half_time_count": half_time, "feel": feel,
        "key": key_name(root, mode), "key_root": root, "key_mode": mode, "key_confidence": round(conf, 2),
        "drums": {"per_bar": patterns, "hat_density": round(hat_density, 2), "hat_rolls": round(roll_rate, 2), "swing": round(swing, 2)},
        "bass808": {"range": [round(bass_range[0]), round(bass_range[1])], "glide": round(glide, 2), "sustain": round(sustain, 2)},
        "melody": {"notes_per_bar": round(melody_notes_per_bar, 1), "register": round(melody_register), "sustained": round(sustained, 2),
                   "intervals": melody_intervals[:400]},
        "brightness": round(brightness, 2), "loudness_lufs": round(loud, 1), "energy": round(energy, 2), "dynamics": round(dyn, 2),
        "bar_energy": [round(x, 4) for x in per_bar[:200]],
    }


def describe_heard(h):
    """What was heard, in words for someone who doesn't use music terms."""
    d = h["drums"]
    lines = []
    tempo_word = "slow and heavy" if h["bpm"] < 120 else "mid-tempo" if h["bpm"] < 135 else "fast, trap-tempo"
    lines.append(f"Tempo: about {round(h['bpm'])} BPM ({tempo_word}){', with the snare on the 3, the half-time trap bounce' if h['feel'] == 'halftime' else ', with the snare on 2 and 4'}.")
    lines.append(f"Key: {h['key']}{' (a dark, moody key)' if h['key_mode'] == 'minor' else ' (a brighter, happier key)'}" + (", though the key was hard to hear" if h["key_confidence"] < 0.5 else "") + ".")
    hats = "busy, rolling hi-hats" if d["hat_density"] > 0.55 or d["hat_rolls"] > 0.25 else "steady hi-hats" if d["hat_density"] > 0.25 else "sparse hi-hats"
    lines.append(f"Drums: {hats}{' with fast rolls' if d['hat_rolls'] > 0.2 else ''}{', with a swing to them' if d['swing'] > 0.12 else ''}.")
    b = h["bass808"]
    lines.append("808: " + ("long, sliding 808s" if b["glide"] > 0.15 and b["sustain"] > 0.4 else "long, booming 808s" if b["sustain"] > 0.4 else "short, punchy 808 hits") + ".")
    m = h["melody"]
    busy = "a busy melody" if m["notes_per_bar"] > 8 else "a simple, repeating melody" if m["notes_per_bar"] > 3 else "a sparse melody with lots of space"
    lines.append(f"Melody: {busy}, {'up high' if m['register'] > 76 else 'in the middle' if m['register'] > 64 else 'low'}{', held notes' if m['sustained'] > 0.55 else ''}.")
    lines.append(f"Overall: {'bright' if h['brightness'] > 0.55 else 'warm and dark' if h['brightness'] < 0.35 else 'balanced'}, {'loud and hard-hitting' if h['energy'] > 0.6 else 'laid back'}.")
    return lines


# ---------------------------------------------------------------- 2. writing the beat

def chord_notes(root, scale, degree, octave_base, size=3):
    """The chord on a scale degree, as MIDI notes stacked in thirds from octave_base."""
    notes = []
    for k in range(size):
        d = degree + 2 * k
        notes.append(octave_base + root + scale[d % 7] + 12 * (d // 7))
    return notes


def ngram_overlap(a, b, n=4):
    if len(a) < n or len(b) < n:
        return 0.0
    A = {tuple(a[i:i + n]) for i in range(len(a) - n + 1)}
    B = {tuple(b[i:i + n]) for i in range(len(b) - n + 1)}
    return len(A & B) / max(1, len(A))


class Plan:
    """Everything one beat needs, decided before a sound is made (and saved as JSON)."""


def settings_from(heard, spec, rng):
    """The knobs for one beat: from what was heard, then the user's own words on top."""
    h = heard or {}
    mood = str(spec.get("mood") or "").strip().lower()
    words = (mood + " " + str(spec.get("vibe") or "")).lower()
    if mood not in MOODS:
        found = [m for m in MOODS if m in words]
        if found:
            mood = found[0]
        elif h:
            if h.get("key_mode") == "major":
                mood = "bouncy" if h.get("energy", 0.5) > 0.5 else "chill"
            else:
                mood = "dark" if h.get("brightness", 0.5) < 0.45 else ("hype" if h.get("energy", 0.5) > 0.6 else "sad")
        else:
            mood = "dark"
    key = parse_key(spec.get("key")) or ((h["key_root"], h["key_mode"]) if h else (rng.integers(0, 12), "minor"))
    bpm = float(spec.get("bpm") or (h.get("bpm") if h else 0) or rng.choice([130, 136, 140, 145, 150]))
    bpm = float(np.clip(bpm, 60, 190))
    d = h.get("drums", {}) if h else {}
    hats = str(spec.get("hats") or "").lower()
    hat_density = {"sparse": 0.25, "normal": 0.5, "busy": 0.85}.get(hats, d.get("hat_density", 0.55 if mood in ("hype", "bouncy", "dark") else 0.4))
    roll_rate = d.get("hat_rolls", 0.2) if hats != "sparse" else 0.05
    if hats == "busy":
        roll_rate = max(roll_rate, 0.35)
    bounce = spec.get("bounce")
    bounce = float(bounce) if bounce is not None else float(np.clip(0.4 + (d.get("swing", 0.05) * 2) + (0.2 if mood == "bouncy" else 0), 0, 1))
    energy = spec.get("energy")
    energy = float(energy) if energy is not None else float(h.get("energy", 0.65) if h else 0.65)
    inst = str(spec.get("instrument") or "").lower()
    prefs = MOODS[mood][0]
    m = h.get("melody", {}) if h else {}
    if inst not in INSTRUMENTS:
        inst = None
    return {
        "mood": mood, "root": int(key[0]), "mode": key[1], "bpm": round(bpm, 1),
        "feel": spec.get("feel") or (h.get("feel") if h else "halftime"),
        "hat_density": float(np.clip(hat_density, 0.1, 1)), "roll_rate": float(np.clip(roll_rate, 0, 0.6)),
        "bounce": float(np.clip(bounce, 0, 1)), "energy": float(np.clip(energy, 0, 1)),
        "instrument": inst, "instrument_prefs": prefs,
        "melody_density": float(np.clip(m.get("notes_per_bar", 5.0), 2.5, 9)),
        "melody_register": int(np.clip(m.get("register", 74), 62, 84)),
        "brightness": float(h.get("brightness", MOODS[mood][2]) if h else MOODS[mood][2]),
        "glide": float(h.get("bass808", {}).get("glide", 0.2)) if h else 0.25,
        "swing": float(np.clip(d.get("swing", MOODS[mood][3]) * 0.6 + MOODS[mood][3] * 0.4, 0, 0.3)),
        "ref_intervals": m.get("intervals", []),
        "ref_kick": d.get("per_bar", {}).get("kick", []),
    }


def arrange(bars_total, rng):
    """Song sections that fill the length, so long beats change instead of just looping."""
    plan = [("intro", 4)]
    body = ["hook", "verse", "hook", "verse", "bridge"]
    i = 0
    used = 4 + 4  # intro and outro
    while True:
        name = body[i % len(body)]
        length = 16 if name == "verse" else 8
        if used + length > bars_total:
            break
        plan.append((name, length))
        used += length
        i += 1
    # End on the strongest part, and spend what's left on one more verse before it.
    if plan[-1][0] != "hook":
        plan.append(("hook", 8))
        used += 8
    left = bars_total - used
    if left >= 4:
        plan.insert(len(plan) - 1, ("verse", left - left % 4))
    plan.append(("outro", 4))
    # Number repeats so each one can be varied (verse 2 isn't verse 1).
    counts, out = {}, []
    for name, length in plan:
        counts[name] = counts.get(name, 0) + 1
        out.append({"name": name, "bars": length, "n": counts[name]})
    return out


def melody_rhythm(rng, density, bounce):
    """Onsets in one bar of 16 steps: trap melodies lean on 0, 3, 6, 8, 10, 12, 14 (the 3-3-2 pulse)."""
    weights = np.array([1.0, 0.15, 0.35, 0.7, 0.3, 0.2, 0.75, 0.25, 0.85, 0.2, 0.6, 0.3, 0.65, 0.2, 0.55, 0.3])
    if bounce > 0.6:
        weights[[3, 6, 11, 14]] += 0.35
    count = int(np.clip(round(density + rng.normal(0, 0.8)), 2, 10))
    p = weights / weights.sum()
    steps = sorted(set([0] + list(rng.choice(16, size=count - 1, replace=False, p=p))))
    return steps


def write_melody(rng, st, scale, prog, register):
    """A 4-bar motif in call-and-response form (A, A', A, B), chord tones on the strong steps."""
    root = st["root"]
    base = register - ((register - root) % 12)  # the key's root nearest below the register

    def pitch_for(step, chord_deg, prev, strong):
        tones = chord_notes(root, scale, chord_deg, base, 3) + chord_notes(root, scale, chord_deg, base + 12, 2)
        cands = tones if strong else [base + scale[i % 7] + 12 * (i // 7) for i in range(-3, 12)]
        cands = [c for c in cands if register - 9 <= c <= register + 9] or tones
        if prev is None:
            return int(min(cands, key=lambda c: abs(c - register)))
        # Small steps are singable; leaps now and then keep it interesting.
        w = np.array([math.exp(-abs(c - prev) / (2.5 if rng.random() > 0.2 else 6)) for c in cands])
        w[[i for i, c in enumerate(cands) if c == prev]] *= 0.35
        return int(rng.choice(cands, p=w / w.sum()))

    rhythm_a = melody_rhythm(rng, st["melody_density"], st["bounce"])
    rhythm_b = melody_rhythm(rng, st["melody_density"] * 0.8, st["bounce"])
    notes = []  # (step in 4 bars, length in steps, midi, velocity)
    prev = None
    first_pitches = None
    for bar in range(4):
        rhythm = rhythm_b if bar == 3 else rhythm_a
        bar_pitches = []
        for i, s in enumerate(rhythm):
            strong = s in (0, 8) or (s in (6, 12) and rng.random() > 0.5)
            if bar in (1, 2) and first_pitches and i < len(first_pitches) and (bar == 2 or i < len(first_pitches) - 2):
                p = first_pitches[i]  # the repeat that makes it catchy
                # Bar 2 answers bar 1: its ending moves to fit the new chord.
                tones = chord_notes(root, scale, prog[bar], base, 3)
                if strong and all((p - t) % 12 for t in tones):
                    p = min(tones + [t + 12 for t in tones], key=lambda t: abs(t - p))
            else:
                p = pitch_for(s, prog[bar], prev, strong)
            nxt = rhythm[i + 1] if i + 1 < len(rhythm) else 16
            length = max(1, min(nxt - s, 6 if st["mood"] != "chill" else 8))
            if rng.random() < 0.25:
                length = max(1, length // 2)  # some short, plucked notes for bounce
            vel = 100 if s in (0, 8) else 82 + int(rng.integers(-8, 8))
            notes.append((bar * 16 + s, length, int(p), vel))
            bar_pitches.append(int(p))
            prev = p
        if bar == 0:
            first_pitches = bar_pitches
    # The last note of the loop resolves to a chord tone of the first chord, for a clean loop.
    if notes:
        s, l, p, v = notes[-1]
        tones = chord_notes(root, scale, prog[0], base, 3)
        notes[-1] = (s, l, int(min(tones + [t + 12 for t in tones], key=lambda t: abs(t - p))), v)
    return notes


def kick_pattern(rng, st, variant=0):
    """Two bars of trap kicks (32 steps). The first hit of each bar is always there."""
    w = {3: 0.2, 6: 0.3, 7: 0.3, 10: 0.5, 11: 0.35, 13: 0.15, 14: 0.35, 15: 0.15}
    if st["feel"] == "backbeat":
        w = {2: 0.2, 7: 0.35, 8: 0.6, 10: 0.45, 11: 0.2, 14: 0.25}
    density = 0.8 + st["energy"] * 0.6 + st["bounce"] * 0.4
    out = []
    for bar in range(2):
        out.append(bar * 16)
        for s, p in w.items():
            if rng.random() < p * density * (1.15 if bar == 1 else 1):
                out.append(bar * 16 + s)
    # Keep the snare hit clear: no kick right on it in half-time.
    snare_steps = (8, 24) if st["feel"] == "halftime" else (4, 12, 20, 28)
    out = sorted(set(s for s in out if s not in snare_steps))
    return out


def hat_pattern(rng, st, bar_in_phrase, section):
    """One bar of hats as (step position in 16ths, can be fractional for rolls, velocity, open)."""
    dens = st["hat_density"] * (0.75 if section == "verse" and bar_in_phrase % 2 == 0 else 1.0)
    base = 1 if dens > 0.6 else 2  # 16ths or 8ths
    hits = [(float(s), 0.9 if s % 4 == 0 else 0.7 if s % 2 == 0 else 0.55, False) for s in range(0, 16, base)]
    # Rolls: triplets and 32nds into the next beat, more at the end of phrases.
    roll_chance = st["roll_rate"] * (1.8 if bar_in_phrase % 4 == 3 else 1.0)
    for beat_start in (4, 12, 14):
        if rng.random() < roll_chance:
            kind = rng.choice(["triplet", "32nd", "triplet16"])
            span = 2.0 if beat_start != 14 else 2.0
            div = {"triplet": 3, "32nd": 4, "triplet16": 6}[kind]
            hits = [h for h in hits if not (beat_start <= h[0] < beat_start + span)]
            for k in range(int(span * div / 2)):
                pos = beat_start + k * (2 / div)
                hits.append((pos, 0.45 + 0.4 * k / max(1, span * div / 2), False))
    if rng.random() < 0.3 + st["energy"] * 0.2:
        hits = [h for h in hits if h[0] != 14.0] + [(14.0, 0.6, True)]
    return sorted(hits)


def bass_line(rng, st, scale, prog, kicks):
    """808 notes on the kicks: the chord's root, with octave jumps and slides like trap 808s."""
    root = st["root"]
    low = 24 + ((root - 24) % 12)
    if low < 28:
        low += 12  # 808 roots between E1 and D#2 keep their weight on small speakers
    notes = []
    starts = kicks + [s + 32 for s in kicks]  # 4 bars from the 2-bar pattern
    starts = sorted(starts)
    for i, s in enumerate(starts):
        bar = s // 16
        deg = prog[bar % 4]
        n = low + scale[deg % 7]
        if n > low + 9:
            n -= 12
        nxt = starts[i + 1] if i + 1 < len(starts) else 64
        length = nxt - s
        glide_to = None
        if rng.random() < 0.12 + st["glide"] * 0.6 and length >= 3:
            glide_to = n + int(rng.choice([12, 7, -5, 5, 2])) if rng.random() < 0.6 else None
            if glide_to is None and i + 1 < len(starts):
                nb = starts[i + 1] // 16
                glide_to = low + scale[prog[nb % 4] % 7]
        notes.append({"step": int(s), "len": int(length), "note": int(n), "glide": None if glide_to is None else int(glide_to)})
    return notes


def compose(st, rng):
    scale = HARMONIC_MINOR if st["mode"] == "minor" and st["mood"] in ("dark", "eerie") and rng.random() < 0.5 else (MINOR if st["mode"] == "minor" else MAJOR)
    progs = MOODS[st["mood"]][1]
    prog = list(progs[int(rng.integers(0, len(progs)))])
    alt = list(progs[int(rng.integers(0, len(progs)))])
    if alt == prog:
        alt = prog[2:] + prog[:2]
    # Major keys use the same shapes from the major scale's own degrees.
    ref = st["ref_intervals"]
    for attempt in range(8):
        mel = write_melody(rng, st, scale, prog, st["melody_register"])
        ints = np.diff([n[2] for n in mel]).tolist()
        overlap = ngram_overlap(ints, ref, 4)
        if overlap < 0.3:
            break
    mel_b = write_melody(rng, st, scale, alt, st["melody_register"] + int(rng.choice([-3, 0, 4])))
    kicks_a = kick_pattern(rng, st)
    kicks_b = kick_pattern(rng, st)
    if st["ref_kick"]:
        ref_set = {i for i, v in enumerate(st["ref_kick"]) if v > 0.5}
        mine = {s % 16 for s in kicks_a if s < 16}
        if ref_set and mine == ref_set:
            kicks_a = sorted(set(kicks_a) ^ {10, 14})  # same first-bar kicks as the song: change two
    return {
        "scale": scale, "prog": prog, "prog_b": alt,
        "melody": mel, "melody_b": mel_b, "melody_overlap": round(overlap, 2),
        "kicks": kicks_a, "kicks_b": kicks_b,
        "bass": bass_line(rng, st, scale, prog, kicks_a), "bass_b": bass_line(rng, st, scale, alt, kicks_b),
    }


# ---------------------------------------------------------------- 3. playing it

def render(st, comp, sections, rng, instrument):
    bar_s = 240.0 / st["bpm"]
    step_s = bar_s / 16
    total_bars = sum(s["bars"] for s in sections)
    n = int((total_bars * bar_s + 4.0) * SR)
    buses = {k: np.zeros((2, n), dtype=np.float32) for k in ("kick", "snare", "hats", "perc", "808", "melody", "double", "pad", "fx")}
    kit = Kit(rng, st["mood"], st["brightness"])
    scale, root = comp["scale"], st["root"]
    swing = st["swing"] * (0.5 + st["bounce"])
    note_cache = {}
    midi = {"melody": [], "808": [], "drums": [], "pad": []}

    def t_of(step, swing_it=True):
        s = step
        if swing_it and int(math.floor(s)) % 2 == 1 and abs(s - round(s)) < 1e-6:
            s += swing
        return s * step_s

    def inst(kind, note, steps, vel):
        key = (kind, note, round(steps * 2) / 2, vel // 8)
        if key not in note_cache:
            note_cache[key] = instrument_note(kind, note, max(0.08, steps * step_s * 0.95), vel / 127, rng, st["brightness"])
        return note_cache[key]

    double_kind = {"bell": "pluck", "pluck": "bell", "keys": "pad", "flute": "strings", "lead": "pluck", "strings": "bell", "pad": "bell", "choir": "bell"}[instrument]
    pad_kind = "choir" if instrument == "choir" else ("strings" if st["mood"] in ("triumphant", "hype") else "pad")
    bar0 = 0
    for si, sec in enumerate(sections):
        name, bars = sec["name"], sec["bars"]
        nxt = sections[si + 1]["name"] if si + 1 < len(sections) else None
        use_b = name == "bridge"
        prog = comp["prog_b"] if use_b else comp["prog"]
        mel = comp["melody_b"] if use_b else comp["melody"]
        bass = comp["bass_b"] if use_b else comp["bass"]
        kicks = comp["kicks_b"] if (name == "verse" and sec["n"] % 2 == 0) or use_b else comp["kicks"]
        for b in range(bars):
            g = bar0 + b
            start = g * bar_s
            phrase_bar = b % 4
            last_half_before_hook = (b == bars - 1) and nxt == "hook"
            drums_on = name in ("hook", "verse") or (name == "bridge" and b >= 4)
            if name == "intro" and b == bars - 1:
                # The intro's last bar: a hat roll and a riser into the hook.
                for k in range(8):
                    place(buses["hats"], kit.hat(0.3 + 0.08 * k), int((start + (8 + k) * step_s) * SR))
            # Chords on the pad, held for the bar.
            deg = prog[phrase_bar]
            voicing = chord_notes(root, scale, deg, 48 + ((root - 48) % 12) - (12 if root > 6 else 0), 4)
            for v in voicing:
                place(buses["pad"], pan_stereo(inst(pad_kind, v, 16, 70), float(rng.uniform(-0.4, 0.4))), int(start * SR))
                midi["pad"].append((g * 4, 4, v, 70))
            # Melody: the motif bar by bar. Verses thin it out to leave room; the intro plays it filtered.
            play_mel = name in ("hook", "intro", "bridge", "outro") or (name == "verse" and (b // 4) % 2 == 1)
            if play_mel:
                for s, length, note, vel in mel:
                    if s // 16 != phrase_bar:
                        continue
                    if name == "verse" and rng.random() < 0.35:
                        continue
                    t = start + t_of(s % 16)
                    bus = "fx" if name in ("intro", "outro") else "melody"
                    place(buses[bus], pan_stereo(inst(instrument, note, length, vel), 0.0), int(t * SR))
                    if name == "hook" and sec["n"] >= 1:
                        place(buses["double"], pan_stereo(inst(double_kind, note + 12, length, int(vel * 0.8)), float(rng.choice([-0.5, 0.5]))), int((t + 0.012) * SR))
                    midi["melody"].append((g * 4 + (s % 16) / 4, length / 4, note, vel))
            if not drums_on:
                bar0 += 0  # keep going: pad and melody only
                continue
            # Kicks and 808s (the 2-bar kick pattern, 4-bar 808 line).
            for s in kicks:
                if s // 16 != b % 2:
                    continue
                st16 = s % 16
                if last_half_before_hook and st16 >= 8:
                    continue  # the drop: everything but the snare stops before the hook
                place(buses["kick"], kit.kick(0.95 if st16 == 0 else 0.85), int((start + t_of(st16, False)) * SR))
                midi["drums"].append((g * 4 + st16 / 4, 0.25, 36, 110))
            for note in bass:
                if note["step"] // 16 != phrase_bar:
                    continue
                st16 = note["step"] % 16
                if last_half_before_hook and st16 >= 8:
                    continue
                if name == "bridge" and b < 4:
                    continue
                length_s = note["len"] * step_s
                if last_half_before_hook:
                    length_s = min(length_s, (8 - st16) * step_s)
                sound = kit.bass808(note["note"], length_s, note["glide"], 0.7)
                place(buses["808"], sound, int((start + t_of(st16, False)) * SR))
                midi["808"].append((g * 4 + st16 / 4, note["len"] / 4, note["note"], 110))
            # Snare and clap: beat 3 in half-time, 2 and 4 in a backbeat.
            for s in ((8,) if st["feel"] == "halftime" else (4, 12)):
                t = start + s * step_s
                place(buses["snare"], kit.clap(1.0), int(t * SR))
                place(buses["snare"], kit.snare(0.55), int(t * SR))
                midi["drums"].append((g * 4 + s / 4, 0.25, 39, 115))
            if last_half_before_hook and st["energy"] > 0.45:
                for k, s in enumerate((12, 13, 14, 15)):
                    place(buses["snare"], kit.snare(0.35 + 0.15 * k), int((start + s * step_s) * SR))
            # Hats.
            for pos, vel, open_ in hat_pattern(rng, st, b, name):
                jitter = rng.normal(0, 0.0015)
                t = start + t_of(pos) + jitter
                place(buses["hats"], pan_stereo(kit.hat(vel * (0.9 + rng.uniform(-0.1, 0.1)), open_), 0.15), int(max(0, t) * SR))
                midi["drums"].append((g * 4 + pos / 4, 0.1, 46 if open_ else 42, int(vel * 110)))
            if st["energy"] > 0.55 and name == "hook" and rng.random() < 0.5:
                for s in (3, 11):
                    place(buses["perc"], pan_stereo(kit.perc(0.6), -0.35), int((start + t_of(s)) * SR))
        bar0 += bars
    # A riser (filtered noise swell) into each hook.
    starts = np.cumsum([0] + [s["bars"] for s in sections])
    for si, sec in enumerate(sections):
        if sec["name"] == "hook" and si > 0:
            t_end = starts[si] * bar_s
            ln = int(bar_s * SR)
            noise = filt(rng.standard_normal(ln), "band", (1500, 9000)) * np.linspace(0, 1, ln) ** 2 * 0.12
            place(buses["fx"], pan_stereo(noise, 0.0), int(t_end * SR) - ln)
    return buses, midi, total_bars * bar_s


# ---------------------------------------------------------------- 4. mixing and mastering

def rms_active(x):
    mono = np.abs(x).mean(axis=0) if x.ndim == 2 else np.abs(x)
    thr = mono.max() * 0.02 if mono.max() > 0 else 0
    act = (x if x.ndim == 2 else x[None])[:, mono > thr]
    return float(np.sqrt(np.mean(act ** 2))) if act.size else 0.0


def set_level(x, target_db):
    r = rms_active(x)
    return x * (undb(target_db) / r) if r > 0 else x


def mix_down(buses, st, length_s):
    out = _mix_down(buses, st)
    return {k: v.astype(np.float32, copy=False) for k, v in out.items()}


def _mix_down(buses, st):
    kick_env = envelope_follow(buses["kick"].mean(axis=0), 0.002, 0.09)
    kick_env = kick_env / (kick_env.max() + 1e-9)

    def duck(x, depth_db):
        return x * (1 - (1 - undb(-depth_db)) * kick_env)

    bpm = st["bpm"]
    beat = 60 / bpm
    out = {}
    out["kick"] = set_level(filt(buses["kick"], "high", 28), -15)
    snare = set_level(filt(buses["snare"], "high", 160), -19)
    out["snare"] = reverb(snare, size=0.5, damp=0.5, mix=0.12)
    hats = filt(buses["hats"], "high", 4000, 2)
    out["hats"] = set_level(hats, -23 + 2 * st["hat_density"])
    out["perc"] = set_level(buses["perc"], -28) if np.any(buses["perc"]) else buses["perc"]
    b808 = buses["808"].mean(axis=0)
    b808 = filt(b808, "high", 25)
    b808 = np.stack([b808, b808])  # the low end stays in the middle
    out["808"] = duck(set_level(b808, -14.5), 4.5)
    mel = filt(buses["melody"], "high", 180)
    mel = delay(mel, beat * 0.75, feedback=0.28, mix=0.16)
    mel = reverb(mel, size=0.72, damp=0.35, mix=0.28)
    out["melody"] = duck(set_level(mel, -17.5), 2.0)
    if np.any(buses["double"]):
        dbl = reverb(filt(buses["double"], "high", 400), size=0.8, damp=0.3, mix=0.35)
        out["double"] = duck(set_level(dbl, -27), 2.0)
    pad = filt(filt(buses["pad"], "high", 150), "low", 4500)
    pad = reverb(pad, size=0.85, damp=0.5, mix=0.35)
    out["pad"] = duck(set_level(pad, -27 if st["mood"] not in ("chill", "sad") else -24), 5.0)
    if np.any(buses["fx"]):
        fx = filt(buses["fx"], "low", 2500)  # the intro/outro melody, muffled like it's in the next room
        fx = reverb(filt(fx, "high", 150), size=0.8, damp=0.4, mix=0.35)
        out["fx"] = set_level(fx, -21)
    # Muddy low mids: a gentle dip at 250-400 Hz on everything but the drums and 808.
    for k in ("melody", "pad", "double"):
        if k in out:
            mud = filt(out[k], "band", (220, 420))
            out[k] = out[k] - mud * 0.2
    return out


def master(stems, length_s, target_lufs=-9.5):
    mix = sum(stems.values())
    end = int((length_s + 3.0) * SR)
    mix = mix[:, :end]
    mix = filt(mix, "high", 22)
    mix = compress(mix, threshold_db=-14, ratio=2.0, attack=0.02, release=0.2, makeup_db=0)
    # A fade at the very end, then the loudness target and the limiter, twice to land on it.
    fade = int(3.0 * SR)
    mix[:, -fade:] *= np.linspace(1, 0, fade) ** 1.5
    gain = 1.0
    for _ in range(3):
        lim = limiter(mix * gain, -1.0)
        now = loudness_lufs(lim)
        gain *= undb(np.clip(target_lufs - now, -12, 12))
    final = limiter(mix * gain, -1.0)
    return final, gain


def checks(final, st, comp, ref_heard, skip_s=0.0):
    import librosa
    report = {}
    peak = float(np.max(np.abs(final)))
    report["peak_db"] = round(db(peak), 1)
    report["loudness_lufs"] = round(loudness_lufs(final), 1)
    mono = final.mean(axis=0)
    seg = mono[: SR * 60]
    spec = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))) ** 2
    fr = np.fft.rfftfreq(len(seg), 1 / SR)
    tot = spec[(fr > 20) & (fr < 16000)].sum() + 1e-12
    report["low_end_share"] = round(float(spec[(fr > 20) & (fr < 150)].sum() / tot), 2)
    report["mud_share"] = round(float(spec[(fr > 200) & (fr < 500)].sum() / tot), 3)
    report["highs_share"] = round(float(spec[(fr > 5000)].sum() / tot), 3)
    side = (final[0] - final[1]) / 2
    report["low_end_mono"] = bool(rms_active(filt(side, "low", 120)[None]) < 0.02)
    a = int(skip_s * SR)  # past the intro, where the drums play
    y = librosa.resample(mono[a: a + SR * 40].astype(np.float32), orig_sr=SR, target_sr=22050)
    env = librosa.onset.onset_strength(y=y, sr=22050, hop_length=256)
    tempo = librosa.feature.tempo(onset_envelope=env, sr=22050, hop_length=256, start_bpm=st["bpm"])
    t = float(np.atleast_1d(tempo)[0])
    heard_bpm = min([t, t * 2, t / 2, t * 1.5, t / 1.5], key=lambda x: abs(x - st["bpm"]))
    # For information: notes are placed to the sample, so this only shows how a tempo detector hears the groove.
    report["tempo_heard_back"] = round(heard_bpm, 1)
    report["melody_overlap_with_reference"] = comp["melody_overlap"]
    problems = []
    if peak > undb(-0.9):
        problems.append("peaks above -1 dB")
    if not -12 <= report["loudness_lufs"] <= -7:
        problems.append(f"loudness {report['loudness_lufs']} LUFS is outside -12 to -7")
    if report["mud_share"] > 0.2:
        problems.append("muddy low mids")
    if comp["melody_overlap"] >= 0.3:
        problems.append("the melody shares a lot of its shape with the reference")
    report["problems"] = problems
    report["passed"] = not problems
    return report


# ---------------------------------------------------------------- 5. the whole job

def save_audio(x, path_base, mp3=True, wav=False):
    import soundfile as sf
    import subprocess
    made = []
    tmp = path_base + ".tmp.wav"
    sf.write(tmp, np.clip(x.T, -1, 1).astype(np.float32), SR, subtype="PCM_24" if wav else "FLOAT")
    if wav:
        os.replace(tmp, path_base + ".wav")
        made.append(path_base + ".wav")
        src = path_base + ".wav"
    else:
        src = tmp
    if mp3:
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", src, "-c:a", "libmp3lame", "-b:a", "320k", path_base + ".mp3"], check=True)
        made.insert(0, path_base + ".mp3")
    if os.path.exists(tmp):
        os.remove(tmp)
    return made


def make_one(index, heard, spec, out_base, seed):
    rng = np.random.default_rng(seed)
    st = settings_from(heard, spec, rng)
    prefs = st["instrument_prefs"]
    instrument = st["instrument"] or prefs[index % len(prefs)]
    # Each beat in a set leans its own way, so they're worth comparing.
    if index == 1:
        st["hat_density"] = float(min(1.0, st["hat_density"] + 0.15))
        st["bounce"] = float(min(1.0, st["bounce"] + 0.15))
    elif index == 2:
        st["brightness"] = float(np.clip(st["brightness"] + rng.choice([-0.15, 0.15]), 0, 1))
        st["melody_register"] = int(np.clip(st["melody_register"] + rng.choice([-5, 5]), 60, 86))
    seconds = float(np.clip(float(spec.get("seconds") or 120), 30, MAX_SECONDS))
    bar_s = 240.0 / st["bpm"]
    bars = max(16, int(round(seconds / bar_s / 4)) * 4)
    sections = arrange(bars, rng)
    comp = compose(st, rng)
    say(f"[beat {index + 1}] writing: {st['mood']} {instrument} beat, {st['bpm']:.0f} BPM, {key_name(st['root'], st['mode'])}, {sum(s['bars'] for s in sections)} bars")
    buses, midi, length_s = render(st, comp, sections, rng, instrument)
    say(f"[beat {index + 1}] mixing and mastering")
    stems = mix_down(buses, st, length_s)
    del buses
    final, gain = master(stems, length_s)
    report = checks(final, st, comp, heard, sections[0]["bars"] * bar_s)
    if "muddy low mids" in report["problems"] or report["highs_share"] < 0.01:
        # One automatic fix, then check again.
        for k in ("pad", "melody", "double"):
            if k in stems:
                stems[k] = stems[k] - filt(stems[k], "band", (200, 450)) * 0.4
        stems["hats"] = stems["hats"] * (undb(2) if report["highs_share"] < 0.01 else 1)
        final, gain = master(stems, length_s)
        report = checks(final, st, comp, heard, sections[0]["bars"] * bar_s)
        report["fixed"] = "cut the low mids and brought the hats up, then checked again"
    name = f"{out_base}-{index + 1}"
    files = save_audio(final, name, mp3=True, wav=True)
    end = final.shape[1]
    groups = {"drums": ["kick", "snare", "hats", "perc"], "808": ["808"], "melody": ["melody", "double", "fx"], "chords": ["pad"]}
    for part, keys in groups.items():
        x = sum(stems[k] for k in keys if k in stems)
        if isinstance(x, int):
            continue
        files += save_audio(np.clip(x[:, :end] * gain, -1, 1), f"{name}-{part}", mp3=True)
    bpm = st["bpm"]
    write_midi(f"{name}.mid", bpm, [("Melody", 0, midi["melody"]), ("808", 1, midi["808"]), ("Chords", 2, midi["pad"]), ("Drums", 9, midi["drums"])])
    files.append(f"{name}.mid")
    info = {
        "beat": index + 1, "file": files[0], "seconds": round(length_s + 3, 1), "bpm": round(bpm, 1), "key": key_name(st["root"], st["mode"]),
        "mood": st["mood"], "instrument": instrument, "sections": " / ".join(f"{s['name']} {s['bars']}" for s in sections),
        "seed": int(seed), "checks": report,
        "settings": {k: v for k, v in st.items() if k not in ("ref_intervals", "ref_kick", "instrument_prefs")},
    }
    with open(f"{name}.json", "w") as f:
        json.dump(info, f, indent=1)
    files.append(f"{name}.json")
    return info, files


def make_beats(spec, input_path=None, out_base="beats/beat", stems_fn=None, cache_dir=None):
    """The beats command. stems_fn(path) -> {"drums", "bass", "other", "vocals": wav path} (Demucs)."""
    heard = None
    words = []
    notes = []
    if input_path:
        cache = None
        if cache_dir:
            import hashlib
            with open(input_path, "rb") as f:
                digest = hashlib.sha1(f.read()).hexdigest()[:16]
            os.makedirs(cache_dir, exist_ok=True)
            cache = os.path.join(cache_dir, f"{digest}.json")
        if cache and os.path.exists(cache):
            with open(cache) as f:
                heard = json.load(f)
            notes.append("Used what was already heard in this song earlier (no need to listen again).")
        else:
            stems = None
            if stems_fn:
                try:
                    stems = stems_fn(input_path)
                except Exception as err:  # still useful without stems, just less exact
                    notes.append(f"Demucs couldn't split the song ({str(err).strip().splitlines()[-1][:200] if str(err).strip() else type(err).__name__}); listened to the whole mix instead, which is less exact.")
            heard = listen(input_path, stems)
            if cache:
                with open(cache, "w") as f:
                    json.dump(heard, f)
        words = describe_heard(heard)
    count = int(np.clip(int(spec.get("count") or 3), 1, 5))
    base_seed = int(spec.get("seed") or random.SystemRandom().randrange(1, 2**31))
    os.makedirs(os.path.dirname(out_base) or ".", exist_ok=True)
    beats, files = [], []
    for i in range(count):
        info, made = make_one(i, heard, spec, out_base, base_seed + i * 7919)
        beats.append(info)
        files += made
    if heard:
        with open(f"{out_base}-heard.json", "w") as f:
            json.dump({"heard": heard, "in_words": words}, f, indent=1)
        files.append(f"{out_base}-heard.json")
    return {"ok": True, "heard": {k: v for k, v in (heard or {}).items() if k not in ("bar_energy",)} or None, "heard_in_words": words,
            "beats": beats, "files": files, "notes": notes}


def demucs_stems(path, workdir):
    """Demucs 4-stem split on the CPU, outside the media container (for testing here)."""
    import subprocess
    out = os.path.join(workdir, "demucs")
    subprocess.run([sys.executable, "-m", "demucs", "-n", "htdemucs", "-d", "cpu", "-o", out, path], check=True)
    folder = os.path.join(out, "htdemucs", os.path.splitext(os.path.basename(path))[0])
    return {os.path.splitext(n)[0]: os.path.join(folder, n) for n in os.listdir(folder) if n.endswith(".wav")}


if __name__ == "__main__":
    # python codev_beats.py SPEC.json [--no-demucs]: run it here, outside the media image.
    with open(sys.argv[1]) as f:
        spec = json.load(f)
    src = spec.get("input")
    work = os.path.dirname(os.path.abspath(spec.get("output", "beats/beat")))
    fn = None if "--no-demucs" in sys.argv else (lambda p: demucs_stems(p, work))
    print(json.dumps(make_beats(spec, src, spec.get("output", "beats/beat"), fn, os.path.join(work, ".cache")), indent=1, default=str))
