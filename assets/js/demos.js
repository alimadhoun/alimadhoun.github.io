/*
 * The smaller interactive pieces: spectrum, two phones and stems.
 * They stop working out anything while they're off screen.
 */
(function (Studio) {
  'use strict';

  const { mixer, music, link, loop, still, color, trace } = Studio;
  const $ = (id) => document.getElementById(id);

  /** Runs `fn` once, a moment after `el` is mostly on screen. */
  function whenSeen(el, delay, fn) {
    if (still.matches) return;
    const watcher = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      watcher.disconnect();
      setTimeout(fn, delay);
    }, { threshold: 0.7 });
    watcher.observe(el);
  }

  /* ---------- Spectrum ---------- */

  (function spectrum() {
    const box = $('spectrum');
    const button = box.querySelector('button');
    const surface = Studio.surface(box.querySelector('canvas'), () => { dirty = true; });
    const BANDS = 48;
    const LOW = 40;
    const HIGH = 16000;
    const AXIS = 20;
    const values = new Float32Array(BANDS);
    const shown = new Float32Array(BANDS);
    const caps = new Float32Array(BANDS);
    const ink = color('audio');
    let dirty = true;
    let pointer = null;

    const place = (hz) => Math.log(hz / LOW) / Math.log(HIGH / LOW);
    const name = (hz) => (hz >= 1000 ? (hz / 1000).toFixed(hz >= 9950 ? 0 : 1).replace('.0', '') + ' kHz' : Math.round(hz) + ' Hz');

    button.hidden = !mixer.supported;
    mixer.on('state', (state) => {
      button.hidden = state === 'playing' || state === 'unavailable';
      dirty = true;
    });
    for (const event of ['ready', 'seek', 'mix']) mixer.on(event, () => { dirty = true; });
    surface.canvas.addEventListener('pointermove', (event) => { pointer = event.offsetX; dirty = true; });
    surface.canvas.addEventListener('pointerleave', () => { pointer = null; dirty = true; });

    loop.add('Spectrum', () => {
      if (!surface.visible || !surface.width || (!mixer.playing && !dirty)) return;
      // While paused, this is the spectrum at the playhead.
      const kind = mixer.spectrum(values);
      dirty = false;
      for (let i = 0; i < BANDS; i++) {
        const value = kind ? values[i] : 0;
        shown[i] = kind === 'live' ? shown[i] + (value - shown[i]) * (value > shown[i] ? 0.7 : 0.2) : value;
        caps[i] = kind === 'live' ? Math.max(caps[i] - 0.006, shown[i]) : shown[i];
      }

      const { g, width, height } = surface;
      const floor = height - AXIS;
      const pitch = width / BANDS;
      g.clearRect(0, 0, width, height);
      g.fillStyle = 'rgba(255,255,255,.14)';
      g.fillRect(0, floor, width, 1);
      g.font = `400 11px ${color('sans')}`;
      g.textAlign = 'center';
      g.fillStyle = '#bcbcc7';
      for (const hz of width < 460 ? [100, 1000, 10000] : [50, 100, 200, 500, 1000, 2000, 5000, 10000]) g.fillText(name(hz), place(hz) * width, height - 3);

      g.globalAlpha = kind === 'live' ? 1 : 0.42;
      g.fillStyle = ink;
      g.beginPath();
      for (let i = 0; i < BANDS; i++) {
        const size = Math.max(2, shown[i] * (floor - 6));
        g.roundRect(i * pitch + 1, floor - size, pitch - 2, size, [Math.min(4, size), Math.min(4, size), 0, 0]);
      }
      g.fill();
      g.globalAlpha = 1;
      g.fillStyle = '#ffc1cd';
      for (let i = 0; i < BANDS; i++) if (caps[i] > shown[i] + 0.012) g.fillRect(i * pitch + 1, floor - 2 - caps[i] * (floor - 6), pitch - 2, 1.5);

      if (pointer !== null && kind) {
        const i = Math.min(BANDS - 1, Math.max(0, Math.floor(pointer / pitch)));
        const hz = LOW * (HIGH / LOW) ** ((i + 0.5) / BANDS);
        const words = `${name(hz)}, ${Math.round(-86 + shown[i] * 64)} dB`;
        g.fillStyle = 'rgba(255,255,255,.5)';
        g.fillRect(Math.round((i + 0.5) * pitch), 0, 1, floor);
        g.font = `600 12px ${color('sans')}`;
        const right = (i + 0.5) * pitch + 10 + g.measureText(words).width > width;
        g.textAlign = right ? 'right' : 'left';
        g.fillStyle = '#f5f5f7';
        g.fillText(words, (i + 0.5) * pitch + (right ? -8 : 9), 12);
      }
    });
  })();

  /* ---------- Two phones ---------- */

  (function phones() {
    const box = $('link');
    const nearScreen = box.querySelector('[data-near]');
    const near = nearScreen.querySelector('.dot');
    const far = box.querySelector('[data-far] .dot');
    const wire = Studio.surface(box.querySelector('.wire'));
    const delay = box.querySelector('[data-delay]');
    const delayOut = box.querySelector('[data-delay-out]');
    const smoothing = box.querySelector('[data-smooth]');

    const EVERY = 100;           // ten updates a second
    const JITTER = 0.25;
    const connection = link.create({ delay: Number(delay.value), jitter: JITTER });
    const mine = { x: 0.32, y: 0.62 };
    const theirs = { ...mine };
    let samples = [];
    let lastSent = 0;
    let lag = 300;
    let touched = false;
    let size = { width: 0, height: 0 };

    const put = (dot, { x, y }) => { dot.style.transform = `translate(${(x * size.width).toFixed(1)}px, ${(y * size.height).toFixed(1)}px)`; };

    new ResizeObserver(([entry]) => {
      size = entry.contentRect;
      put(near, mine);
      put(far, theirs);
    }).observe(nearScreen);

    function moveTo(x, y) {
      if (!touched) trace.mark('Drag');
      touched = true;
      mine.x = Math.min(0.86, Math.max(0.14, x));
      mine.y = Math.min(0.9, Math.max(0.16, y));
      put(near, mine);
    }

    const follow = (event) => {
      const box = nearScreen.getBoundingClientRect();
      moveTo((event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height);
    };
    nearScreen.addEventListener('pointerdown', (event) => {
      nearScreen.setPointerCapture(event.pointerId);
      follow(event);
    });
    nearScreen.addEventListener('pointermove', (event) => nearScreen.hasPointerCapture(event.pointerId) && follow(event));
    near.addEventListener('keydown', (event) => {
      const by = { ArrowLeft: [-0.07, 0], ArrowRight: [0.07, 0], ArrowUp: [0, -0.05], ArrowDown: [0, 0.05] }[event.key];
      if (!by) return;
      event.preventDefault();
      moveTo(mine.x + by[0], mine.y + by[1]);
    });

    function setDelay() {
      connection.delay = Number(delay.value);
      delay.style.setProperty('--v', delay.value / delay.max);
      delay.setAttribute('aria-valuetext', delay.value + ' ms');
      delayOut.textContent = delay.value + ' ms';
    }
    delay.addEventListener('input', setDelay);
    delay.value = 150;           // browsers can restore a moved slider after a reload
    setDelay();

    const ink = color('realtime');

    loop.add('Phones', (now, delta) => {
      if (!wire.visible || !wire.width) return;

      // Until someone takes over, the dot takes a walk.
      if (!touched && !still.matches) {
        mine.x = 0.5 + 0.3 * Math.sin(now / 1150);
        mine.y = 0.55 + 0.24 * Math.sin(now / 820 + 0.6);
        put(near, mine);
      }

      if (now - lastSent >= EVERY) {
        lastSent = now - lastSent > EVERY * 3 ? now : lastSent + EVERY;
        connection.send(now, mine.x, mine.y);
      }
      for (const { sent, x, y } of connection.receive(now)) samples.push({ t: sent, x, y });

      // Smoothing plays the updates back slightly late, so there's always a next one to move toward.
      const target = connection.delay * (1 + JITTER) + EVERY * 1.3;
      lag += (target - lag) * (1 - Math.exp(-Math.min(delta, 100) / 250));
      const time = now - lag;
      while (samples.length > 2 && samples[1].t < time) samples.shift();
      if (samples.length) Object.assign(theirs, smoothing.checked ? link.smooth(samples, time) : samples[samples.length - 1]);
      put(far, theirs);

      const { g, width, height } = wire;
      const middle = height / 2;
      const from = 9;
      const to = width - 9;
      g.clearRect(0, 0, width, height);
      g.fillStyle = 'rgba(255,255,255,.2)';
      g.fillRect(from, middle - 0.75, to - from, 1.5);
      g.fillStyle = ink;
      for (const progress of connection.inFlight(now)) {
        g.beginPath();
        g.arc(from + (to - from) * progress, middle, 4, 0, Math.PI * 2);
        g.fill();
      }
      g.fillStyle = '#d0d0d8';
      g.font = `500 12px ${color('sans')}`;
      g.textAlign = 'center';
      g.fillText(connection.delay + ' ms', width / 2, middle - 14);
    });
  })();

  /* ---------- Stems ---------- */

  (function stems() {
    const box = $('stems');
    const stage = box.querySelector('[data-stage]');
    const toggle = box.querySelector('[data-separate]');
    const label = document.createElement('span');
    label.className = 'stems-mix';
    label.textContent = 'The mix';
    stage.append(label);

    const rows = music.TRACKS.map(({ id, part }, index) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'stem';
      el.tabIndex = -1;
      el.style.setProperty('--c', `var(--${id})`);
      el.style.setProperty('--i', index);
      el.setAttribute('aria-pressed', 'false');
      el.setAttribute('aria-label', `Solo the ${part.toLowerCase()}`);
      const name = document.createElement('b');
      name.textContent = part;
      const canvas = document.createElement('canvas');
      canvas.setAttribute('aria-hidden', 'true');
      el.append(name, canvas);
      el.addEventListener('click', () => {
        mixer.soloOnly(index);
        if (!mixer.playing) mixer.play();
      });
      stage.append(el);
      const row = { el, buffer: null };
      row.surface = Studio.surface(canvas, () => draw(row));
      row.ink = color(id);
      return row;
    });

    function draw({ surface, buffer, ink }) {
      if (!surface || !surface.width) return;
      const count = Math.floor(surface.width / 3);
      if (!buffer) return Studio.waveform(surface, Array(count).fill(0), ink);
      const values = [...music.peaks(buffer, count)];
      Studio.waveform(surface, values, ink, 1 / (Math.max(...values) || 1));
    }

    mixer.on('stem', (index, buffer) => {
      rows[index].buffer = buffer;
      draw(rows[index]);
    });
    mixer.on('mix', () => {
      const only = mixer.onlySolo();
      rows.forEach(({ el }, i) => {
        el.setAttribute('aria-pressed', only === i);
        el.classList.toggle('dim', only >= 0 && only !== i);
      });
    });

    function set(apart) {
      stage.classList.toggle('apart', apart);
      toggle.textContent = apart ? 'Combine stems' : 'Separate stems';
      rows.forEach(({ el }) => { el.tabIndex = apart ? 0 : -1; });
    }
    let used = false;
    toggle.addEventListener('click', () => {
      used = true;
      const apart = !stage.classList.contains('apart');
      set(apart);
      trace.mark(apart ? 'Separate' : 'Combine');
    });
    whenSeen(stage, 900, () => { if (!used) set(true); });
  })();
})((window.Studio = window.Studio || {}));
