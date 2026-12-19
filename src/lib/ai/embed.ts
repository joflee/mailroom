/**
 * Optional embeddings for few-shot example search (pgvector). Anthropic has no embeddings API;
 * if a Voyage key is saved in Settings (or VOYAGE_API_KEY) we use Voyage AI, otherwise example search falls back to pg_trgm text similarity.
 */
const MODEL = process.env.VOYAGE_MODEL || "voyage-3.5"; // 1024 dimensions, matches sent_examples.embedding

import { getAiConfig } from "@/lib/settings";

export async function embed(text: string, inputType: "document" | "query"): Promise<number[] | null> {
  const key = (await getAiConfig()).voyageKey;
  if (!key) return null;
  const res = await fetch("https://api.voyageai.com/v1/embeddings", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ input: [text.slice(0, 8000)], model: MODEL, input_type: inputType }),
  });
  if (!res.ok) {
    console.error("[embed] voyage error", res.status);
    return null;
  }
  const json = (await res.json()) as { data?: { embedding: number[] }[] };
  return json.data?.[0]?.embedding ?? null;
}
