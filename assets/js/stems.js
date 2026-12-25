/*
 * The music. Eight bars in D minor at 100 BPM, in four stems, synthesized in the browser.
 * There are no audio files. Every random value is seeded, so each visitor hears the same mix.
 */
(function (Studio) {
  'use strict';

  const BPM = 100;
  const BARS = 8;
  const BEAT = 60 / BPM;
  const STEP = BEAT / 4;
  const BAR = BEAT * 4;
  const LENGTH = BAR * BARS;
  const RATE = 48000;    // what Macs and iPhones play at, so nothing gets resampled
  const TAIL = 2.4;      // room for echoes, folded back into the start of the loop
  const SWING = 0.016;   // how late the off-beat sixteenths are, in seconds

  /** Regions are [first bar, last bar), counted from zero. */
  const TRACKS = [
    { id: 'audio', name: 'Audio', part: 'Beat', regions: [[0, 8]], range: [45, 11000], level: 0.46 },
    { id: 'realtime', name: 'Real-time', part: 'Call and reply', regions: [[0, 4], [4, 8]], range: [200, 5200], level: 1 },
    { id: 'performance', name: 'Performance', part: 'Bass', regions: [[1, 6], [6, 8]], range: [40, 900], level: 0.16 },
    { id: 'ai', name: 'AI', part: 'Choir', regions: [[2, 8]], range: [160, 3600], level: 0.72 },
  ];

  const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);
  const at = (bar, step) => bar * BAR + step * STEP + (step % 2 ? SWING : 0);
  const kicksIn = (bar) => (bar % 4 === 3 ? [0, 3, 7, 10] : [0, 7, 10]);

  /* ---------- Building blocks ---------- */

  function seeded(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function noise(ctx, seconds, seed) {
    const random = seeded(seed);
    const buffer = ctx.createBuffer(1, Math.ceil(seconds * ctx.sampleRate), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = random() * 2 - 1;
    return buffer;
  }

  /** The sound of a room: noise that fades out and gets darker as it does. */
  function reflections(ctx, seconds, seed) {
    const length = Math.ceil(seconds * ctx.sampleRate);
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const random = seeded(seed + ch * 101);
      const data = buffer.getChannelData(ch);
      let low = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const darkness = 0.55 - 0.47 * Math.sqrt(t);
        low += ((random() * 2 - 1) - low) * darkness;
        const fadeIn = Math.min(1, i / (0.012 * ctx.sampleRate));
        data[i] = low * Math.exp(-5.2 * t) * fadeIn;
      }
    }
    return buffer;
  }

  const rooms = new Map();

  /** All stems are in the same room, so its sound is only worked out once. */
  function room(ctx, output) {
    const rate = ctx.sampleRate;
    if (!rooms.has(rate)) rooms.set(rate, reflections(ctx, 1.9, 77));
    const node = ctx.createConvolver();
    node.buffer = rooms.get(rate);
    node.connect(output);
    return node;
  }

  function gainNode(ctx, value, ...outputs) {
    const node = ctx.createGain();
    node.gain.value = value;
    outputs.forEach((o) => node.connect(o));
    return node;
  }

  function filterNode(ctx, type, frequency, q, output) {
    const node = ctx.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.Q.value = q;
    if (output) node.connect(output);
    return node;
  }

  function panNode(ctx, pan, ...outputs) {
    const node = ctx.createStereoPanner();
    node.pan.value = pan;
    outputs.forEach((o) => node.connect(o));
    return node;
  }

  /** Soft clipping, which adds overtones so low notes survive small speakers. */
  function warmth(ctx, amount, output) {
    const curve = new Float32Array(1025);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / 512 - 1) * amount;
      curve[i] = Math.tanh(x) / Math.tanh(amount);
    }
    const node = ctx.createWaveShaper();
    node.curve = curve;
    node.oversample = '2x';
    node.connect(output);
    return node;
  }

  /** A quick rise, then an exponential fall that takes `decay` seconds to reach silence. */
  function strike(param, t, peak, attack, decay) {
    param.setValueAtTime(0, t);
    param.linearRampToValueAtTime(peak, t + attack);
    param.setTargetAtTime(0, t + attack, decay / Math.log(peak / 0.0001));
  }

  function tone(ctx, t, { type = 'sine', from, to: end = from, glide = 0.05, peak, attack = 0.002, decay, output }) {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t);
    if (end !== from) osc.frequency.exponentialRampToValueAtTime(end, t + glide);
    const amp = gainNode(ctx, 0, output);
    strike(amp.gain, t, peak, attack, decay);
    osc.connect(amp);
    osc.start(t);
    osc.stop(t + attack + decay + 0.02);
  }

  /* ---------- Audio: the beat ---------- */

  function beat(ctx, out) {
    const hiss = noise(ctx, 1.7, 11);
    const body = warmth(ctx, 1.5, out);
    const send = gainNode(ctx, 0.16, room(ctx, out));
    const wet = [out, send];
    let offset = 0;

    // An instrument made of filtered noise. All its hits share one source and one filter, and a hit
    // only moves the gain. Building new nodes for every hit made this stem much slower to render.
    const percussion = ({ type, frequency, q = 0.7, pan = 0, to }) => {
      const amp = gainNode(ctx, 0, panNode(ctx, pan, ...to));
      const source = ctx.createBufferSource();
      source.buffer = hiss;
      source.loop = true;
      source.connect(filterNode(ctx, type, frequency, q, amp));
      offset += 0.19;            // everyone reads a different part of the noise
      source.start(0, offset);
      return (t, peak, decay, attack = 0.001) => strike(amp.gain, t, peak, attack, decay);
    };

    const click = percussion({ type: 'highpass', frequency: 2600, to: [out] });
    const claps = [0, 1, 2].map(() => percussion({ type: 'bandpass', frequency: 1750, q: 0.8, to: wet }));
    const sizzle = percussion({ type: 'highpass', frequency: 5200, to: wet });
    const [closed, open] = [0, 1].map(() => percussion({ type: 'highpass', frequency: 7600, q: 0.9, pan: -0.18, to: [out] }));
    const shaker = percussion({ type: 'bandpass', frequency: 5600, q: 1.1, pan: 0.32, to: [out] });
    const sides = [-0.45, 0.45].map((pan) => panNode(ctx, pan, ...wet));

    const kick = (t, v) => {
      tone(ctx, t, { from: 165, to: 50, glide: 0.075, peak: 0.95 * v, decay: 0.36, output: body });
      click(t, 0.14 * v, 0.012);
    };
    const snare = (t, v) => {
      claps.forEach((clap, i) => clap(t + [0, 0.011, 0.023][i], 0.42 * v * (0.6 + i * 0.2), i === 2 ? 0.17 : 0.018));
      sizzle(t, 0.12 * v, 0.1);
      tone(ctx, t, { type: 'triangle', from: 218, to: 172, glide: 0.06, peak: 0.3 * v, decay: 0.1, output: out });
    };
    const rim = (t, v, side) => {
      tone(ctx, t, { type: 'triangle', from: 1660, peak: 0.1 * v, attack: 0.001, decay: 0.035, output: side });
      tone(ctx, t, { type: 'sine', from: 520, peak: 0.12 * v, attack: 0.001, decay: 0.05, output: side });
    };

    for (let bar = 0; bar < BARS; bar++) {
      kicksIn(bar).forEach((s) => kick(at(bar, s), s === 0 ? 1 : 0.8));
      snare(at(bar, 4), 0.95);
      snare(at(bar, 12), 1);
      for (let s = 0; s < 16; s++) {
        shaker(at(bar, s), s % 4 === 2 ? 0.075 : 0.038, 0.05, 0.014);
        if (s % 2 === 0) closed(at(bar, s), s % 4 === 2 ? 0.13 : 0.072, 0.035);
      }
      if (bar % 2 === 1) open(at(bar, 14), 0.124, 0.2);
      (bar % 2 ? [6, 15] : [3, 11]).forEach((s, i) => rim(at(bar, s), 0.8, sides[i]));
    }
    // A short run-up into the repeat.
    [13, 14, 15].forEach((s, i) => snare(at(7, s), 0.22 + i * 0.14));
  }

  /* ---------- Real-time: two voices, left and right, answering each other ---------- */

  // [step, note]. The first three of each bar are the call, the rest are the reply.
  const TALK = [
    [[0, 69], [3, 74], [6, 76], [8, 77], [11, 76], [14, 72]],
    [[0, 74], [3, 77], [6, 81], [8, 77], [11, 74], [14, 72]],
    [[0, 72], [3, 76], [6, 79], [8, 81], [11, 79], [14, 76]],
    [[0, 74], [3, 76], [6, 79], [8, 74], [11, 72], [14, 67]],
    [[0, 69], [3, 74], [6, 76], [8, 81], [11, 77], [14, 76]],
    [[0, 74], [3, 77], [6, 81], [8, 84], [11, 81], [14, 77]],
    [[0, 72], [3, 76], [6, 79], [8, 84], [11, 81], [14, 79]],
    [[0, 76], [3, 79], [6, 76], [8, 74], [11, 72], [14, 74]],
  ];

  function conversation(ctx, out) {
    const send = gainNode(ctx, 0.3, room(ctx, out));

    // Echoes that bounce from one side to the other.
    const left = ctx.createDelay(1);
    const right = ctx.createDelay(1);
    left.delayTime.value = right.delayTime.value = BEAT * 0.75;
    const soften = filterNode(ctx, 'lowpass', 2600, 0.5, right);
    const feedback = gainNode(ctx, 0.36, left);
    left.connect(soften);
    right.connect(feedback);
    left.connect(panNode(ctx, -0.8, out));
    right.connect(panNode(ctx, 0.8, out));
    const echo = gainNode(ctx, 0.3, left);

    const [caller, replier] = [-0.6, 0.6].map((pan) => {
      const place = panNode(ctx, pan, out, echo, send);
      return { place, top: filterNode(ctx, 'lowpass', 5200, 0.4, place) };
    });

    const pluck = (t, midi, { place, top }, v) => {
      const f = hz(midi);
      const amp = gainNode(ctx, 0, top);
      strike(amp.gain, t, 0.3 * v, 0.003, 0.62);
      const carrier = ctx.createOscillator();
      carrier.frequency.value = f;
      const shine = ctx.createOscillator();   // bends the carrier for a mallet-like attack
      shine.frequency.value = f * 2;
      const depth = gainNode(ctx, 0, carrier.frequency);
      strike(depth.gain, t, f * 1.5 * v, 0.001, 0.16);
      shine.connect(depth);
      carrier.connect(amp);
      tone(ctx, t, { from: f * 4, peak: 0.028 * v, decay: 0.09, output: place });
      [carrier, shine].forEach((o) => { o.start(t); o.stop(t + 0.7); });
    };

    TALK.forEach((notes, bar) => notes.forEach(([step, midi], i) => {
      pluck(at(bar, step), midi, i < 3 ? caller : replier, [1, 0.72, 0.84, 0.9, 0.68, 0.6][i]);
    }));
  }

  /* ---------- Performance: the bass, which gets out of the kick drum's way ---------- */

  const ROOTS = [38, 34, 41, 36, 38, 34, 41, 36];      // D, B flat, F, C
  const LEADS_TO = [36, 36, 38, 33, 36, 36, 38, 33];   // last note of each bar, on its way to the next

  function bass(ctx, out) {
    const duck = gainNode(ctx, 1, filterNode(ctx, 'highpass', 28, 0.7, out));
    const drive = warmth(ctx, 1.9, duck);
    for (let bar = 1; bar < BARS; bar++) {
      kicksIn(bar).forEach((s) => {
        const t = at(bar, s);
        duck.gain.setValueAtTime(1, t);
        duck.gain.linearRampToValueAtTime(0.34, t + 0.012);
        duck.gain.linearRampToValueAtTime(1, t + 0.17);
      });
    }

    const play = (t, midi, seconds, v) => {
      const amp = gainNode(ctx, 0, drive);
      amp.gain.setValueAtTime(0.0001, t);
      amp.gain.linearRampToValueAtTime(0.5 * v, t + 0.006);
      amp.gain.setValueAtTime(0.5 * v, t + seconds - 0.05);
      amp.gain.linearRampToValueAtTime(0.0001, t + seconds);
      const second = filterNode(ctx, 'lowpass', 200, 0.6, amp);
      const first = filterNode(ctx, 'lowpass', 200, 2.4, second);
      [first, second].forEach((f) => {
        f.frequency.setValueAtTime(150, t);
        f.frequency.linearRampToValueAtTime(420 + 620 * v, t + 0.02);
        f.frequency.exponentialRampToValueAtTime(210, t + 0.2);
      });
      const saw = ctx.createOscillator();
      saw.type = 'sawtooth';
      saw.frequency.value = hz(midi);
      saw.connect(gainNode(ctx, 0.62, first));
      const sub = ctx.createOscillator();
      sub.frequency.value = hz(midi);
      sub.connect(gainNode(ctx, 0.7, amp));
      [saw, sub].forEach((o) => { o.start(t); o.stop(t + seconds + 0.01); });
    };

    for (let bar = 1; bar < BARS; bar++) {
      const root = ROOTS[bar];
      [[0, root, 2.7, 1], [3, root, 1.7, 0.72], [6, root + 12, 1, 0.5], [8, root, 2.2, 0.9], [11, root + 7, 1.8, 0.66], [14, LEADS_TO[bar], 1.8, 0.74]]
        .forEach(([step, midi, steps, v]) => play(at(bar, step), midi, steps * STEP, v));
    }
  }

  /* ---------- AI: a choir with no singers ---------- */

  const CHORDS = {
    2: [57, 60, 64, 67], 3: [55, 60, 62, 64], 4: [57, 60, 64, 65],
    5: [58, 62, 65, 69], 6: [57, 60, 64, 67], 7: [55, 60, 62, 67],
  };
  const SOLO = [
    [4, 0, 69, 6], [4, 6, 72, 4], [4, 10, 74, 6], [5, 0, 74, 8], [5, 8, 72, 4], [5, 12, 69, 4],
    [6, 0, 72, 6], [6, 6, 69, 4], [6, 10, 67, 6], [7, 0, 67, 5], [7, 5, 69, 3], [7, 8, 67, 7],
  ];
  const OO = [330, 820, 2350];
  const AH = [720, 1180, 2600];

  function choir(ctx, out) {
    const send = gainNode(ctx, 0.75, room(ctx, out));
    const dry = gainNode(ctx, 0.8, out, send);

    // The mouth: three resonances that move between "oo" and "ah".
    const mouth = (sound, gains) => {
      const input = ctx.createGain();
      const formants = gains.map((g, i) => {
        const f = filterNode(ctx, 'bandpass', OO[i], [4.5, 7, 8][i], gainNode(ctx, g, sound));
        input.connect(f);
        return f;
      });
      input.connect(filterNode(ctx, 'lowpass', 380, 0.5, gainNode(ctx, 0.3, sound)));
      const shape = (t, vowel, speed) => formants.forEach((f, i) => f.frequency.setTargetAtTime(vowel[i], t, speed));
      return { input, shape };
    };

    const vibrato = ctx.createOscillator();
    vibrato.frequency.value = 5.1;
    const wide = gainNode(ctx, 6);
    vibrato.connect(wide);
    vibrato.start(0);

    const group = mouth(dry, [1.7, 1.05, 0.42]);
    Object.entries(CHORDS).forEach(([key, notes]) => {
      const bar = Number(key);
      const t = at(bar, 0);
      group.shape(t, OO, 0.12);
      group.shape(t + BAR * 0.3, AH, 0.42);
      notes.forEach((midi, n) => {
        const amp = gainNode(ctx, 0, group.input);
        amp.gain.setValueAtTime(0.0001, t);
        amp.gain.linearRampToValueAtTime(0.13, t + 0.42);
        amp.gain.setValueAtTime(0.13, t + BAR - 0.12);
        amp.gain.linearRampToValueAtTime(0.0001, t + BAR + 0.5);
        [-7, 6].forEach((cents, side) => {
          const osc = ctx.createOscillator();
          osc.type = 'sawtooth';
          osc.frequency.value = hz(midi);
          osc.detune.value = cents + (n - 1.5) * 1.6;
          wide.connect(osc.detune);
          osc.connect(panNode(ctx, side ? 0.65 : -0.65, amp));
          osc.start(t);
          osc.stop(t + BAR + 0.55);
        });
      });
    });

    const lead = mouth(gainNode(ctx, 0.9, dry), [1.5, 1.2, 0.5]);
    lead.shape(at(4, 0), [520, 930, 2500], 0.05);
    const voice = ctx.createOscillator();
    voice.type = 'sawtooth';
    wide.connect(voice.detune);
    const breath = gainNode(ctx, 0, lead.input);
    voice.connect(breath);
    voice.frequency.setValueAtTime(hz(SOLO[0][2]), 0);
    SOLO.forEach(([bar, step, midi, steps]) => {
      const t = at(bar, step);
      voice.frequency.setTargetAtTime(hz(midi), t, 0.035);
      breath.gain.setTargetAtTime(0.16, t, 0.06);
      breath.gain.setTargetAtTime(0.07, t + steps * STEP * 0.72, 0.1);
    });
    breath.gain.setTargetAtTime(0.0001, at(7, 14), 0.16);
    voice.start(at(4, 0));
    voice.stop(LENGTH + 0.9);
    vibrato.stop(LENGTH + 0.9);
  }

  const PARTS = [beat, conversation, bass, choir];

  /* ---------- Rendering ---------- */

  /** Folds everything after the last bar back onto the start, so the loop has no seam. */
  function fold(long, rate) {
    const length = Math.round(LENGTH * rate);
    const loop = new AudioBuffer({ numberOfChannels: 2, length, sampleRate: rate });
    for (let ch = 0; ch < 2; ch++) {
      const from = long.getChannelData(ch);
      const to = loop.getChannelData(ch);
      to.set(from.subarray(0, length));
      for (let i = length; i < from.length; i++) to[i - length] += from[i];
    }
    return loop;
  }

  /**
   * Holds on to every node this context makes, until the caller lets go of the list.
   *
   * Without this, Safari can crash the whole page. It throws away nodes that have finished playing
   * while the music is still being rendered, and one thread can then delete a setting that another
   * is about to use. Seen with iOS 27.2.1 and macOS 27.3.1. A node that's on the list stays.
   */
  function keepNodes(ctx) {
    const kept = [];
    for (const name in ctx) {
      if (!name.startsWith('create')) continue;
      const make = ctx[name];
      ctx[name] = (...args) => {
        const made = make.apply(ctx, args);
        kept.push(made);
        return made;
      };
    }
    return kept;
  }

  const rendered = new Map();

  function render(index, rate = RATE) {
    const key = index + '@' + rate;
    if (!rendered.has(key)) {
      const ctx = new OfflineAudioContext(2, Math.ceil((LENGTH + TAIL) * rate), rate);
      const kept = keepNodes(ctx);
      const out = gainNode(ctx, TRACKS[index].level, ctx.destination);
      PARTS[index](ctx, out);
      rendered.set(key, ctx.startRendering().then((long) => {
        kept.length = 0;
        return fold(long, rate);
      }));
    }
    return rendered.get(key);
  }

  /** The loudest sample in each of `count` equal slices between two bars, for drawing. */
  function peaks(buffer, count, fromBar = 0, toBar = BARS) {
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);
    const first = (fromBar / BARS) * buffer.length;
    const size = ((toBar - fromBar) / BARS) * buffer.length / count;
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      let top = 0;
      const end = Math.floor(first + (i + 1) * size);
      for (let n = Math.floor(first + i * size); n < end; n += 3) {
        const v = Math.max(Math.abs(left[n]), Math.abs(right[n]));
        if (v > top) top = v;
      }
      out[i] = top;
    }
    return out;
  }

  Studio.music = { BPM, BARS, BEAT, BAR, LENGTH, TRACKS, render, peaks };
})((window.Studio = window.Studio || {}));
