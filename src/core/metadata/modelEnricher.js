import fs from 'node:fs';
import path from 'node:path';

const catalogPath = path.resolve('src/config/model-catalog.json');
const catalog = fs.existsSync(catalogPath)
  ? JSON.parse(fs.readFileSync(catalogPath, 'utf8').replace(/^\uFEFF/, ''))
  : { series: {} };

export function detectModelCategory(modelId = '') {
  const id = String(modelId).toLowerCase();
  if (/embed|embedding|rerank|guard|shield|moderation|detector/.test(id)) return 'non-chat';
  if (/coder|code|starcoder|deepseek-coder|qwen-coder|devstral|codestral|swe/.test(id)) return 'code';
  if (/vision|vl|image|flux|sdxl|dall-e|imagen|midjourney/.test(id)) return 'image';
  if (/whisper|audio|tts|stt|speech|voice/.test(id)) return 'audio';
  if (/video|sora|veo|kling|runway|luma/.test(id)) return 'video';
  return 'general';
}

export function enrichModel(model) {
  const id = typeof model === 'string' ? model : model.id;
  const base = typeof model === 'string' ? { id } : { ...model };
  const seriesEntry = Object.entries(catalog.series || {}).find(([prefix]) =>
    id.toLowerCase().startsWith(prefix.toLowerCase())
  )?.[1] || {};

  return {
    id,
    object: 'model',
    created: base.created || 1700000000,
    owned_by: base.provider || seriesEntry.provider || 'gate2gether',
    provider: base.provider || seriesEntry.provider || 'gate2gether',
    category: base.category || seriesEntry.category || detectModelCategory(id),
    enabled: base.enabled !== false,
    maxInputTokens: base.maxInputTokens || seriesEntry.maxInputTokens || 128000,
    maxOutputTokens: base.maxOutputTokens || seriesEntry.maxOutputTokens || 8192,
    endpoint: base.endpoint || seriesEntry.endpoint || null,
    lastHealth: base.lastHealth || null
  };
}

export function enrichModelList(models = []) {
  return models.map(enrichModel);
}