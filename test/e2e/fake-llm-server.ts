import { createServer, type Server } from "node:http";

/** OpenAI-compatible /chat/completions stand-in: exercises the real HTTP provider without a model. */
export async function startFakeLlm(): Promise<{ url: string; calls: () => number; close: () => Promise<void> }> {
  let calls = 0;
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      calls++;
      const msg = JSON.parse(body) as { messages: { content: string }[] };
      const { data } = JSON.parse(msg.messages[1]!.content) as { data: { actions?: { id: string }[]; field?: { label: string } } };
      let content = "{}";
      if (data?.actions) content = JSON.stringify({ order: data.actions.map((a) => a.id) });
      else if (data?.field?.label === "INN") content = JSON.stringify({ value: "7707083893" });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/v1`, calls: () => calls, close: () => new Promise((r) => server.close(() => r())) };
}
