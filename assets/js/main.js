/*
 * Navigation, panels that form as they come into view, the dock, and start-up.
 */
(function (Studio) {
  'use strict';

  const { field, mixer, loop, still, trace } = Studio;
  const root = document.documentElement;

  /* ---------- Navigation ---------- */

  const list = document.querySelector('.nav ul');
  const links = [...list.querySelectorAll('a')];
  const bubble = document.createElement('span');
  bubble.className = 'nav-bubble';
  bubble.setAttribute('aria-hidden', 'true');
  list.append(bubble);
  let current = null;

  function placeBubble() {
    const box = current && current.offsetWidth ? current : null;
    bubble.style.opacity = box ? 1 : 0;
    if (!box) return;
    bubble.style.width = box.offsetWidth + 'px';
    bubble.style.transform = `translateX(${box.offsetLeft}px)`;
  }

  function select(id) {
    current = links.find((link) => link.hash === '#' + id) || null;
    links.forEach((link) => {
      link.classList.toggle('on', link === current);
      if (link === current) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    });
    placeBubble();
  }

  // The current section is whichever one crosses the middle of the window.
  const spy = new IntersectionObserver((entries) => {
    for (const entry of entries) if (entry.isIntersecting) select(entry.target.id);
  }, { rootMargin: '-45% 0px -54% 0px' });
  document.querySelectorAll('[data-section]').forEach((section) => spy.observe(section));
  addEventListener('resize', placeBubble);
  links.forEach((link) => link.addEventListener('click', () => trace.mark(link.textContent.trim())));

  /* ---------- Content and glass appear together ---------- */

  if (!still.matches) {
    const panelOf = (el) => el.closest('[data-glass]') || el.querySelector('[data-glass]');
    const waiting = [...document.querySelectorAll('[data-reveal]')].filter((el) => el.getBoundingClientRect().top > innerHeight * 0.9);
    const seen = new Set(waiting);
    document.querySelectorAll('[data-reveal]').forEach((el) => { if (!seen.has(el)) el.classList.add('in'); });
    waiting.forEach((el) => {
      const panel = panelOf(el);
      if (panel) field.hide(panel);
    });
    root.classList.add('reveals');

    const reveal = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting, boundingClientRect } of entries) {
        // Anything already above the window, after a jump down the page, should be there too.
        if (!isIntersecting && boundingClientRect.top > 0) continue;
        target.classList.add('in');
        const panel = panelOf(target);
        if (panel) field.form(panel);
        reveal.unobserve(target);
      }
    }, { rootMargin: '0px 0px -10% 0px' });
    waiting.forEach((el) => reveal.observe(el));
  }

  /* ---------- Dock ---------- */

  const dock = document.getElementById('dock');
  const icons = [...dock.querySelectorAll('.app')];

  if (matchMedia('(hover: hover)').matches && !still.matches) {
    const GROW = 0.34;
    const middles = () => icons.map((icon) => {
      const box = icon.closest('li').getBoundingClientRect();
      return box.left + box.width / 2;
    });
    let at = [];
    const lay = (sizes) => {
      const extra = sizes.map((size) => (size - 1) * 68);
      const total = extra.reduce((a, b) => a + b, 0);
      let before = 0;
      icons.forEach((icon, i) => {
        const shift = before + extra[i] / 2 - total / 2;
        before += extra[i];
        icon.style.transform = `translateX(${shift.toFixed(1)}px) scale(${sizes[i].toFixed(3)})`;
      });
    };
    dock.addEventListener('pointerenter', () => {
      at = middles();
      icons.forEach((icon) => { icon.style.transition = 'transform .12s ease-out'; });
    });
    dock.addEventListener('pointermove', (event) => {
      if (!at.length) at = middles();
      lay(at.map((x) => 1 + GROW * Math.exp(-(((event.clientX - x) / 78) ** 2))));
    });
    dock.addEventListener('pointerleave', () => {
      icons.forEach((icon) => { icon.style.transition = 'transform .45s cubic-bezier(.3, 1.35, .5, 1)'; });
      lay(icons.map(() => 1));
    });
  }

  /* ---------- Copy the email address ---------- */

  const copy = document.getElementById('copy');
  if (navigator.clipboard) {
    copy.hidden = false;
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(copy.dataset.copy);
        copy.textContent = 'Copied';
      } catch {
        copy.textContent = 'Couldn’t copy';
      }
      setTimeout(() => { copy.textContent = 'Copy'; }, 1600);
    });
  }

  /* ---------- Start ---------- */

  field.start();
  loop.start();

  // Once the music is ready, get the slow first times over with, then start the trace.
  const rehearse = () => {
    mixer.prepare();
    Studio.rehearse(trace.start);
  };
  if (mixer.supported) {
    mixer.on('ready', rehearse);
    mixer.warmUp();
  } else {
    setTimeout(rehearse, 1000);
  }
})((window.Studio = window.Studio || {}));
