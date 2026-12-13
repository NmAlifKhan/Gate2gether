const poolCursors = new Map();

const POOL_TO_CATEGORY = {
  'auto-code': 'code',
  'auto-image': 'image',
  'auto-audio': 'audio',
  'auto-video': 'video',
  'auto-chat': 'general',
  'auto': 'general'
};

export function resolveCategoryFromModel(requestedModel = 'auto-chat') {
  const normalized = String(requestedModel || 'auto-chat').trim().toLowerCase();
  return {
    requestedModel: requestedModel || 'auto-chat',
    normalizedModel: normalized,
    isAutoPool: Object.prototype.hasOwnProperty.call(POOL_TO_CATEGORY, normalized),
    targetCategory: POOL_TO_CATEGORY[normalized] || null
  };
}

export function selectModelForRequest(models = [], requestedModel = 'auto-chat') {
  const { normalizedModel, isAutoPool, targetCategory } = resolveCategoryFromModel(requestedModel);

  const activeModels = models.filter(
    (m) => m && m.enabled !== false && m.category !== 'non-chat' && m.lastHealth?.status !== 'dead'
  );

  if (!isAutoPool) {
    const exact = activeModels.find((m) => m.id.toLowerCase() === normalizedModel);
    if (!exact) {
      return {
        ok: false,
        error: `Requested model "${requestedModel}" is not found, disabled, or unhealthy.`,
        pool: normalizedModel,
        candidates: []
      };
    }
    return {
      ok: true,
      pool: exact.category || 'general',
      selectedModel: exact,
      candidates: [exact]
    };
  }

  let candidates = activeModels.filter((m) => (m.category || 'general') === targetCategory);

  if (candidates.length === 0 && targetCategory === 'general') {
    candidates = activeModels;
  }

  if (candidates.length === 0) {
    return {
      ok: false,
      error: `No healthy/enabled models available in pool "${normalizedModel}" (category: ${targetCategory}).`,
      pool: normalizedModel,
      candidates: []
    };
  }

  const cursorKey = `${normalizedModel}:${targetCategory}`;
  const currentIndex = poolCursors.get(cursorKey) ?? 0;
  const selectedModel = candidates[currentIndex % candidates.length];
  poolCursors.set(cursorKey, (currentIndex + 1) % candidates.length);

  return {
    ok: true,
    pool: normalizedModel,
    selectedModel,
    candidateIndex: currentIndex % candidates.length,
    candidates
  };
}