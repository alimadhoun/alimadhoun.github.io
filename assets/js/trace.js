/*
 * The Instruments panel.
 *
 *   This page      recorded live: the loop's own frame times and script times, and the mixer's output
 *   Audio engine   the recorded run in trace-wavemixer.js
 *
 * Nothing here is made up. Every number is either measured on this device or read from the recording.
 */
(function (Studio) {
  'use strict';

  const { mixer, loop, stats, transport, music, color } = Studio;
  const $ = (id) => document.getElementById(id);

  const RULER = 26;
  const LANE = 64;
  const SPAN = 10000;            // how much of the live run is on screen, in ms
  const FONT = color('sans');
  const INK = { text: '#f5f5f7', soft: '#bcbcc7', grid: 'rgba(255,255,255,.09)', mark: '#cdb4ff', hitch: '#ff6a5e' };
  const TRACK = { audio: color('audio'), frames: color('performance'), thread: color('realtime') };

  const ms = (value, digits = 1) => (value < 1000 ? value.toFixed(digits) + ' ms' : (value / 1000).toFixed(2) + ' s');
  const clock = (time) => {
    const seconds = Math.max(0, time) / 1000;
    return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + (seconds % 60).toFixed(1).padStart(4, '0');
  };

  const grouped = (count) => String(count).replace(/\B(?=(\d{3})+$)/g, ',');

  /* ---------- Drawing pieces shared by both tabs ---------- */

  function text(g, words, x, y, { ink = INK.soft, weight = 400, size = 11, align = 'left' } = {}) {
    g.font = `${weight} ${size}px ${FONT}`;
    g.fillStyle = ink;
    g.textAlign = align;
    g.fillText(words, x, y);
  }

  function base({ g, width }, x, from, to, step) {
    g.clearRect(0, 0, width, RULER + LANE * 4);
    g.fillStyle = INK.grid;
    for (let i = 0; i < 4; i++) g.fillRect(0, RULER + i * LANE, width, 1);
    for (let t = Math.ceil(from / step) * step; t <= to; t += step) {
      const at = Math.round(x(t));
      g.fillStyle = INK.grid;
      g.fillRect(at, 12, 1, RULER + LANE * 4);
      if (t >= 0 && at < width - 40) text(g, clock(t).slice(0, 5), at + 5, 17);
    }
  }

  /** A limit or an average: dashed, with its name and number. */
  function reference({ g, width }, y, label, align = 'left') {
    g.strokeStyle = 'rgba(245,245,247,.55)';
    g.lineWidth = 1;
    g.setLineDash([6, 4]);
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(width, y);
    g.stroke();
    g.setLineDash([]);
    g.font = `400 10.5px ${FONT}`;
    const room = g.measureText(label).width + 6;
    g.fillStyle = 'rgba(9,9,14,.72)';         // keeps the label readable when a tall bar is behind it
    g.fillRect(align === 'left' ? 3 : width - 3 - room, y - 15, room, 13);
    text(g, label, align === 'left' ? 6 : width - 6, y - 5, { align, ink: '#d0d0d8', size: 10.5 });
  }

  /** A value over time: a thin line over a light wash. */
  function area({ g }, points, bottom, ink) {
    if (points.length < 2) return;
    g.beginPath();
    points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.strokeStyle = ink;
    g.lineWidth = 1.5;
    g.lineJoin = 'round';
    g.stroke();
    g.lineTo(points[points.length - 1][0], bottom);
    g.lineTo(points[0][0], bottom);
    g.closePath();
    g.globalAlpha = 0.2;
    g.fillStyle = ink;
    g.fill();
    g.globalAlpha = 1;
  }

  function column(g, x, bottom, width, height, ink) {
    if (height <= 0) return;
    const r = Math.min(width / 2, height, 3);
    g.fillStyle = ink;
    g.beginPath();
    g.roundRect(x, bottom - height, width, height, [r, r, 0, 0]);
    g.fill();
  }

  function flag(g, x, lane) {
    const y = RULER + lane * LANE;
    g.fillStyle = INK.mark;
    g.fillRect(x, y + 14, 1.5, LANE - 24);
    g.beginPath();
    g.moveTo(x, y + 14);
    g.lineTo(x + 9, y + 19);
    g.lineTo(x, y + 24);
    g.fill();
  }

  /** Flags with names. A name that would run into the next flag is left out. */
  function flags({ g, width }, list, lane) {
    let limit = width;
    for (let i = list.length - 1; i >= 0; i--) {
      const { x, label } = list[i];
      if (x > width || x < -120) continue;
      flag(g, x, lane);
      g.font = `400 11px ${FONT}`;
      if (x + 14 + g.measureText(label).width < limit - 2) text(g, label, x + 13, RULER + lane * LANE + 23, { ink: INK.text });
      limit = x;
    }
  }

  /** The inspection head: a line across every lane, and one box with every value at that moment. */
  function head(surface, x, title, rows) {
    const { g, width } = surface;
    g.fillStyle = 'rgba(245,245,247,.85)';
    g.fillRect(Math.round(x), RULER - 6, 1, LANE * 4 + 6);

    g.font = `600 12px ${FONT}`;
    const valueWidth = Math.max(...rows.map(([value]) => g.measureText(value).width));
    g.font = `400 12px ${FONT}`;
    const labelWidth = Math.max(...rows.map(([, label]) => g.measureText(label).width));
    const w = Math.max(valueWidth + labelWidth + 48, 118);
    const h = rows.length * 18 + 32;
    const left = x + 12 + w > width ? Math.max(4, x - 12 - w) : x + 12;
    const top = RULER + 8;
    g.fillStyle = 'rgba(30,31,40,.96)';
    g.strokeStyle = 'rgba(255,255,255,.22)';
    g.lineWidth = 1;
    g.beginPath();
    g.roundRect(left + 0.5, top + 0.5, w, h, 11);
    g.fill();
    g.stroke();
    text(g, title, left + 12, top + 19);
    rows.forEach(([value, label, ink], i) => {
      const y = top + 38 + i * 18;
      g.fillStyle = ink;
      g.fillRect(left + 12, y - 5, 11, 2.5);
      text(g, value, left + 30, y, { ink: INK.text, weight: 600, size: 12 });
      text(g, label, left + 36 + valueWidth, y, { size: 12 });
    });
  }

  /** Lets the pointer or the arrow keys pick a moment. `head.x` is null when nothing is picked. */
  function picker(canvas, changed) {
    const picked = { x: null };
    const set = (x) => {
      picked.x = x === null ? null : Math.min(Math.max(x, 0), canvas.clientWidth - 1);
      changed();
    };
    const move = (event) => set(event.clientX - canvas.getBoundingClientRect().left);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerdown', move);
    canvas.addEventListener('pointerleave', () => set(null));
    canvas.addEventListener('blur', () => set(null));
    canvas.addEventListener('keydown', (event) => {
      const step = { ArrowLeft: -9, ArrowRight: 9 }[event.key];
      if (step) set((picked.x ?? canvas.clientWidth / 2) + step * (event.shiftKey ? 5 : 1));
      else if (event.key === 'Escape') set(null);
      else return;
      event.preventDefault();
    });
    return picked;
  }

  /* ---------- This page ---------- */

  const SIZE = 4096;
  const ring = { time: new Float64Array(SIZE), delta: new Float32Array(SIZE), script: new Float32Array(SIZE), level: new Float32Array(SIZE), head: 0 };
  const run = { recording: true, origin: 0, end: 0, count: 0, sum: 0, longest: 0, hitches: 0, marks: [], refresh: 1000 / 60, skip: true };
  const costs = new Map();

  // Loading the page and making the music have their own costs. The run starts after that,
  // or as soon as someone presses something or scrolls to the trace.
  let settled = false;

  function begin(now) {
    Object.assign(run, { origin: now, end: now, count: 0, sum: 0, longest: 0, hitches: 0, marks: [], skip: true });
    ring.head = 0;
    ring.time.fill(0);
    costs.clear();
  }

  function mark(label) {
    if (!run.recording) return;
    settled = true;
    run.marks.push({ time: performance.now(), label });
    if (run.marks.length > 60) run.marks.shift();
  }

  /** Calls `use(index)` for each recorded frame since `from`, oldest first. */
  function since(from, use) {
    const filled = Math.min(ring.head, SIZE);
    let start = ring.head - filled;
    // Binary search, because this runs every frame.
    let low = start;
    let high = ring.head;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (ring.time[middle % SIZE] < from) low = middle + 1;
      else high = middle;
    }
    for (start = low; start < ring.head; start++) use(start % SIZE);
  }

  loop.watch((now, delta, script, parts) => {
    if (!run.recording || !settled) return;
    if (!run.origin) {
      const { marks } = run;
      begin(now);
      run.marks = marks;
    }
    run.end = now;
    // The first frame, and the first one after the tab was hidden, have no fair starting point.
    if (run.skip) {
      run.skip = false;
      return;
    }
    const slot = ring.head++ % SIZE;
    ring.time[slot] = now;
    ring.delta[slot] = delta;
    ring.script[slot] = script;
    ring.level[slot] = mixer.level();

    if (run.count % 60 === 30) {
      const recent = [];
      since(now - 2000, (i) => recent.push(ring.delta[i]));
      run.refresh = stats.refresh(recent);
    }
    run.count++;
    run.sum += delta;
    run.longest = Math.max(run.longest, delta);
    if (stats.isHitch(delta, run.refresh)) run.hitches++;

    for (const part of parts) {
      const entry = costs.get(part.name) || { sum: 0, count: 0, shown: 0 };
      entry.sum += part.cost;
      entry.count++;
      costs.set(part.name, entry);
    }
  });

  document.addEventListener('visibilitychange', () => { run.skip = true; });

  const live = Studio.surface($('trace-live'), () => { live.dirty = true; });
  const livePick = picker(live.canvas, () => { live.dirty = true; });

  const decibels = (level) => (level > 0.0001 ? 20 * Math.log10(level) : -80);
  let threadTop = 4;

  function drawLive() {
    const { g, width } = live;
    const end = run.end;
    const from = end - SPAN;
    const x = (time) => width - ((end - time) / SPAN) * width;
    base(live, (t) => x(t + run.origin), from - run.origin, end - run.origin, width < 420 ? 4000 : 2000);

    // One column per three pixels, fixed in time so they don't shimmer as they scroll.
    const slot = SPAN / (width / 3);
    const columns = new Map();
    const long = [];               // frames longer than a column, drawn as wide as they lasted
    since(from - slot, (i) => {
      const key = Math.floor(ring.time[i] / slot);
      const c = columns.get(key) || { delta: 0, script: 0, level: 0 };
      if (ring.delta[i] > slot * 1.5) long.push([ring.time[i], ring.delta[i]]);
      else c.delta = Math.max(c.delta, ring.delta[i]);
      c.script = Math.max(c.script, ring.script[i]);
      c.level = Math.max(c.level, ring.level[i]);
      columns.set(key, c);
    });

    flags(live, run.marks.map(({ time, label }) => ({ x: x(time), label })), 0);

    // Frames
    const framesBottom = RULER + LANE * 2;
    const tall = LANE - 12;
    const top = run.refresh * 3;
    let worst = null;
    const thread = [];
    const sound = [];
    const threadBottom = RULER + LANE * 3;
    const soundBottom = RULER + LANE * 4;
    let threadMost = 0;
    let loudest = 0;
    for (const [key, c] of columns) {
      threadMost = Math.max(threadMost, c.script);
      loudest = Math.max(loudest, c.level);
      const at = x(key * slot);
      const hitch = stats.isHitch(c.delta, run.refresh);
      column(g, at, framesBottom, 2, (Math.min(c.delta, top) / top) * tall, hitch ? INK.hitch : TRACK.frames);
      if (hitch && at > 0 && (!worst || c.delta > worst.delta)) worst = { x: at, delta: c.delta };
    }
    for (const [time, delta] of long) {
      const at = x(time - delta);
      column(g, at, framesBottom, Math.max(2, x(time) - at - 1), (Math.min(delta, top) / top) * tall, INK.hitch);
      if (x(time) > 0 && (!worst || delta > worst.delta)) worst = { x: x(time), delta };
    }
    reference(live, framesBottom - tall / 3, ms(run.refresh) + ', ' + Math.round(1000 / run.refresh) + ' Hz');
    if (worst) {
      const words = 'Hitch, ' + ms(worst.delta, 0);
      g.font = `600 11px ${FONT}`;
      const room = worst.x + 8 + g.measureText(words).width < width;
      text(g, words, worst.x + (room ? 6 : -4), framesBottom - LANE + 14, { ink: INK.text, weight: 600, align: room ? 'left' : 'right' });
    }

    // Main thread
    const wanted = [2, 4, 8, 16, 32, 64].find((v) => v >= threadMost) || 64;
    threadTop = wanted > threadTop || wanted < threadTop / 2 ? wanted : threadTop;
    for (const [key, c] of columns) {
      thread.push([x(key * slot), threadBottom - 1 - (Math.min(c.script, threadTop) / threadTop) * (tall - 4)]);
      sound.push([x(key * slot), soundBottom - 1 - Math.max(0, (decibels(c.level) + 48) / 44) * (tall - 4)]);
    }
    area(live, thread, threadBottom, TRACK.thread);
    text(g, threadTop + ' ms', 6, threadBottom - LANE + 15, { size: 10.5 });

    // Audio
    if (loudest > 0.0005) area(live, sound, soundBottom, TRACK.audio);
    else text(g, mixer.state === 'unavailable' ? 'No Web Audio in this browser' : 'Silent until you press play', 6, soundBottom - LANE / 2 + 4);

    if (livePick.x !== null && ring.head) {
      const time = end - ((width - livePick.x) / width) * SPAN;
      let nearest = -1;
      since(time - 200, (i) => {
        if (nearest < 0 || Math.abs(ring.time[i] - time) < Math.abs(ring.time[nearest] - time)) nearest = i;
      });
      if (nearest >= 0 && Math.abs(ring.time[nearest] - time) < 200) {
        const level = ring.level[nearest];
        head(live, livePick.x, clock(ring.time[nearest] - run.origin), [
          [ms(ring.delta[nearest]), 'frame', TRACK.frames],
          [ms(ring.script[nearest]), 'script', TRACK.thread],
          [level > 0.0005 ? decibels(level).toFixed(0) + ' dB' : 'Silent', 'audio', TRACK.audio],
        ]);
      }
    }
  }

  const totals = Object.fromEntries([...document.querySelectorAll('[data-total]')].map((el) => [el.dataset.total, el]));
  const heaviest = $('heaviest');
  let lastTotals = 0;
  let lastTable = 0;

  function writeTotals(now) {
    if (now - lastTotals < 250) return;
    lastTotals = now;
    $('trace-clock').textContent = clock(run.end - run.origin);
    totals.count.textContent = grouped(run.count);
    totals.average.textContent = ms(run.count ? run.sum / run.count : 0);
    totals.longest.textContent = ms(run.longest);
    totals.hitches.textContent = grouped(run.hitches);
    totals.hitches.previousElementSibling.textContent = run.hitches === 1 ? 'hitch' : 'hitches';
  }

  function writeTable(now) {
    if (now - lastTable < 1000) return;
    lastTable = now;
    const list = [...costs].map(([name, entry]) => {
      const average = entry.count ? entry.sum / entry.count : 0;
      // Ease between readings so rows don't jump around.
      entry.shown = entry.shown ? entry.shown + (average - entry.shown) * 0.5 : average;
      entry.sum = entry.count = 0;
      return { name, cost: entry.shown };
    }).filter((row) => row.cost >= 0.005).sort((a, b) => b.cost - a.cost).slice(0, 4);
    const most = Math.max(...list.map((row) => row.cost), 0.001);
    heaviest.replaceChildren(...list.map(({ name, cost }) => {
      const row = document.createElement('tr');
      const th = document.createElement('th');
      th.scope = 'row';
      th.textContent = name;
      const td = document.createElement('td');
      const bar = document.createElement('span');
      const fill = document.createElement('i');
      fill.style.setProperty('--share', (cost / most).toFixed(3));
      bar.append(fill, ms(cost, 2));
      td.append(bar);
      row.append(th, td);
      return row;
    }));
  }

  /* ---------- Audio engine ---------- */

  const recording = Studio.recording;
  const seeks = recording.calls.filter(([, label]) => label.startsWith('seek')).map(([, , took]) => took).sort((a, b) => a - b);
  const stopped = recording.calls.find(([, label]) => label === 'stop')[0];
  const firstPlay = recording.calls[0];
  // The engine starts in the first window after play. The average covers everything from there to stop.
  const steady = recording.cpu.filter(([time]) => time > firstPlay[0] + 200 && time <= stopped).map(([, share]) => share);
  const facts = {
    play: firstPlay[2],
    seek: (seeks[seeks.length / 2 - 1] + seeks[seeks.length / 2]) / 2,
    longestSeek: seeks[seeks.length - 1],
    cpu: steady.reduce((a, b) => a + b, 0) / steady.length,
    offset: Math.max(...recording.offsets.map(([, frames]) => frames)),
    checks: recording.offsets.length,
  };

  const recorded = Studio.surface($('trace-recorded'), drawRecorded);
  const recordedPick = picker(recorded.canvas, drawRecorded);

  function drawRecorded() {
    if (!recorded || !recorded.width) return;
    const { g, width } = recorded;
    const x = (time) => (time / recording.length) * width;
    const wide = width > 560;
    base(recorded, x, 0, recording.length, wide ? 1000 : 3000);

    flags(recorded, recording.calls.map(([time, label]) => ({ x: x(time), label })), 0);

    const cpuBottom = RULER + LANE * 2;
    const cpuTop = 20;
    const tall = LANE - 12;
    const bar = Math.max(2, width / 94 - 2);
    let spike = recording.cpu[0];
    for (const entry of recording.cpu) {
      if (entry[1] > spike[1]) spike = entry;
      column(g, x(entry[0] - 100), cpuBottom, bar, (entry[1] / cpuTop) * tall, TRACK.thread);
    }
    text(g, spike[1].toFixed(1) + '% as the engine starts', x(spike[0]) + 6, cpuBottom - (spike[1] / cpuTop) * tall + 9, { ink: INK.text });
    reference(recorded, cpuBottom - (facts.cpu / cpuTop) * tall, facts.cpu.toFixed(1) + '% average', 'right');

    const callBottom = RULER + LANE * 3;
    for (const [time, , took] of recording.calls) {
      const height = (took / 45) * tall;
      column(g, x(time) - 4, callBottom, 8, height, TRACK.frames);
      if (took === facts.play || took === facts.longestSeek) text(g, ms(took), x(time) + 9, callBottom - height + 9, { ink: INK.text });
    }

    const zero = RULER + LANE * 3.62;
    g.fillStyle = TRACK.audio;
    g.fillRect(x(recording.offsets[0][0]), zero - 1, x(stopped) - x(recording.offsets[0][0]), 2);
    text(g, `${facts.offset} frames in all ${facts.checks} checks`, x(recording.offsets[0][0]), zero - 10, { ink: INK.text });

    if (recordedPick.x !== null) {
      const time = (recordedPick.x / width) * recording.length;
      const closest = (list) => list.reduce((a, b) => (Math.abs(b[0] - time) < Math.abs(a[0] - time) ? b : a));
      const cpu = recording.cpu.find(([t]) => t >= time) || recording.cpu[recording.cpu.length - 1];
      const call = closest(recording.calls);
      const check = closest(recording.offsets);
      const rows = [[cpu[1].toFixed(1) + '%', 'CPU', TRACK.thread]];
      if (Math.abs(call[0] - time) < 130) rows.unshift([ms(call[2]), call[1], TRACK.frames]);
      if (Math.abs(check[0] - time) < 100) rows.push([check[1] + ' frames', 'apart', TRACK.audio]);
      head(recorded, recordedPick.x, clock(time), rows);
    }
  }

  function writeRecorded() {
    const list = [
      [ms(facts.play), 'first play, engine start included'],
      [ms(facts.seek), `median of ${seeks.length} seeks`],
      [facts.cpu.toFixed(1) + '%', 'average CPU while playing'],
      [facts.offset + ' frames', 'between tracks'],
    ];
    $('recorded-totals').replaceChildren(...list.map(([value, label]) => {
      const row = document.createElement('div');
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = label;
      dd.textContent = value;
      row.append(dt, dd);
      return row;
    }));

    // The same calls as a table, for anyone who can't see the timeline.
    const table = document.createElement('table');
    table.className = 'sr';
    table.createCaption().textContent = 'How long each player call took';
    for (const [time, label, took] of recording.calls) {
      const row = table.insertRow();
      row.insertCell().textContent = clock(time);
      row.insertCell().textContent = label;
      row.insertCell().textContent = ms(took);
    }
    $('trace-wavemixer').append(table);
  }

  /* ---------- Controls ---------- */

  const tabs = [...document.querySelectorAll('.trace [role="tab"]')];
  const record = $('record');

  function show(tab) {
    tabs.forEach((other) => {
      const on = other === tab;
      other.setAttribute('aria-selected', on);
      other.tabIndex = on ? 0 : -1;
      $(other.getAttribute('aria-controls')).hidden = !on;
    });
    const isLive = tab.id === 'tab-page';
    record.hidden = !isLive;
    if (!isLive) $('trace-clock').textContent = `Recorded, ${(recording.length / 1000).toFixed(1)} s`;
    lastTotals = 0;
    live.dirty = true;
  }

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => show(tab));
    tab.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const next = tabs[(i + 1) % tabs.length];
      show(next);
      next.focus();
    });
  });

  record.addEventListener('click', () => {
    run.recording = !run.recording;
    record.setAttribute('aria-pressed', run.recording);
    if (run.recording) begin(performance.now());
    live.dirty = true;
  });

  /* ---------- Points of interest ---------- */

  mixer.on('state', (state) => {
    if (state === 'playing') mark('Play');
    if (state === 'paused') mark('Pause');
  });
  mixer.on('seek', (seconds) => {
    const { bar, beat } = transport.place(seconds, music.BEAT);
    mark(`Seek ${bar}.${beat}`);
  });
  mixer.on('mix', (what, index) => {
    if (what === 'volume') return;
    const track = mixer.tracks[index];
    mark((track[what] ? '' : 'Un') + (track[what] ? what[0].toUpperCase() + what.slice(1) : what) + ' ' + track.name);
  });
  // Anything else you press shows up too, unless it already left a more specific mark.
  document.addEventListener('click', (event) => {
    if (event.target.closest && event.target.closest('#record')) return;
    const count = run.marks.length ? run.marks[run.marks.length - 1] : null;
    setTimeout(() => {
      const latest = run.marks.length ? run.marks[run.marks.length - 1] : null;
      if (latest === count) mark(event.pointerType === 'touch' ? 'Tap' : 'Click');
    });
  }, true);

  Studio.trace = {
    mark,
    start() { settled = true; },
  };
  writeRecorded();

  loop.add('This trace', (now) => {
    if (!live.visible || !live.width || $('trace-page').hidden) return;
    if (live.onScreen) settled = true;
    if (run.recording) {
      drawLive();
      writeTotals(now);
      writeTable(now);
    } else if (live.dirty) {
      drawLive();
    }
    live.dirty = false;
  });
})((window.Studio = window.Studio || {}));
