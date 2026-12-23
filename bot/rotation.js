/**
 * Ротация звуков: после проигрывания звук возвращается в выборку
 * только когда прозвучало 30–40 других звуков.
 */
export function createSoundRotation({ minGap = 30, maxGap = 40, rng = Math.random } = {}) {
  const low = Math.max(0, Math.floor(minGap));
  const high = Math.max(low, Math.floor(maxGap));
  let playCount = 0;
  const nextAllowed = new Map();

  function keyOf(sound) {
    // sound.group объединяет похожие мемы: пауза у них общая.
    return String(sound?.group || sound?.path || sound?.name || sound?.key || '');
  }

  function isAvailable(sound) {
    const key = keyOf(sound);
    if (!key) return true;
    return playCount >= (nextAllowed.get(key) ?? 0);
  }

  function markPlayed(sound) {
    const key = keyOf(sound);
    playCount += 1;
    const gap = low + Math.floor(rng() * (high - low + 1));
    if (key) nextAllowed.set(key, playCount + gap);
    return gap;
  }

  function pick(pool, pickRng = rng) {
    if (!Array.isArray(pool) || !pool.length) return null;
    const available = pool.filter(isAvailable);
    const list = available.length ? available : pool;
    return list[Math.floor(pickRng() * list.length)] || null;
  }

  function pausedCount(pool) {
    if (!Array.isArray(pool)) return 0;
    return pool.filter((sound) => !isAvailable(sound)).length;
  }

  function snapshot() {
    return { playCount, next: Object.fromEntries(nextAllowed) };
  }

  function restore(data) {
    if (!data || typeof data !== 'object') return;
    playCount = Math.max(0, Math.floor(Number(data.playCount) || 0));
    nextAllowed.clear();
    for (const [key, value] of Object.entries(data.next || {})) {
      const n = Number(value);
      if (Number.isFinite(n) && n > 0) nextAllowed.set(key, n);
    }
  }

  return {
    isAvailable,
    markPlayed,
    pick,
    pausedCount,
    snapshot,
    restore,
    get playCount() {
      return playCount;
    },
    get minGap() {
      return low;
    },
    get maxGap() {
      return high;
    },
  };
}
