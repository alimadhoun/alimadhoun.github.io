/*
 * Playback. All four tracks start at one shared moment on the audio clock, after play,
 * after a seek and after a pause, so they can't drift apart.
 */
(function (Studio) {
  'use strict';

  const { transport, music } = Studio;
  const { LENGTH, TRACKS } = music;

  const LEAD = 0.05;     // how far ahead the shared start is, in seconds
  const FADE = 0.012;    // short enough to feel instant, long enough not to click
  const QUIET = -86;     // the level drawn as empty, in dB
  const LOUD = -22;      // the level drawn as full, in dB

  /*
   * Making the music is the hardest thing this page asks of a browser. If one crashes on it, Safari
   * reloads the page, which would crash it again, until Safari gives up. So there's a note for as
   * long as the music is being made. If a new load finds one, the page does without the music.
   */
  const NOTE = 'making-music';

  function note(making) {
    try {
      if (making) sessionStorage.setItem(NOTE, 'yes');
      else sessionStorage.removeItem(NOTE);
    } catch { /* Storage can be blocked. The page works without it. */ }
  }

  function crashedLastTime() {
    try {
      const found = sessionStorage.getItem(NOTE) !== null;
      sessionStorage.removeItem(NOTE);
      return found;
    } catch {
      return false;
    }
  }

  const Context = window.AudioContext || window.webkitAudioContext;
  const supported = Boolean(Context && window.OfflineAudioContext) && !crashedLastTime();

  const tracks = TRACKS.map(({ id, name, part }) => ({ id, name, part, volume: transport.DEFAULT_VOLUME, mute: false, solo: false }));
  const listeners = new Map();

  let ctx = null;
  let master = null;
  let meter = null;
  let strips = [];
  let sources = [];
  let buffers = null;
  let loading = null;
  let state = supported ? 'paused' : 'unavailable';
  let startedAt = 0;
  let offset = 0;

  function on(event, fn) {
    if (!listeners.has(event)) listeners.set(event, []);
    listeners.get(event).push(fn);
  }

  function emit(event, ...values) {
    (listeners.get(event) || []).forEach((fn) => fn(...values));
  }

  function change(next) {
    if (state === next) return;
    state = next;
    if (state === 'unavailable') note(false);
    emit('state', state);
  }

  /* ---------- Loading ---------- */

  const announced = new Set();

  function stem(index) {
    if (!announced.has(index)) note(true);
    return music.render(index).then((buffer) => {
      if (!announced.has(index)) {
        announced.add(index);
        emit('stem', index, buffer);
      }
      return buffer;
    });
  }

  /** Renders whatever isn't ready yet, all at once. For when someone is waiting. */
  function load() {
    loading = loading || Promise.all(TRACKS.map((_, i) => stem(i))).then((all) => {
      buffers = all;
      note(false);
      emit('ready');
      return all;
    });
    return loading;
  }

  /** Renders the stems two at a time once the page has settled, so play is instant. */
  function warmUp() {
    if (!supported) return;
    const queue = TRACKS.map((_, i) => i);
    const next = () => (queue.length ? stem(queue.shift()).then(next) : null);
    setTimeout(() => {
      Promise.all([next(), next()]).then(load).catch((error) => {
        console.error(error);
        change('unavailable');
      });
    }, 250);
  }

  /* ---------- Signal path: source, track gain, master, soft limit, output ---------- */

  /** Leaves normal levels untouched and rounds off anything louder, so full faders don't crackle. */
  function softLimit() {
    const curve = new Float32Array(4097);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / 2048 - 1) * 2;
      const size = Math.abs(x);
      curve[i] = size <= 0.8 ? x : Math.sign(x) * (0.8 + 0.2 * Math.tanh((size - 0.8) / 0.2));
    }
    const input = ctx.createGain();
    input.gain.value = 0.5;
    const shaper = ctx.createWaveShaper();
    shaper.curve = curve;
    input.connect(shaper);
    return { input, output: shaper };
  }

  function analyser(fftSize, smoothing) {
    const node = ctx.createAnalyser();
    node.fftSize = fftSize;
    node.smoothingTimeConstant = smoothing;
    node.minDecibels = QUIET;
    node.maxDecibels = LOUD;
    return { node, data: new Uint8Array(node.frequencyBinCount) };
  }

  function build() {
    ctx = new Context({ latencyHint: 'interactive' });
    master = ctx.createGain();
    master.gain.value = 0;
    const limit = softLimit();
    meter = analyser(4096, 0.76);
    meter.wave = new Float32Array(1024);
    master.connect(limit.input);
    limit.output.connect(meter.node);
    meter.node.connect(ctx.destination);

    strips = transport.gains(tracks).map((value) => {
      const gain = ctx.createGain();
      gain.gain.value = value;
      gain.connect(master);
      const ear = analyser(2048, 0.76);
      gain.connect(ear.node);
      return { gain, ear };
    });

    // Calls, Siri and unplugged headphones stop the audio clock. Show that as a pause.
    ctx.addEventListener('statechange', () => {
      if (state === 'playing' && ctx.state !== 'running') halt();
    });
  }

  /** Opens the audio output ahead of time. The first time, that can hold up the page for a moment. */
  function prepare() {
    if (ctx || state !== 'paused') return;
    try {
      build();
    } catch (error) {
      console.warn(error);     // play() tries again, and says so if it can't
    }
  }

  function start(seconds) {
    const when = ctx.currentTime + LEAD;
    sources = buffers.map((buffer, i) => {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.connect(strips[i].gain);
      source.start(when, seconds);
      return source;
    });
    master.gain.setValueAtTime(0, when);
    master.gain.linearRampToValueAtTime(1, when + FADE);
    startedAt = when;
    offset = seconds;
  }

  function stop() {
    const now = ctx.currentTime;
    // Some browsers report a stale value here, and outside the fade-in it's always 1.
    const level = now > startedAt + FADE ? 1 : master.gain.value;
    master.gain.cancelScheduledValues(now);
    master.gain.setValueAtTime(level, now);
    master.gain.linearRampToValueAtTime(0, now + FADE);
    sources.forEach((source) => source.stop(now + FADE));
    sources = [];
  }

  function halt() {
    offset = position();
    stop();
    change('paused');
  }

  /* ---------- Controls ---------- */

  async function play() {
    if (state !== 'paused') return;
    change('loading');
    try {
      if (!ctx) build();
      // Without this, iPhones stay silent when the ring switch is off.
      if (navigator.audioSession) navigator.audioSession.type = 'playback';
      // Browsers only allow this during a click, so it can't wait for the stems.
      const running = ctx.resume();
      await load();
      await running;
    } catch (error) {
      console.error(error);
      change('unavailable');
      return;
    }
    if (state !== 'loading') return;
    start(offset);
    change('playing');
  }

  function pause() {
    if (state === 'playing') halt();
    else if (state === 'loading') change('paused');
  }

  function seek(seconds) {
    const to = transport.clamp(seconds, LENGTH);
    if (state === 'playing') {
      stop();
      start(to);
    } else {
      offset = to;
    }
    emit('seek', to);
  }

  function position() {
    if (state !== 'playing') return offset;
    const latency = ctx.outputLatency || ctx.baseLatency || 0;
    return transport.position(ctx.currentTime - latency, startedAt, offset, LENGTH);
  }

  function mix(event, index) {
    const gains = transport.gains(tracks);
    strips.forEach(({ gain }, i) => gain.gain.setTargetAtTime(gains[i], ctx.currentTime, 0.015));
    emit('mix', event, index);
  }

  /* ---------- Analysis ---------- */

  const edges = new Map();

  /** Splits a frequency range into equal musical steps, as fractional FFT bins. */
  function binsFor(count, low, high, fftSize, rate) {
    const key = [count, low, high, fftSize, rate].join();
    if (!edges.has(key)) {
      const list = new Float32Array(count + 1);
      for (let i = 0; i <= count; i++) list[i] = (low * (high / low) ** (i / count) * fftSize) / rate;
      edges.set(key, list);
    }
    return edges.get(key);
  }

  /** Groups FFT bins into `out.length` bands. `data` holds 0 to 255, as AnalyserNode gives it. */
  function group(data, low, high, rate, out) {
    const list = binsFor(out.length, low, high, data.length * 2, rate);
    for (let i = 0; i < out.length; i++) {
      const from = list[i];
      const to = list[i + 1];
      let top = 0;
      if (to - from < 1.5) {
        // Narrower than the FFT can resolve, so read between bins.
        const middle = (from + to) / 2;
        const bin = Math.floor(middle);
        top = data[bin] + (data[bin + 1] - data[bin]) * (middle - bin);
      } else {
        for (let bin = Math.round(from); bin < to; bin++) if (data[bin] > top) top = data[bin];
      }
      out[i] = top / 255;
    }
  }

  function read({ node, data }, low, high, out) {
    node.getByteFrequencyData(data);
    group(data, low, high, ctx.sampleRate, out);
  }

  /** What the analyser would show if playback were frozen at the playhead. */
  function frozen(low, high, out) {
    const size = 4096;
    const mono = new Float32Array(size);
    const gains = transport.gains(tracks);
    buffers.forEach((buffer, i) => {
      if (!gains[i]) return;
      const first = Math.floor(offset * buffer.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const data = buffer.getChannelData(ch);
        for (let n = 0; n < size; n++) mono[n] += 0.5 * gains[i] * data[(first + n) % data.length];
      }
    });
    const data = Studio.fourier.decibels(mono).map((db) => Math.min(1, Math.max(0, (db - QUIET) / (LOUD - QUIET))) * 255);
    group(data, low, high, buffers[0].sampleRate, out);
  }

  Studio.mixer = {
    supported,
    tracks,
    on,
    warmUp,
    prepare,
    play,
    pause,
    seek,
    position,
    get state() { return state; },
    get playing() { return state === 'playing'; },

    toggle() {
      if (state === 'paused') play();
      else pause();
    },
    setVolume(index, volume) {
      tracks[index].volume = volume;
      mix('volume', index);
    },
    toggleMute(index) {
      tracks[index].mute = !tracks[index].mute;
      mix('mute', index);
    },
    toggleSolo(index) {
      tracks[index].solo = !tracks[index].solo;
      mix('solo', index);
    },
    /** Solos one track and nothing else. Doing it again brings the others back. */
    soloOnly(index) {
      const alone = this.onlySolo() === index;
      tracks.forEach((track, i) => { track.solo = !alone && i === index; });
      mix('solo', index);
    },
    /** The soloed track, or -1 when none or several are. */
    onlySolo() {
      const list = tracks.filter((track) => track.solo);
      return list.length === 1 ? tracks.indexOf(list[0]) : -1;
    },

    /** Loudness of one track in `out.length` bands, 0 to 1. False when nothing is playing. */
    bands(index, out) {
      if (state !== 'playing') return false;
      read(strips[index].ear, ...TRACKS[index].range, out);
      return true;
    },
    /** The same for the whole mix, from 40 Hz to 16 kHz. Says whether it's 'live' or 'frozen'. */
    spectrum(out) {
      if (state === 'playing') {
        read(meter, 40, 16000, out);
        return 'live';
      }
      if (!buffers) return null;
      frozen(40, 16000, out);
      return 'frozen';
    },
    /** Output level right now, as an RMS value. */
    level() {
      if (state !== 'playing') return 0;
      const { node, wave } = meter;
      node.getFloatTimeDomainData(wave);
      let sum = 0;
      for (const v of wave) sum += v * v;
      return Math.sqrt(sum / wave.length);
    },
  };

  // Leaving or reloading the page while the music is being made isn't a crash.
  addEventListener('pagehide', () => note(false));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    note(false);
    pause();
  });
})((window.Studio = window.Studio || {}));
