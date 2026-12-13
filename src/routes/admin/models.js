import fs from 'node:fs';
import path from 'node:path';
import { enrichModelList } from '../../core/metadata/modelEnricher.js';

const configPath = path.resolve('config/models.local.json');

function loadLocalConfig() {
  if (!fs.existsSync(configPath)) {
    return { models: [] };
  }
  const raw = fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

function saveLocalConfig(data) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(data, null, 2), 'utf8');
}

async function checkSingleModel(model) {
  const start = Date.now();
  const baseUrl = model.endpoint || process.env.UPSTREAM_BASE_URL || '';

  if (!baseUrl) {
    return {
      status: 'healthy',
      latencyMs: Date.now() - start,
      reason: 'OK (no upstream endpoint configured yet)',
      checkedAt: new Date().toISOString()
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/models`, {
      signal: controller.signal
    });
    clearTimeout(timer);

    return {
      status: res.ok ? 'healthy' : 'dead',
      latencyMs: Date.now() - start,
      reason: res.ok ? 'OK' : `HTTP ${res.status}`,
      checkedAt: new Date().toISOString()
    };
  } catch (err) {
    return {
      status: 'dead',
      latencyMs: Date.now() - start,
      reason: err?.name === 'AbortError' ? 'Timeout' : (err?.message || 'Unreachable'),
      checkedAt: new Date().toISOString()
    };
  }
}

export default async function adminRoutes(fastify) {
  fastify.get('/api/admin/models', async () => {
    const cfg = loadLocalConfig();
    const models = enrichModelList(cfg.models || []);
    return { models };
  });

  fastify.post('/api/admin/models/toggle', async (req, reply) => {
    const { id, enabled } = req.body || {};
    if (!id || typeof enabled !== 'boolean') {
      return reply.code(400).send({ error: 'id (string) and enabled (boolean) are required' });
    }

    const cfg = loadLocalConfig();
    const models = cfg.models || [];
    const target = models.find((m) => m.id === id);

    if (!target) {
      return reply.code(404).send({ error: `Model not found: ${id}` });
    }

    target.enabled = enabled;
    cfg.models = models;
    saveLocalConfig(cfg);

    return { ok: true, id, enabled, models: enrichModelList(cfg.models) };
  });

  fastify.post('/api/admin/health-check', async () => {
    const cfg = loadLocalConfig();
    const enriched = enrichModelList(cfg.models || []);

    const updated = [];
    for (const model of enriched) {
      if (model.category === 'non-chat') {
        updated.push({
          ...model,
          enabled: false,
          lastHealth: {
            status: 'dead',
            latencyMs: 0,
            reason: 'Auto-disabled non-chat model',
            checkedAt: new Date().toISOString()
          }
        });
        continue;
      }

      const health = await checkSingleModel(model);
      const shouldDisable = health.status === 'dead' && !model.endpoint;
      updated.push({
        ...model,
        enabled: shouldDisable ? false : model.enabled,
        lastHealth: health
      });
    }

    cfg.models = updated;
    saveLocalConfig(cfg);

    return { models: updated };
  });
}