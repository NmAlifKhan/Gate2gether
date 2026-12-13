import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';

const root = process.cwd();
const distDir = path.join(root, 'dist', 'win-exe');
fs.mkdirSync(distDir, { recursive: true });

const uiHtml = fs.existsSync(path.join(root, 'ui', 'index.html'))
  ? fs.readFileSync(path.join(root, 'ui', 'index.html'), 'utf8').replace(/^\uFEFF/, '')
  : '<h1>Gate2gether</h1>';

const defaultCfg = fs.existsSync(path.join(root, 'config', 'default.json'))
  ? fs.readFileSync(path.join(root, 'config', 'default.json'), 'utf8').replace(/^\uFEFF/, '')
  : JSON.stringify({ server: { host: '127.0.0.1', port: 31416 } });

const enricherPath = JSON.stringify(path.join(root, 'src', 'core', 'metadata', 'modelEnricher.js'));
const routerPath = JSON.stringify(path.join(root, 'src', 'core', 'routing', 'poolRouter.js'));

const entryCode = `
import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { enrichModelList } from ${enricherPath};
import { selectModelForRequest } from ${routerPath};

const EMBEDDED_UI = ${JSON.stringify(uiHtml)};
const EMBEDDED_DEFAULT_CFG = ${JSON.stringify(defaultCfg)};

function getAppBaseDir() {
  return path.basename(process.execPath).toLowerCase().includes('gate2gether')
    ? path.dirname(process.execPath)
    : process.cwd();
}

function resolveConfigFile(relPath) {
  const exeSide = path.join(getAppBaseDir(), relPath);
  if (fs.existsSync(exeSide)) return exeSide;
  return path.resolve(relPath);
}

function loadLocalConfig() {
  const cfgPath = resolveConfigFile('config/models.local.json');
  if (!fs.existsSync(cfgPath)) return { models: [] };
  const raw = fs.readFileSync(cfgPath, 'utf8').replace(/^\\uFEFF/, '');
  return JSON.parse(raw);
}

function saveLocalConfig(data) {
  const cfgPath = path.join(getAppBaseDir(), 'config', 'models.local.json');
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.writeFileSync(cfgPath, JSON.stringify(data, null, 2), 'utf8');
}

function loadProvidersConfig() {
  const provPath = path.join(getAppBaseDir(), 'config', 'providers.local.json');
  if (!fs.existsSync(provPath)) {
    return { providers: [], todayDate: new Date().toISOString().slice(0, 10) };
  }
  const raw = fs.readFileSync(provPath, 'utf8').replace(/^\\uFEFF/, '');
  const parsed = JSON.parse(raw);
  const today = new Date().toISOString().slice(0, 10);
  const list = Array.isArray(parsed.providers) ? parsed.providers : [];
  if (parsed.todayDate !== today) {
    for (const p of list) p.todayUsedTokens = 0;
    parsed.todayDate = today;
  }
  return { providers: list, todayDate: today };
}

function saveProvidersConfig(data) {
  const provPath = path.join(getAppBaseDir(), 'config', 'providers.local.json');
  fs.mkdirSync(path.dirname(provPath), { recursive: true });
  fs.writeFileSync(provPath, JSON.stringify(data, null, 2), 'utf8');
}

function computeTokenSummary(providers) {
  const activeProviders = (providers || []).filter((p) => p.enabled !== false);
  const totalPool = activeProviders.reduce((acc, p) => acc + (Number(p.quotaTokens) || 0), 0);
  const usedTokens = activeProviders.reduce((acc, p) => acc + (Number(p.usedTokens) || 0), 0);
  const todayUsedTokens = activeProviders.reduce((acc, p) => acc + (Number(p.todayUsedTokens) || 0), 0);
  const remainingTokens = Math.max(0, totalPool - usedTokens);
  const remainingPercent = totalPool > 0 ? Number(((remainingTokens / totalPool) * 100).toFixed(1)) : 0;

  return {
    totalPool,
    usedTokens,
    todayUsedTokens,
    remainingTokens,
    remainingPercent,
    totalProvidersCount: (providers || []).length,
    activeProvidersCount: activeProviders.length
  };
}

function recordProviderUsage(providerId, promptTokens = 0, completionTokens = 0) {
  const state = loadProvidersConfig();
  const delta = Math.max(0, Number(promptTokens || 0) + Number(completionTokens || 0));
  if (!delta) return computeTokenSummary(state.providers);

  const target = providerId
    ? state.providers.find((p) => p.id === providerId || p.name === providerId)
    : state.providers.find((p) => p.enabled !== false);

  if (target) {
    target.usedTokens = (Number(target.usedTokens) || 0) + delta;
    target.todayUsedTokens = (Number(target.todayUsedTokens) || 0) + delta;
    saveProvidersConfig(state);
  }
  return computeTokenSummary(state.providers);
}

function resolveUpstreamTargets(model, providers) {
  const activeProviders = (providers || []).filter((p) => p.enabled !== false);
  const matched = activeProviders.filter(
    (p) => p.name === model.provider || p.id === model.provider
  );
  const ordered = matched.length > 0 ? [...matched, ...activeProviders.filter((p) => !matched.includes(p))] : activeProviders;

  if (model.endpoint) {
    return [{
      providerId: ordered[0]?.id || null,
      providerName: model.provider || ordered[0]?.name || 'model-endpoint',
      baseUrl: model.endpoint,
      apiKey: ordered[0]?.apiKey || process.env.UPSTREAM_API_KEY || ''
    }];
  }

  const targets = ordered
    .filter((p) => Boolean(p.baseUrl))
    .map((p) => ({
      providerId: p.id,
      providerName: p.name,
      baseUrl: p.baseUrl,
      apiKey: p.apiKey || ''
    }));

  if (targets.length === 0 && process.env.UPSTREAM_BASE_URL) {
    targets.push({
      providerId: null,
      providerName: 'env-upstream',
      baseUrl: process.env.UPSTREAM_BASE_URL,
      apiKey: process.env.UPSTREAM_API_KEY || ''
    });
  }

  return targets;
}

async function checkSingleModel(model) {
  const start = Date.now();
  const provState = loadProvidersConfig();
  const targets = resolveUpstreamTargets(model, provState.providers);
  const baseUrl = targets[0]?.baseUrl || '';

  if (!baseUrl) {
    return {
      status: 'healthy',
      latencyMs: Date.now() - start,
      reason: 'OK (local pool ready)',
      checkedAt: new Date().toISOString()
    };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const headers = {};
    if (targets[0]?.apiKey) headers.Authorization = \`Bearer \${targets[0].apiKey}\`;
    const res = await fetch(\`\${baseUrl.replace(/\\/+$/, '')}/models\`, {
      headers,
      signal: controller.signal
    });
    clearTimeout(timer);
    return {
      status: res.ok ? 'healthy' : 'dead',
      latencyMs: Date.now() - start,
      reason: res.ok ? 'OK' : \`HTTP \${res.status}\`,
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

async function startGateway() {
  const defaultPath = resolveConfigFile('config/default.json');
  const defaultConfig = fs.existsSync(defaultPath)
    ? JSON.parse(fs.readFileSync(defaultPath, 'utf8').replace(/^\\uFEFF/, ''))
    : JSON.parse(EMBEDDED_DEFAULT_CFG);

  const host = process.env.HOST || defaultConfig?.server?.host || '127.0.0.1';
  const port = Number(process.env.PORT || defaultConfig?.server?.port || 31416);

  const fastify = Fastify({ logger: false });
  await fastify.register(cors, { origin: true });

  const uiFile = path.join(getAppBaseDir(), 'ui', 'index.html');
  const sendUi = (req, reply) => {
    reply.type('text/html; charset=utf-8');
    if (fs.existsSync(uiFile)) {
      return fs.createReadStream(uiFile);
    }
    return EMBEDDED_UI;
  };

  fastify.get('/', sendUi);
  fastify.get('/admin', sendUi);

  fastify.get('/health', async () => ({
    status: 'ok',
    service: 'Gate2gether',
    tagline: 'All Free LLMs, Together in One Gateway',
    timestamp: new Date().toISOString()
  }));

  fastify.get('/v1/models', async () => {
    const cfg = loadLocalConfig();
    const models = enrichModelList(cfg.models || []).filter(
      (m) => m.enabled !== false && m.category !== 'non-chat' && m.lastHealth?.status !== 'dead'
    );
    return { object: 'list', data: models };
  });

  fastify.post('/v1/chat/completions', async (req, reply) => {
    const body = req.body || {};
    const requestedModel = body.model || 'auto-chat';
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const stream = Boolean(body.stream);

    if (messages.length === 0) {
      return reply.code(400).send({
        error: { message: 'messages array is required and must not be empty', type: 'invalid_request_error' }
      });
    }

    const models = enrichModelList(loadLocalConfig().models || []);
    const selection = selectModelForRequest(models, requestedModel);
    if (!selection.ok) {
      return reply.code(404).send({
        error: { message: selection.error, type: 'model_not_available', pool: selection.pool }
      });
    }

    const provState = loadProvidersConfig();
    const attempts = [];
    let hasAnyUpstreamTarget = false;

    const payloadBase = { ...body };
    if (Array.isArray(body.tools) && body.tools.length > 0) {
      payloadBase.tools = body.tools;
      if (body.tool_choice !== undefined) payloadBase.tool_choice = body.tool_choice;
    }

    for (const candidate of selection.candidates) {
      const targets = resolveUpstreamTargets(candidate, provState.providers);
      if (targets.length > 0) hasAnyUpstreamTarget = true;

      for (const target of targets) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        try {
          const headers = { 'Content-Type': 'application/json' };
          if (target.apiKey) headers.Authorization = \`Bearer \${target.apiKey}\`;

          const upstreamRes = await fetch(\`\${target.baseUrl.replace(/\\/+$/, '')}/chat/completions\`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ ...payloadBase, model: candidate.id }),
            signal: controller.signal
          });
          clearTimeout(timer);

          if (!upstreamRes.ok) {
            const errText = await upstreamRes.text();
            attempts.push({
              model: candidate.id,
              provider: target.providerName,
              status: upstreamRes.status,
              reason: errText.slice(0, 160) || \`HTTP \${upstreamRes.status}\`
            });
            continue;
          }

          if (stream && upstreamRes.body) {
            reply.raw.writeHead(200, {
              'Content-Type': 'text/event-stream; charset=utf-8',
              'Cache-Control': 'no-cache, no-transform',
              'Connection': 'keep-alive'
            });
            const reader = upstreamRes.body.getReader();
            const decoder = new TextDecoder();
            let streamedChars = 0;
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              const chunkStr = decoder.decode(value, { stream: true });
              streamedChars += chunkStr.length;
              reply.raw.write(chunkStr);
            }
            reply.raw.end();
            const estTokens = Math.max(1, Math.ceil(streamedChars / 4));
            recordProviderUsage(target.providerId, 0, estTokens);
            return;
          }

          const data = await upstreamRes.json();
          const promptTok = data?.usage?.prompt_tokens ?? 0;
          const compTok = data?.usage?.completion_tokens ?? 0;
          recordProviderUsage(target.providerId, promptTok, compTok);

          return {
            ...data,
            x_gate2gether: {
              pool: selection.pool,
              selectedModel: candidate.id,
              provider: target.providerName,
              category: candidate.category,
              failoverAttempts: attempts.length,
              attempts
            }
          };
        } catch (err) {
          clearTimeout(timer);
          attempts.push({
            model: candidate.id,
            provider: target.providerName,
            status: 'error',
            reason: err?.name === 'AbortError' ? 'Timeout' : (err?.message || 'Upstream error')
          });
        }
      }
    }

    if (hasAnyUpstreamTarget) {
      return reply.code(502).send({
        error: {
          message: \`All candidate models/providers in pool "\${selection.pool}" failed after \${attempts.length} attempt(s).\`,
          type: 'upstream_failover_exhausted',
          pool: selection.pool,
          attempts
        }
      });
    }

    const selected = selection.selectedModel;
    const completionId = \`chatcmpl-\${Date.now()}\`;
    const previewText = \`[Gate2gether Pool: \${selection.pool} -> Selected: \${selected.id} (\${selected.category})] Ready for upstream routing.\`;

    if (stream) {
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive'
      });
      const chunk = {
        id: completionId,
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model: selected.id,
        x_gate2gether: { pool: selection.pool, selectedModel: selected.id, mode: 'local-dry-run' },
        choices: [{ index: 0, delta: { role: 'assistant', content: previewText }, finish_reason: null }]
      };
      reply.raw.write(\`data: \${JSON.stringify(chunk)}\\n\\n\`);
      reply.raw.write(\`data: \${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\\n\\n\`);
      reply.raw.write('data: [DONE]\\n\\n');
      reply.raw.end();
      return;
    }

    return {
      id: completionId,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: selected.id,
      x_gate2gether: {
        pool: selection.pool,
        selectedModel: selected.id,
        category: selected.category,
        candidates: selection.candidates.map((c) => c.id),
        hasTools: Array.isArray(body.tools) && body.tools.length > 0
      },
      choices: [{ index: 0, message: { role: 'assistant', content: previewText }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
    };
  });

  fastify.get('/api/admin/models', async () => {
    const cfg = loadLocalConfig();
    const provState = loadProvidersConfig();
    return {
      models: enrichModelList(cfg.models || []),
      providers: provState.providers.map((p) => ({ ...p, apiKeyMasked: p.apiKey ? '••••••••' + String(p.apiKey).slice(-4) : '' })),
      tokenSummary: computeTokenSummary(provState.providers)
    };
  });

  fastify.post('/api/admin/providers', async (req, reply) => {
    const { name, baseUrl, apiKey, quotaTokens, usedTokens, enabled } = req.body || {};
    if (!name || !String(name).trim()) {
      return reply.code(400).send({ error: 'Provider name is required' });
    }
    const state = loadProvidersConfig();
    const cleanName = String(name).trim();
    const id = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + Date.now().toString(36);
    const entry = {
      id,
      name: cleanName,
      baseUrl: String(baseUrl || '').trim(),
      apiKey: String(apiKey || '').trim(),
      quotaTokens: Math.max(0, Number(quotaTokens || 0)),
      usedTokens: Math.max(0, Number(usedTokens || 0)),
      todayUsedTokens: 0,
      enabled: enabled !== false,
      createdAt: new Date().toISOString()
    };
    state.providers.push(entry);
    saveProvidersConfig(state);

    return {
      ok: true,
      provider: { ...entry, apiKeyMasked: entry.apiKey ? '••••••••' + entry.apiKey.slice(-4) : '' },
      providers: state.providers.map((p) => ({ ...p, apiKeyMasked: p.apiKey ? '••••••••' + String(p.apiKey).slice(-4) : '' })),
      tokenSummary: computeTokenSummary(state.providers)
    };
  });

  fastify.delete('/api/admin/providers/:id', async (req, reply) => {
    const { id } = req.params || {};
    const state = loadProvidersConfig();
    const before = state.providers.length;
    state.providers = state.providers.filter((p) => p.id !== id);
    if (state.providers.length === before) {
      return reply.code(404).send({ error: 'Provider not found' });
    }
    saveProvidersConfig(state);
    return {
      ok: true,
      providers: state.providers.map((p) => ({ ...p, apiKeyMasked: p.apiKey ? '••••••••' + String(p.apiKey).slice(-4) : '' })),
      tokenSummary: computeTokenSummary(state.providers)
    };
  });

  fastify.post('/api/admin/models/toggle', async (req, reply) => {
    const { id, enabled } = req.body || {};
    if (!id || typeof enabled !== 'boolean') {
      return reply.code(400).send({ error: 'id (string) and enabled (boolean) are required' });
    }
    const cfg = loadLocalConfig();
    const models = cfg.models || [];
    const target = models.find((m) => m.id === id);
    if (!target) return reply.code(404).send({ error: \`Model not found: \${id}\` });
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
          lastHealth: { status: 'dead', latencyMs: 0, reason: 'Auto-disabled non-chat model', checkedAt: new Date().toISOString() }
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

  await fastify.listen({ host, port });
}

startGateway().catch(() => process.exit(1));
`;

const tmpEntry = path.join(distDir, 'sea-entry.cjs');
const bundledFile = path.join(distDir, 'gate2gether.bundle.cjs');
const seaConfigPath = path.join(distDir, 'sea-config.json');
const blobPath = path.join(distDir, 'sea-prep.blob');
const outExe = path.join(distDir, 'Gate2gether.exe');

fs.writeFileSync(tmpEntry, entryCode, 'utf8');

await build({
  entryPoints: [tmpEntry],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  absWorkingDir: root,
  outfile: bundledFile,
  minify: false
});

fs.writeFileSync(
  seaConfigPath,
  JSON.stringify(
    {
      main: bundledFile,
      output: blobPath,
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
      useCodeCache: true
    },
    null,
    2
  ),
  'utf8'
);

execFileSync(process.execPath, ['--experimental-sea-config', seaConfigPath], { stdio: 'inherit' });
fs.copyFileSync(process.execPath, outExe);

execFileSync(
  path.join(root, 'node_modules', '.bin', 'postject.cmd'),
  [
    outExe,
    'NODE_SEA_BLOB',
    blobPath,
    '--sentinel-fuse',
    'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'
  ],
  { stdio: 'inherit', shell: true }
);

console.log('Built:', outExe);