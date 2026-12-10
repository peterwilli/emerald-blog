export function createFrameCadence(fps) {
  const interval = 1000 / fps;
  let nextFrame;
  let windowStart;
  let frames = 0;
  let misses = 0;

  return {
    shouldRender(time) {
      nextFrame ??= time;
      windowStart ??= time + 1000;
      if (time + 1 < nextFrame) return false;

      const intervals = Math.floor((time + 1 - nextFrame) / interval) + 1;
      nextFrame += interval * intervals;
      return true;
    },
    isTooSlow(completedAt) {
      if (completedAt < windowStart) return false;

      frames++;
      const elapsed = completedAt - windowStart;
      if (elapsed < 2000) return false;

      misses = frames * 1000 / elapsed < fps * 0.8 ? misses + 1 : 0;
      windowStart = completedAt;
      frames = 0;
      return misses >= 2;
    },
  };
}
