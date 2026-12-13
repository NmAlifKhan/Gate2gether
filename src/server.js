import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import modelsRoutes from './routes/v1/models.js';
import chatCompletionsRoutes from './routes/v1/chatCompletions.js';
import adminRoutes from './routes/admin/models.js';

export async function buildServer() {
  const fastify = Fastify({ logger: true });

  await fastify.register(cors, { origin: true });

  const uiPath = path.resolve('ui/index.html');
  const sendUi = (req, reply) => {
    if (!fs.existsSync(uiPath)) {
      return reply.code(404).send({ error: 'ui/index.html not found' });
    }
    reply.type('text/html; charset=utf-8');
    return fs.createReadStream(uiPath);
  };

  fastify.get('/', sendUi);
  fastify.get('/admin', sendUi);

  fastify.get('/health', async () => ({
    status: 'ok',
    service: 'Gate2gether',
    tagline: 'All Free LLMs, Together in One Gateway',
    timestamp: new Date().toISOString()
  }));

  await fastify.register(modelsRoutes);
  await fastify.register(chatCompletionsRoutes);
  await fastify.register(adminRoutes);

  return fastify;
}