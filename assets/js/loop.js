/*
 * One animation loop for the whole page. Every part is timed as it runs,
 * and those times are what the "This page" trace shows.
 */
(function (Studio) {
  'use strict';

  const parts = [];
  const watchers = [];
  let last = 0;

  function tick(now) {
    requestAnimationFrame(tick);
    const delta = last ? now - last : 0;
    last = now;

    const began = performance.now();
    let mark = began;
    for (const part of parts) {
      if (part.broken) continue;
      try {
        part.run(now, delta);
      } catch (error) {
        // One broken demo shouldn't take the others down.
        part.broken = true;
        console.error(part.name, error);
      }
      const done = performance.now();
      part.cost = done - mark;
      mark = done;
    }
    for (const watch of watchers) watch(now, delta, mark - began, parts);
  }

  Studio.loop = {
    /** Runs `run(now, delta)` every frame and records how long it took under `name`. */
    add(name, run) {
      parts.push({ name, run, cost: 0, broken: false });
    },
    /** Calls `watch(now, delta, script, parts)` after everything else, every frame. */
    watch(fn) {
      watchers.push(fn);
    },
    start() {
      requestAnimationFrame(tick);
    },
  };

  const surfaces = [];

  /**
   * A 2D canvas that stays sharp when it's resized and knows whether it's on screen.
   * `onchange` runs after a resize, so still drawings can redraw themselves.
   */
  Studio.surface = function (canvas, onchange) {
    const surface = {
      canvas, g: canvas.getContext('2d'), width: 0, height: 0, onScreen: false, rehearsing: false,
      get visible() { return this.onScreen || this.rehearsing; },
    };
    surfaces.push(surface);
    new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (!width || !height) return;
      const scale = Math.min(devicePixelRatio || 1, 3);
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      surface.g.setTransform(scale, 0, 0, scale, 0, 0);
      surface.width = width;
      surface.height = height;
      if (onchange) onchange(surface);
    }).observe(canvas);
    new IntersectionObserver((entries) => {
      surface.onScreen = entries[entries.length - 1].isIntersecting;
    }, { rootMargin: '60px' }).observe(canvas);
    return surface;
  };

  /**
   * Draws every canvas a few times before anyone sees it, then calls `done`. Fonts and canvases
   * are slowest the first time, and that shouldn't happen while someone is scrolling.
   */
  Studio.rehearse = function (done) {
    const next = (i) => {
      if (i === surfaces.length) return done();
      surfaces[i].rehearsing = true;
      setTimeout(() => {
        surfaces[i].rehearsing = false;
        next(i + 1);
      }, 50);
    };
    next(0);
  };

  const styles = getComputedStyle(document.documentElement);
  /** A color from the stylesheet, by its custom property name. */
  Studio.color = (name) => styles.getPropertyValue('--' + name).trim();

  /** A #rrggbb color moved toward white. Some canvases don't understand CSS color-mix(). */
  Studio.lighten = (hex, amount) => {
    const channel = (at) => {
      const value = parseInt(hex.slice(at, at + 2), 16);
      return Math.round(value + (255 - value) * amount);
    };
    return `rgb(${channel(1)}, ${channel(3)}, ${channel(5)})`;
  };

  Studio.still = matchMedia('(prefers-reduced-motion: reduce)');
})((window.Studio = window.Studio || {}));
