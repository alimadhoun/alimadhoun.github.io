/*
 * The mixer's controls: timeline, waveforms, playhead, faders, and the mini player that
 * takes over once the mixer has scrolled away.
 */
(function (Studio) {
  'use strict';

  const { mixer, music, transport, loop, still } = Studio;
  const { LENGTH, BEAT, BAR, BARS, TRACKS } = music;
  const $ = (id) => document.getElementById(id);
  const root = document.documentElement;

  /* ---------- Waveforms ---------- */

  /** Draws a waveform as thin mirrored bars. `values` has one number per three pixels. */
  Studio.waveform = function ({ g, width, height }, values, ink, scale = 1) {
    g.clearRect(0, 0, width, height);
    g.fillStyle = ink;
    g.beginPath();
    values.forEach((value, i) => {
      const size = Math.max(1.5, Math.min(1, value * scale) ** 0.8 * height);
      g.roundRect(i * 3 + 0.5, (height - size) / 2, 2, size, 1);
    });
    g.fill();
  };

  const buffers = [];
  const loudest = [];

  const regions = [...document.querySelectorAll('.track')].flatMap((el, track) =>
    [...el.querySelectorAll('.region')].map((region, i) => {
      const entry = { track, bars: TRACKS[track].regions[i] };
      entry.surface = Studio.surface(region.querySelector('canvas'), () => drawRegion(entry));
      return entry;
    }));

  function drawRegion({ track, bars, surface }) {
    if (!surface || !surface.width) return;
    const count = Math.floor(surface.width / 3);
    const buffer = buffers[track];
    const values = buffer ? music.peaks(buffer, count, ...bars) : new Float32Array(count);
    const ink = Studio.lighten(Studio.color(TRACKS[track].id), 0.18);
    Studio.waveform(surface, [...values], ink, buffer ? 1 / loudest[track] : 1);
  }

  mixer.on('stem', (track, buffer) => {
    buffers[track] = buffer;
    loudest[track] = Math.max(...music.peaks(buffer, 200)) || 1;
    regions.filter((region) => region.track === track).forEach(drawRegion);
  });

  /* ---------- Playhead ---------- */

  const playhead = $('playhead');
  const tracks = $('tracks');
  const lane = document.querySelector('.lane');
  const barOut = document.querySelector('[data-bar]');
  const beatOut = document.querySelector('[data-beat]');
  const miniPlace = document.querySelector('[data-mini-place]');
  let laneWidth = 0;
  let dragging = null;
  let shownPlace = '';

  new ResizeObserver(([entry]) => {
    laneWidth = entry.contentRect.width;
    showPosition(mixer.position());
  }).observe(lane);

  function showPosition(seconds) {
    playhead.style.transform = `translateX(${((seconds / LENGTH) * laneWidth).toFixed(2)}px)`;
    const { bar, beat } = transport.place(seconds, BEAT);
    const place = `Bar ${bar}, beat ${beat}`;
    if (place === shownPlace) return;
    shownPlace = place;
    barOut.textContent = bar;
    beatOut.textContent = beat;
    miniPlace.textContent = place;
    // Left alone during playback, so a screen reader doesn't read out every beat.
    if (!mixer.playing || dragging !== null) describe(seconds);
  }

  function describe(seconds) {
    const { bar, beat } = transport.place(seconds, BEAT);
    playhead.setAttribute('aria-valuenow', (bar - 1) * 4 + beat);
    playhead.setAttribute('aria-valuetext', `Bar ${bar}, beat ${beat}`);
  }

  const secondsAt = (event) => transport.clamp(((event.clientX - lane.getBoundingClientRect().left) / laneWidth) * LENGTH, LENGTH);

  playhead.addEventListener('pointerdown', (event) => {
    if (event.button) return;
    playhead.setPointerCapture(event.pointerId);
    dragging = secondsAt(event);
  });
  playhead.addEventListener('pointermove', (event) => {
    if (dragging === null) return;
    dragging = secondsAt(event);
    showPosition(dragging);
  });
  const drop = () => {
    if (dragging === null) return;
    mixer.seek(dragging);
    dragging = null;
  };
  playhead.addEventListener('pointerup', drop);
  playhead.addEventListener('pointercancel', () => { dragging = null; });

  playhead.addEventListener('keydown', (event) => {
    const now = mixer.position();
    // A little slack, so pressing left twice in a row while playing goes back two beats, not one.
    const back = (step) => Math.max(0, (Math.ceil((now - (mixer.playing ? 0.12 : 0)) / step - 1e-6) - 1) * step);
    const ahead = (step) => (Math.floor(now / step + 1e-6) + 1) * step;
    const to = {
      ArrowLeft: () => back(event.shiftKey ? BAR : BEAT),
      ArrowDown: () => back(BEAT),
      PageDown: () => back(BAR),
      ArrowRight: () => ahead(event.shiftKey ? BAR : BEAT),
      ArrowUp: () => ahead(BEAT),
      PageUp: () => ahead(BAR),
      Home: () => 0,
      End: () => (BARS - 1) * BAR,
    }[event.key];
    if (to) mixer.seek(Math.min(to(), LENGTH - BEAT));
    else if (event.key === ' ' || event.key === 'Enter') mixer.toggle();
    else return;
    event.preventDefault();
  });

  // Click or tap anywhere on the ruler or a lane to jump there.
  for (const target of [$('ruler'), ...document.querySelectorAll('.lane')]) {
    target.addEventListener('click', (event) => mixer.seek(secondsAt(event)));
  }

  mixer.on('seek', (seconds) => {
    shownPlace = '';
    showPosition(seconds);
    describe(seconds);
  });

  /* ---------- Faders, mute and solo ---------- */

  const strips = [...document.querySelectorAll('.track')].map((el, index) => {
    const volume = el.querySelector('.range');
    const mute = el.querySelector('[data-mute]');
    const solo = el.querySelector('[data-solo]');
    volume.addEventListener('input', () => {
      volume.style.setProperty('--v', volume.value / 100);
      mixer.setVolume(index, volume.value / 100);
    });
    // Browsers can restore a moved slider after a reload. Start from the default instead.
    volume.value = transport.DEFAULT_VOLUME * 100;
    mute.addEventListener('click', () => mixer.toggleMute(index));
    solo.addEventListener('click', () => mixer.toggleSolo(index));
    return { el, mute, solo };
  });

  const listen = [...document.querySelectorAll('[data-listen]')];
  listen.forEach((button) => button.addEventListener('click', () => {
    const index = Number(button.dataset.listen);
    const alone = mixer.onlySolo() === index;
    if (!alone || mixer.playing) mixer.soloOnly(index);
    if (!mixer.playing) mixer.play();
  }));

  /* ---------- What you're hearing, in words ---------- */

  const caption = $('mixer-caption');
  const SOLO = [
    'Audio plays the beat. I build multi-track players, spectrum analysis and stem separation.',
    'Real-time plays call and reply. I build chat, live booking and location that stay in sync.',
    'Performance plays the bass. I measure first, then make things load faster and play smoother.',
    'AI plays the choir. I run models on the phone for audio, speech and language.',
  ];

  function say() {
    const only = mixer.onlySolo();
    let words = 'Press play, then solo a track to hear one skill on its own.';
    if (mixer.state === 'unavailable') words = 'This browser can’t play the mix. Everything else on the page still works.';
    else if (only >= 0) words = SOLO[only];
    else if (mixer.playing) words = 'All four tracks. Press S to hear one on its own.';
    if (caption.textContent !== words) caption.textContent = words;
  }

  mixer.on('mix', () => {
    const gains = transport.gains(mixer.tracks);
    const only = mixer.onlySolo();
    strips.forEach(({ el, mute, solo }, i) => {
      mute.setAttribute('aria-pressed', mixer.tracks[i].mute);
      solo.setAttribute('aria-pressed', mixer.tracks[i].solo);
      el.classList.toggle('silent', gains[i] === 0 && mixer.tracks[i].volume > 0);
    });
    listen.forEach((button) => button.setAttribute('aria-pressed', only === Number(button.dataset.listen)));
    say();
  });

  /* ---------- Play buttons and the mini player ---------- */

  const buttons = [...document.querySelectorAll('[data-play]')];
  const label = document.querySelector('[data-play-label]');
  const cta = $('cta');
  const mini = $('mini');
  const inView = new Set([$('mixer')]);
  let started = false;
  let patience = 0;

  function showCta(words, busy) {
    label.textContent = words;
    cta.setAttribute('aria-busy', busy);
  }

  buttons.forEach((button) => button.addEventListener('click', () => mixer.toggle()));

  // The mini player steps in once neither the main button nor the mixer is in view.
  function showMini() {
    const show = started && !inView.size;
    if (mini.hidden === !show) return;
    mini.hidden = !show;
    mini.inert = !show;
  }
  mini.inert = true;

  mixer.on('state', (state) => {
    if (state === 'playing') started = true;
    root.classList.toggle('playing', state === 'playing');
    clearTimeout(patience);
    // The music is usually ready by now, and then loading is over before anyone could read about it.
    if (state === 'loading') patience = setTimeout(showCta, 150, 'Getting ready', true);
    else showCta(state === 'playing' ? 'Pause' : 'Play the mix', false);
    buttons.forEach((button) => {
      if (button.hasAttribute('aria-label')) button.setAttribute('aria-label', state === 'playing' ? 'Pause the mix' : 'Play the mix');
      button.disabled = state === 'unavailable';
    });
    if (state === 'paused') describe(mixer.position());
    say();
    showMini();
  });

  function watch(element, rootMargin) {
    new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) inView.add(element);
      else inView.delete(element);
      showMini();
    }, { rootMargin }).observe(element);
  }
  watch(cta, '0px');
  watch($('mixer'), '-60px 0px');

  /* ---------- Every frame ---------- */

  const levels = Studio.surface(document.querySelector('.mini-levels'));
  const inks = TRACKS.map(({ id }) => Studio.lighten(Studio.color(id), 0.2));
  const band = new Float32Array(6);
  const heights = new Float32Array(4);

  loop.add('Mixer', () => {
    if (mixer.playing && dragging === null) showPosition(mixer.position());

    if (mini.hidden || !levels.width) return;
    const { g, width, height } = levels;
    g.clearRect(0, 0, width, height);
    for (let i = 0; i < 4; i++) {
      const top = mixer.bands(i, band) && !still.matches ? Math.max(...band) : 0;
      heights[i] += (top - heights[i]) * 0.3;
      const size = Math.max(4, heights[i] * height);
      g.fillStyle = inks[i];
      g.beginPath();
      g.roundRect(i * 12 + 2, height - size, 7, size, 3);
      g.fill();
    }
  });

  if (!mixer.supported) {
    buttons.forEach((button) => { button.disabled = true; });
    say();
  }
})((window.Studio = window.Studio || {}));
