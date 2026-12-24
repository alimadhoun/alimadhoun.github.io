/*
 * Logic with no page access, so it can be tested on its own.
 * Run the tests with: node --test
 */
(function (root) {
  'use strict';

  const Studio = (root.Studio = root.Studio || {});

  /* ---------- Playback ---------- */

  const DEFAULT_VOLUME = 0.8;

  const transport = {
    DEFAULT_VOLUME,

    /** Where playback is, in seconds, given one start time shared by every track. */
    position(now, startedAt, offset, length) {
      return (offset + Math.max(0, now - startedAt)) % length;
    },

    /** Keeps a seek inside the loop. The very end would wrap to the start, so stop just before it. */
    clamp(seconds, length) {
      return Math.min(Math.max(0, seconds), length - 0.01);
    },

    /** Slider position (0 to 1) to gain. Squared, because loudness isn't linear. */
    fader(volume) {
      return (volume / DEFAULT_VOLUME) ** 2;
    },

    /** The gain each track should have. A soloed track is always heard, even if it's muted. */
    gains(tracks) {
      const soloing = tracks.some((t) => t.solo);
      return tracks.map((t) => {
        const audible = soloing ? t.solo : !t.mute;
        return audible ? transport.fader(t.volume) : 0;
      });
    },

    place(seconds, beatLength, beatsPerBar = 4) {
      const beats = Math.floor(seconds / beatLength + 1e-6);
      return { bar: Math.floor(beats / beatsPerBar) + 1, beat: (beats % beatsPerBar) + 1 };
    },
  };

  /* ---------- Two devices on a slow connection ---------- */

  const link = {
    /**
     * A one-way connection. Messages arrive late, with some jitter, but always in order,
     * which is what a WebSocket guarantees.
     */
    create({ delay, jitter = 0, random = Math.random }) {
      const queue = [];
      let lastArrival = -Infinity;
      return {
        delay,
        jitter,
        send(now, x, y) {
          const wobble = (random() * 2 - 1) * this.jitter * this.delay;
          const arrives = Math.max(lastArrival, now + this.delay + wobble);
          lastArrival = arrives;
          queue.push({ sent: now, arrives, x, y });
        },
        receive(now) {
          const out = [];
          while (queue.length && queue[0].arrives <= now) out.push(queue.shift());
          return out;
        },
        /** Progress of each message still on its way, from 0 to 1. */
        inFlight(now) {
          return queue
            .filter((m) => m.arrives > now)
            .map((m) => Math.min(1, Math.max(0, (now - m.sent) / Math.max(1, m.arrives - m.sent))));
        },
      };
    },

    /** Position at `time` between timestamped samples, in time order. */
    smooth(samples, time) {
      if (!samples.length) return null;
      const last = samples[samples.length - 1];
      if (time <= samples[0].t) return { x: samples[0].x, y: samples[0].y };
      if (time >= last.t) return { x: last.x, y: last.y };
      let i = 1;
      while (samples[i].t < time) i++;
      const a = samples[i - 1];
      const b = samples[i];
      const k = (time - a.t) / Math.max(1e-6, b.t - a.t);
      return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
    },
  };

  /* ---------- Trace ---------- */

  const RATES = [240, 165, 144, 120, 100, 90, 75, 60, 50, 30];

  const stats = {
    /** The display's refresh interval in ms, estimated from recent frame times. */
    refresh(deltas) {
      if (!deltas.length) return 1000 / 60;
      const sorted = [...deltas].sort((a, b) => a - b);
      const median = sorted[sorted.length >> 1];
      const known = RATES.map((hz) => 1000 / hz).find((ms) => Math.abs(ms - median) / ms < 0.06);
      return known ?? median;
    },

    /** A hitch is a frame that took at least half a refresh longer than it should have. */
    isHitch(delta, refresh) {
      return delta > refresh * 1.5;
    },

    summarize(deltas, refresh) {
      if (!deltas.length) return { count: 0, average: 0, longest: 0, hitches: 0 };
      let sum = 0;
      let longest = 0;
      let hitches = 0;
      for (const d of deltas) {
        sum += d;
        if (d > longest) longest = d;
        if (stats.isHitch(d, refresh)) hitches++;
      }
      return { count: deltas.length, average: sum / deltas.length, longest, hitches };
    },
  };

  /* ---------- Spectrum of a still moment ---------- */

  const fourier = {
    /**
     * Loudness of each frequency bin in dB, for a power-of-two number of samples.
     * Same window and scale as the browser's AnalyserNode, so both draw the same picture.
     */
    decibels(samples) {
      const size = samples.length;
      const re = new Float64Array(size);
      const im = new Float64Array(size);
      for (let i = 0; i < size; i++) {
        const t = (2 * Math.PI * i) / size;
        re[i] = samples[i] * (0.42 - 0.5 * Math.cos(t) + 0.08 * Math.cos(2 * t));
      }
      for (let i = 1, j = 0; i < size; i++) {
        let bit = size >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) [re[i], re[j]] = [re[j], re[i]];
      }
      for (let span = 2; span <= size; span <<= 1) {
        const half = span >> 1;
        for (let k = 0; k < half; k++) {
          const angle = (-2 * Math.PI * k) / span;
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          for (let a = k; a < size; a += span) {
            const b = a + half;
            const x = re[b] * cos - im[b] * sin;
            const y = re[b] * sin + im[b] * cos;
            re[b] = re[a] - x;
            im[b] = im[a] - y;
            re[a] += x;
            im[a] += y;
          }
        }
      }
      const out = new Float32Array(size / 2);
      for (let i = 0; i < out.length; i++) out[i] = 20 * Math.log10(Math.hypot(re[i], im[i]) / size + 1e-12);
      return out;
    },
  };

  Object.assign(Studio, { transport, link, stats, fourier });
})(typeof window === 'undefined' ? globalThis : window);
