/**
 * requestAnimationFrame loop with an optional fixed-timestep update.
 *
 * @param {{update?: (dt: number, time: number) => void, render?: (alpha: number, dt: number, time: number) => void, fixedHz?: number}} o
 *   With fixedHz, update(1/fixedHz) runs zero or more times per frame and render receives the
 *   interpolation factor alpha. Without it, update(dt) runs once per frame.
 * @returns {{stop: () => void}}
 */
export function startLoop({ update, render, fixedHz = 0 }) {
  let last = performance.now(), acc = 0, raf = 0, running = true;
  const step = 1 / (fixedHz || 60);
  const frame = (now) => {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.25, (now - last) / 1000);
    last = now;
    const time = now / 1000;
    if (fixedHz) {
      acc += dt;
      let n = 0;
      while (acc >= step && n++ < 10) { if (update) update(step, time); acc -= step; }
      if (n >= 10) acc = 0;
      if (render) render(acc / step, dt, time);
    } else {
      if (update) update(dt, time);
      if (render) render(1, dt, time);
    }
  };
  raf = requestAnimationFrame(frame);
  return { stop() { running = false; cancelAnimationFrame(raf); } };
}
