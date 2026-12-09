import type { Completion, LlmProvider } from "../src/llm/provider.ts";

/** Scripted provider: each call gets the parsed {task, data} and returns text, or throws. */
export class FakeProvider implements LlmProvider {
  readonly name = "fake";
  calls: { task: string; data: unknown }[] = [];
  private reply: (req: { task: string; data: unknown }) => string;
  constructor(reply: (req: { task: string; data: unknown }) => string) {
    this.reply = reply;
  }
  async complete(req: { system: string; user: string }): Promise<Completion> {
    const parsed = JSON.parse(req.user) as { task: string; data: unknown };
    this.calls.push(parsed);
    return { text: this.reply(parsed), inputTokens: 10, outputTokens: 5 };
  }
}
