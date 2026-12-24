/*
 * The wallpaper and the glass, drawn together in one WebGL pass.
 *
 * A panel is glass because the shader knows what's behind it: it draws the same light bars
 * again, blurred, and bends them near the edge. Any element with `data-glass` becomes a panel.
 *
 * The canvas moves with the page and is redrawn around the current scroll position. A fixed
 * canvas would trail behind while scrolling, and the glass would slip off its text.
 */
(function (Studio) {
  'use strict';

  const BARS = 72;               // on a wide window; narrow ones get fewer, see resize()
  const PANELS = 12;             // most panels drawn at once
  const OVER = 140;              // extra canvas above and below the window, in CSS pixels
  const SCALES = [1, 0.75, 0.55, 0.4];

  const VERTEX = `#version 300 es
    layout(location = 0) in vec2 corner;
    void main() { gl_Position = vec4(corner, 0., 1.); }`;

  const FRAGMENT = `#version 300 es
    precision highp float;
    uniform vec2 uSize;            // canvas, in CSS pixels
    uniform float uScale;          // canvas pixels per CSS pixel
    uniform float uMiddle;         // where the bars are centered
    uniform float uReach;          // height of a full bar, from the center
    uniform float uDim;
    uniform float uCalm;           // 0 in the hero, 1 further down
    uniform float N;               // how many bars
    uniform float uColumn;         // width of the text column
    uniform vec2 uLight;
    uniform vec4 uBars[18];
    uniform vec4 uRect[${PANELS}];
    uniform vec2 uLook[${PANELS}]; // corner radius, and how far the glass has formed
    uniform int uCount;
    out vec4 color;

    const vec3 ICE = vec3(.16, .42, 1.);
    const vec3 NAVY = vec3(.018, .085, .52);

    float bar(float i) { int k = int(clamp(i, 0., N - 1.)); return uBars[k >> 2][k & 3]; }

    float erf(float x) {
      float s = sign(x), a = abs(x);
      a = 1. + (.278393 + (.230389 + .078108 * a * a) * a) * a;
      a *= a;
      return s - s / (a * a);
    }

    vec3 tint(float t) { return mix(ICE, NAVY, smoothstep(.12, .95, abs(t * 2. - 1.))); }

    // The bars at p, already blurred by sigma. Blurring a box has an exact answer, so no sampling.
    vec3 bars(vec2 p, float sigma) {
      float pitch = uSize.x / N, wide = max(pitch * .13, 1.4), x = p.x / pitch, i = floor(x), y = abs(p.y - uMiddle);
      float merged = smoothstep(.2, .52, sigma / pitch);
      vec3 c = vec3(0.);
      if (merged < 1.) {
        float qx = .7071 / max(sigma, .55), qy = .7071 / max(sigma, 1.2);
        for (int k = -1; k <= 1; k++) {
          float j = i + float(k);
          if (j < 0. || j >= N) continue;
          float h = bar(j) * uReach, dx = p.x - (j + .5) * pitch;
          float across = .5 * (erf((dx + wide) * qx) - erf((dx - wide) * qx));
          float along = .5 * (erf((h - y) * qy) + erf((h + y) * qy));
          float f = clamp(y / max(h, 1.), 0., 1.);
          c += tint((j + .5) / N) * across * along * mix(1.15, .16, f * f);
        }
        c *= 1. - merged;
      }
      // Once the blur is wider than the gaps, the bars read as one soft shape.
      float f = x - .5, j = floor(f), h = mix(bar(j), bar(j + 1.), smoothstep(0., 1., f - j)) * uReach, q = .7071 / max(sigma * 1.6, 40.);
      c += tint(p.x / uSize.x) * .5 * (erf((h - y) * q) + erf((h + y) * q)) * (2. * wide / pitch) * (merged * .95 + .42);
      return c * uDim;
    }

    // Distance to a rounded rectangle. The fourth power gives the continuous corners iOS uses.
    float panel(vec2 p, vec2 half_, float r) {
      vec2 q = abs(p) - half_ + r, o = max(q, 0.);
      o *= o;
      return min(max(q.x, q.y), 0.) + sqrt(sqrt(dot(o, o))) - r;
    }

    void main() {
      vec2 p = vec2(gl_FragCoord.x, uSize.y * uScale - gl_FragCoord.y) / uScale;
      float d = 1e3, shade = 1., formed = 0.;
      vec2 n = vec2(0.);
      for (int i = 0; i < uCount; i++) {
        vec2 half_ = uRect[i].zw * .5, q = p - uRect[i].xy - half_;
        float r = min(uLook[i].x * 1.6, min(half_.x, half_.y)), di = panel(q, half_, r);
        if (di < 1.) {
          d = di;
          formed = uLook[i].y;
          vec2 e = vec2(1., 0.);
          n = normalize(vec2(panel(q + e.xy, half_, r) - panel(q - e.xy, half_, r), panel(q + e.yx, half_, r) - panel(q - e.yx, half_, r)) + 1e-6);
        }
        shade *= 1. - .5 * uLook[i].y * exp(-max(di, 0.) / 22.);
      }
      float inside = clamp(.5 - d * uScale, 0., 1.) * smoothstep(0., .5, formed);
      vec3 c = vec3(0.);

      if (inside < 1.) {
        float edge = abs(p.x - uSize.x * .5) - uColumn * .5;
        float soft = min(1., uSize.x / 1200.);
        c = bars(p, .55) * mix(1., mix(.05, .62, smoothstep(-25. * soft, 110. * soft, edge)), uCalm) * shade;
      }
      if (inside > 0.) {
        float depth = max(-d, 0.), t = clamp(depth / 34., 0., 1.), k = 1. - t;
        float lens = (1. - sqrt(1. - k * k * .98)) * formed;
        float sigma = mix(.9, 26., smoothstep(.12, 1., t) * formed);
        vec2 bend = n * lens * 66.;
        vec3 g;
        if (k > .02) {
          // Red bends a little less than blue, which leaves a thin fringe of color.
          g = vec3(bars(p - bend * .94, sigma).r, bars(p - bend, sigma).g, bars(p - bend * 1.07, sigma).b) * (1. + .5 * lens);
        } else {
          g = bars(p, sigma);
        }
        g = mix(g, vec3(.0125, .0125, .017), .05 + .66 * smoothstep(0., 38., depth) * formed) + .0022;
        float a = dot(n, uLight);
        g += formed * smoothstep(1.25, 0., abs(d + .7)) * (.05 + .62 * pow(max(a, 0.), 3.) + .34 * pow(max(-a, 0.), 3.));
        g += formed * exp(-depth / 9.) * .05 * max(a, 0.);
        c = mix(c, g, inside);
      }

      c = pow(1. - exp(-c * 1.5), vec3(1. / 2.2)) + vec3(.012, .012, .018);
      c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) / 255.;
      color = vec4(c, 1.);
    }`;

  const root = document.documentElement;
  const canvas = document.getElementById('field');
  const intro = document.createRange();          // the words themselves, which are narrower than their box
  intro.selectNodeContents(document.querySelector('.intro'));
  let gl = null;
  let program = null;
  const at = {};

  const view = { width: 0, height: 0, tall: 0, scale: 1, page: 0, bars: BARS, introWidth: 0, introEnd: 0, mixerTop: 0 };
  let quality = 0;
  let ready = false;

  /* ---------- Panels ---------- */

  const panels = [...document.querySelectorAll('[data-glass]')].map((el) => ({ el, x: 0, y: 0, width: 0, height: 0, radius: 0, formed: 0, wanted: 1 }));
  const rects = new Float32Array(PANELS * 4);
  const looks = new Float32Array(PANELS * 2);
  let stale = true;

  // Reading scrollY while drawing would make the browser do layout early, so keep a copy.
  // Scroll events always arrive before the frame they belong to.
  let scrolledTo = 0;
  const follow = () => { scrolledTo = scrollY; };

  function measure() {
    follow();
    for (const panel of panels) {
      const box = panel.el.getBoundingClientRect();
      panel.x = box.left + scrollX;
      panel.y = box.top + scrollY;
      panel.width = box.width;
      panel.height = box.height;
      panel.radius = parseFloat(getComputedStyle(panel.el).borderTopLeftRadius) || 0;
    }
    const words = intro.getBoundingClientRect();
    view.introWidth = words.width / view.width;
    view.introEnd = words.bottom + scrollY;
    view.mixerTop = panels.find(({ el }) => el.id === 'mixer').y;
    view.page = root.scrollHeight;
    stale = false;
  }

  function resize() {
    view.width = canvas.clientWidth;
    view.tall = canvas.clientHeight;
    view.height = view.tall - OVER * 2;
    view.scale = Math.min(devicePixelRatio || 1, 2) * SCALES[quality];
    view.bars = view.width < 600 ? 36 : view.width < 1000 ? 56 : BARS;
    const width = Math.round(view.width * view.scale);
    const height = Math.round(view.tall * view.scale);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
    stale = true;
  }

  /* ---------- Bars ---------- */

  const heights = new Float32Array(BARS).fill(0.03);
  const levels = new Float32Array(BARS);
  const bands = new Float32Array(BARS / 4);
  let energy = 0;                // 0 when idle, 1 when the bars belong to the music

  function readMusic() {
    const each = view.bars / 4;
    const band = bands.subarray(0, each);
    for (let track = 0; track < 4; track++) {
      const live = Studio.mixer.bands(track, band);
      for (let i = 0; i < each; i++) {
        // The right half is mirrored, so the low notes sit at both outer edges.
        const slot = track * each + (track < 2 ? i : each - 1 - i);
        const value = live ? band[i] : 0;
        levels[slot] += (value - levels[slot]) * (value > levels[slot] ? 0.55 : 0.16);
      }
    }
  }

  /** `free` is how tall a bar can be without reaching the introduction. */
  function setBars(t, calm, pointer, free) {
    for (let i = 0; i < view.bars; i++) {
      const u = (i + 0.5) / view.bars;
      const side = Math.abs(u * 2 - 1);
      const wave = 0.6 + 0.4 * Math.sin(i * 0.83 + t * 0.7) * Math.cos(i * 0.31 - t * 0.45) + 0.12 * Math.sin(i * 2.1 + t * 1.3);
      const hero = 0.07 + 0.93 * side ** 1.35;     // low in the middle, where the headline is
      const lower = 0.34 + 0.3 * Math.sin(i * 0.21 + t * 0.12) * Math.sin(i * 0.093 - t * 0.09) + 0.3 * side ** 3;
      const idle = (hero * (1 - calm) + lower * calm) * wave;
      const music = (0.1 + levels[i] * 1.02) * (0.78 + 0.36 * wave) * ((0.2 + 0.8 * side ** 0.9) * (1 - calm) + (0.5 + 0.42 * side) * calm);
      const near = pointer < 0 ? 0 : 0.07 * Math.exp(-(((u - pointer) * view.bars) ** 2) / 14);
      let height = idle + (music - idle) * energy + near;

      // Bars under the introduction level off before they reach it. Bars beside it are free to rise.
      const beside = Math.min(1, Math.max(0, (side - view.introWidth) / 0.2));
      const under = (1 - beside * beside * (3 - 2 * beside)) * (1 - calm);
      if (under > 0.001) height = (free / under) * Math.tanh((height * under) / free);

      heights[i] = Math.min(1.2, Math.max(0.03, height));
    }
  }

  /* ---------- Drawing ---------- */

  const light = { x: 0.35, target: 0.35, pointer: -1 };
  const seen = { scroll: -1, active: 0, count: 0 };

  function draw(now, delta) {
    if (!ready) return;
    if (stale) {
      measure();
      seen.active = now;
    }

    const still = Studio.still.matches || frozen;
    const playing = Studio.mixer.playing;
    const scroll = Math.max(0, scrolledTo);
    const scrolled = scroll !== seen.scroll;
    if (scrolled) seen.active = now;

    let forming = false;
    for (const panel of panels) {
      if (panel.formed === panel.wanted) continue;
      panel.formed = still ? panel.wanted : Math.min(panel.wanted, panel.formed + delta / 700);
      forming = true;
    }

    // With nothing going on, 30 frames a second is plenty. With Reduce Motion, only draw changes.
    const busy = playing || energy > 0.01 || forming || now - seen.active < 1200;
    seen.count++;
    if (!busy && (still || seen.count % (delta < 12 ? 4 : 2))) return;
    if (still && !scrolled && !forming && now - seen.active > 100) return;
    seen.scroll = scroll;

    const moved = Math.min(1, delta / 1000);
    energy += ((playing && !still ? 1 : 0) - energy) * (1 - Math.exp(-moved * 5));
    if (energy > 0.005) readMusic();
    light.x += (light.target - light.x) * (1 - Math.exp(-moved * 4));

    const top = Math.max(0, Math.min(scroll - OVER, view.page - view.tall));
    const above = scroll - top;                      // window top, in canvas coordinates
    const calm = Math.min(1, Math.max(0, (scroll - view.height * 0.25) / (view.height * 0.6)));
    const past = Math.min(1, scroll / (view.height * 0.8));
    // The bars start out centered on the top edge of the mixer, and on the window further down.
    const middle = (view.mixerTop + 6) * (1 - past) + view.height * 0.52 * past;
    const reach = view.height * (view.width < 600 ? 0.42 : 0.56);
    const free = Math.max(0.05, (middle - (view.introEnd - scroll) - 14) / reach);
    setBars(still ? 12 : now / 1000, calm, still ? -1 : light.pointer, free);

    let count = 0;
    for (const panel of panels) {
      if (count === PANELS) break;
      const y = panel.y - top;
      if (panel.formed === 0 || !panel.height || y + panel.height < -30 || y > view.tall + 30) continue;
      rects.set([panel.x, y, panel.width, panel.height], count * 4);
      looks.set([panel.radius, panel.formed], count * 2);
      count++;
    }

    const angle = -2.2 + (light.x - 0.5) * 1.3 + Math.sin(scroll / 900) * 0.25;
    gl.uniform2f(at.uSize, view.width, view.tall);
    gl.uniform1f(at.uScale, view.scale);
    gl.uniform1f(at.uMiddle, above + middle);
    gl.uniform1f(at.uReach, reach);
    gl.uniform1f(at.uDim, 1.05 - 0.1 * past);
    gl.uniform1f(at.uCalm, calm);
    gl.uniform1f(at.N, view.bars);
    gl.uniform1f(at.uColumn, Math.min(1120, view.width - 40));
    gl.uniform2f(at.uLight, Math.cos(angle), Math.sin(angle));
    gl.uniform4fv(at.uBars, heights);
    gl.uniform4fv(at.uRect, rects);
    gl.uniform2fv(at.uLook, looks);
    gl.uniform1i(at.uCount, count);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    canvas.style.transform = `translate3d(0, ${top}px, 0)`;

    if (busy) govern(delta);
  }

  /* ---------- Quality ---------- */

  // If frames are slow, try a smaller canvas. If that doesn't help, the canvas wasn't the
  // problem (Low Power Mode caps the frame rate, for one), so go back and stop trying.
  const samples = [];
  let before = 0;
  let settled = false;
  let frozen = false;            // too slow even at the lowest quality, so the bars hold still

  function govern(delta) {
    if (settled || delta <= 0 || delta > 200) return;
    samples.push(delta);
    if (samples.length < 100) return;
    const typical = samples.sort((a, b) => a - b)[50];
    samples.length = 0;
    if (before && typical > before * 0.9) {
      quality--;
      settled = true;
    } else if (typical > 21 && quality < SCALES.length - 1) {
      before = typical;
      quality++;
    } else {
      frozen = typical > 40;
      settled = frozen;
      before = 0;
      return;
    }
    resize();
  }

  /* ---------- Starting up ---------- */

  function compile() {
    program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);

    // Compiling can take a while on some computers, so don't make the page wait for it.
    const parallel = gl.getExtension('KHR_parallel_shader_compile');
    const check = () => {
      if (parallel && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) {
        setTimeout(check, 16);
        return;
      }
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        if (!gl.isContextLost()) console.warn('Glass is off:', gl.getProgramInfoLog(program));
        return;
      }
      gl.useProgram(program);
      // One triangle, big enough to cover the canvas.
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      for (const name of ['uSize', 'uScale', 'uMiddle', 'uReach', 'uDim', 'uCalm', 'N', 'uColumn', 'uLight', 'uBars', 'uRect', 'uLook', 'uCount']) {
        at[name] = gl.getUniformLocation(program, name);
      }
      root.classList.add('field');
      ready = true;
      resize();
    };
    check();
  }

  Studio.field = {
    /** Starts the wallpaper, or leaves the plain CSS version in place if WebGL 2 is missing. */
    start() {
      gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false });
      if (!gl) return;

      canvas.addEventListener('webglcontextlost', (event) => {
        event.preventDefault();
        ready = false;
        root.classList.remove('field');
      });
      canvas.addEventListener('webglcontextrestored', compile);

      addEventListener('scroll', follow, { passive: true });
      addEventListener('resize', () => ready && resize());
      const watcher = new ResizeObserver(() => { stale = true; });
      watcher.observe(document.body);
      panels.forEach(({ el }) => watcher.observe(el));

      if (matchMedia('(hover: hover)').matches) {
        addEventListener('pointermove', (event) => {
          light.target = event.clientX / innerWidth;
          light.pointer = light.target;
          seen.active = performance.now();
        }, { passive: true });
        document.addEventListener('pointerleave', () => { light.pointer = -1; });
      }

      compile();
    },

    /** Panels start out flat and turn into glass when they come into view. */
    hide(el) {
      const panel = panels.find((p) => p.el === el);
      if (panel) panel.wanted = panel.formed = 0;
    },
    form(el) {
      const panel = panels.find((p) => p.el === el);
      if (panel) panel.wanted = 1;
    },
    get active() { return ready; },
    get quality() { return SCALES[quality]; },
  };

  Studio.loop.add('Wallpaper and glass', draw);
})((window.Studio = window.Studio || {}));
