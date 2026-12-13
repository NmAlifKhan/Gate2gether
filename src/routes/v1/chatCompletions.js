import fs from 'node:fs';
import path from 'node:path';
import { enrichModelList } from '../../core/metadata/modelEnricher.js';
import { selectModelForRequest } from '../../core/routing/poolRouter.js';

const configPath = path.resolve('config/models.local.json');

function loadEnrichedModels() {
  if (!fs.existsSync(configPath)) return [];
  const raw = fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '');
  const parsed = JSON.parse(raw);
  return enrichModelList(parsed.models || []);
}

function sendMockSse(reply, id, selectedModelId, pool, content) {
  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive'
  });

  const chunk = {
    id,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: selectedModelId,
    x_gate2gether: { pool, selectedModel: selectedModelId, mode: 'local-dry-run' },
    choices: [
      {
        index: 0,
        delta: { role: 'assistant', content },
        finish_reason: null
      }
    ]
  };

  reply.raw.write(`data: ${JSON.stringify(chunk)}\n\n`);
  reply.raw.write(
    `data: ${JSON.stringify({
      ...chunk,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
    })}\n\n`
  );
  reply.raw.write('data: [DONE]\n\n');
  reply.raw.end();
}

export default async function chatCompletionsRoutes(fastify) {
  fastify.post('/v1/chat/completions', async (req, reply) => {
    const body = req.body || {};
    const requestedModel = body.model || 'auto-chat';
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const stream = Boolean(body.stream);

    if (messages.length === 0) {
      return reply.code(400).send({
        error: {
          message: 'messages array is required and must not be empty',
          type: 'invalid_request_error'
        }
      });
    }

    const models = loadEnrichedModels();
    const selection = selectModelForRequest(models, requestedModel);

    if (!selection.ok) {
      return reply.code(404).send({
        error: {
          message: selection.error,
          type: 'model_not_available',
          pool: selection.pool
        }
      });
    }

    const selected = selection.selectedModel;
    const baseUrl = selected.endpoint || process.env.UPSTREAM_BASE_URL || '';
    const apiKey = process.env.UPSTREAM_API_KEY || '';
    const completionId = `chatcmpl-${Date.now()}`;

    const upstreamPayload = {
      ...body,
      model: selected.id
    };

    if (baseUrl) {
      try {
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

        const upstreamRes = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify(upstreamPayload)
        });

        if (!upstreamRes.ok) {
          const errText = await upstreamRes.text();
          return reply.code(upstreamRes.status).send({
            error: {
              message: `Upstream error (${upstreamRes.status}): ${errText.slice(0, 300)}`,
              type: 'upstream_error',
              selectedModel: selected.id,
              pool: selection.pool
            }
          });
        }

        if (stream && upstreamRes.body) {
          reply.raw.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            'Connection': 'keep-alive'
          });
          const reader = upstreamRes.body.getReader();
          const decoder = new TextDecoder();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            reply.raw.write(decoder.decode(value, { stream: true }));
          }
          reply.raw.end();
          return;
        }

        const data = await upstreamRes.json();
        return {
          ...data,
          x_gate2gether: {
            pool: selection.pool,
            selectedModel: selected.id,
            category: selected.category
          }
        };
      } catch (err) {
        return reply.code(502).send({
          error: {
            message: `Failed to reach upstream for "${selected.id}": ${err?.message || 'Unknown error'}`,
            type: 'bad_gateway',
            selectedModel: selected.id,
            pool: selection.pool
          }
        });
      }
    }

    const previewText = `[Gate2gether Pool: ${selection.pool} -> Selected: ${selected.id} (${selected.category})] Ready for upstream routing.`;

    if (stream) {
      return sendMockSse(reply, completionId, selected.id, selection.pool, previewText);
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
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: previewText
          },
          finish_reason: 'stop'
        }
      ],
      usage: {
        prompt_tokens: 0,
        completion_tokens: 0,
        total_tokens: 0
      }
    };
  });
}