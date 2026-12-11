import { env } from '../../config/env.js';
import { getProvider } from './provider.js';

/**
 * Embeds texts in bounded batches. Transient provider errors are retried with
 * exponential backoff by the SDK (MODEL_MAX_RETRIES); the ingestion job adds a
 * second, durable retry layer. `beforeBatch` lets callers abort between batches
 * (e.g. when the document was deleted or replaced mid-ingestion).
 */
export async function embedTexts(texts: string[], beforeBatch?: () => Promise<void>): Promise<number[][]> {
  const provider = getProvider();
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += env.EMBEDDING_BATCH_SIZE) {
    await beforeBatch?.();
    const batch = texts.slice(i, i + env.EMBEDDING_BATCH_SIZE);
    const vectors = await provider.embed(batch);
    if (vectors.length !== batch.length || vectors.some((v) => v.some((x) => !Number.isFinite(x)))) {
      throw new Error('Embedding provider returned invalid vectors');
    }
    out.push(...vectors);
  }
  return out;
}

export async function embedQuery(text: string): Promise<number[]> {
  const [vector] = await getProvider().embed([text]);
  if (!vector) throw new Error('Embedding provider returned no vector');
  return vector;
}
