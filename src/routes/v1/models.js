import { enrichModelList } from '../../core/metadata/modelEnricher.js';

export default async function modelsRoutes(fastify) {
  fastify.get('/v1/models', async (request, reply) => {
    const categoryFilter = request.query?.category?.toLowerCase();

    // প্রাথমিক টেস্ট মডেল লিস্ট (পরের ধাপে ডাইনামিক প্রোভাইডার থেকে লোড হবে)
    const sampleUpstreamModels = [
      { id: 'qwen3.8-max', owned_by: 'qwen', maxInputTokens: 131072, maxOutputTokens: 16384 },
      { id: 'deepseek-v4-pro', owned_by: 'deepseek', maxInputTokens: 128000, maxOutputTokens: 8192 },
      { id: 'gemini-3.8-flash', owned_by: 'google', maxInputTokens: 1000000, maxOutputTokens: 8192 },
      { id: 'claude-sonnet-5', owned_by: 'anthropic', maxInputTokens: 200000, maxOutputTokens: 8192 }
    ];

    let data = enrichModelList(sampleUpstreamModels).filter(m => m.enabled);

    if (categoryFilter) {
      data = data.filter(m => m.category === categoryFilter);
    }

    return {
      object: 'list',
      data
    };
  });
}
