export function createReactionGuard({
  windowMs = 102_000,
  threshold = 3,
  cooldownMs = 102_000,
  now = () => Date.now(),
} = {}) {
  const hits = new Map();
  const cooldownUntil = new Map();

  function hit(userId) {
    const id = String(userId);
    const t = now();
    if (t < (cooldownUntil.get(id) || 0)) return null;

    const times = (hits.get(id) || []).filter((x) => t - x < windowMs);
    times.push(t);
    if (times.length > threshold) {
      hits.delete(id);
      cooldownUntil.set(id, t + cooldownMs);
      return 'warn';
    }
    hits.set(id, times);
    return null;
  }

  function reset(userId) {
    hits.delete(String(userId));
  }

  return { hit, reset };
}
