import Anthropic from "@anthropic-ai/sdk";
import type { TestGraphConfig } from "../core/types.ts";

export interface Completion {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export interface LlmProvider {
  readonly name: string;
  complete(req: { system: string; user: string; maxTokens?: number }): Promise<Completion>;
}

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";

/** Claude through the official SDK. A server-side fallback model takes over when a request is declined. */
export class AnthropicProvider implements LlmProvider {
  readonly name = "anthropic";
  private client: Anthropic;
  private model: string;
  constructor(apiKey: string, model = DEFAULT_ANTHROPIC_MODEL, baseURL?: string) {
    this.client = new Anthropic({ apiKey, baseURL, maxRetries: 2, timeout: 120_000 });
    this.model = model;
  }
  async complete(req: { system: string; user: string; maxTokens?: number }): Promise<Completion> {
    const res = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: req.maxTokens ?? 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: req.system,
      messages: [{ role: "user", content: req.user }],
    });
    if (res.stop_reason === "refusal") throw new Error("the model declined the request");
    const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    return { text, inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens };
  }
}

/** Any OpenAI-compatible /chat/completions endpoint (OpenAI, OpenRouter, local servers). */
export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name = "openai";
  private apiKey: string;
  private model: string;
  private baseUrl: string;
  constructor(apiKey: string, model: string, baseUrl = "https://api.openai.com/v1") {
    this.apiKey = apiKey;
    this.model = model;
    this.baseUrl = baseUrl.replace(/\/$/, "");
  }
  async complete(req: { system: string; user: string; maxTokens?: number }): Promise<Completion> {
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({
        model: this.model,
        max_tokens: req.maxTokens ?? 16000,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.user },
        ],
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
    const j = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    return { text: j.choices?.[0]?.message?.content ?? "", inputTokens: j.usage?.prompt_tokens ?? 0, outputTokens: j.usage?.completion_tokens ?? 0 };
  }
}

/**
 * Provider from config + environment. TESTGRAPH_LLM_PROVIDER / _MODEL / _BASE_URL override the config (and enable
 * the LLM without editing it). Keys come only from the environment. No key → no LLM (the tool still works).
 */
export function providerFromConfig(cfg: TestGraphConfig, env: NodeJS.ProcessEnv = process.env): LlmProvider | undefined {
  if (env.TESTGRAPH_NO_LLM) return undefined;
  const fromEnv = env.TESTGRAPH_LLM_PROVIDER;
  if (fromEnv && fromEnv !== "anthropic" && fromEnv !== "openai") throw new Error(`TESTGRAPH_LLM_PROVIDER must be anthropic or openai, got ${fromEnv}`);
  const provider = (fromEnv as "anthropic" | "openai" | undefined) ?? cfg.llm?.provider;
  if (!provider) return undefined;
  const model = env.TESTGRAPH_LLM_MODEL ?? cfg.llm?.model;
  const baseUrl = env.TESTGRAPH_LLM_BASE_URL ?? cfg.llm?.baseUrl;
  if (provider === "anthropic") {
    const key = env[cfg.llm?.apiKeyEnv ?? "ANTHROPIC_API_KEY"];
    return key ? new AnthropicProvider(key, model, baseUrl) : undefined;
  }
  const key = env[cfg.llm?.apiKeyEnv ?? "OPENAI_API_KEY"];
  if (!key) return undefined;
  if (!model) throw new Error("a model is required for the openai provider (llm.model or TESTGRAPH_LLM_MODEL)");
  return new OpenAiCompatibleProvider(key, model, baseUrl);
}
