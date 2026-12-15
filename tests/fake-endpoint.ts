import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";

export type ChatRequest = {
  model: string;
  messages: { role: string; content: unknown; tool_calls?: unknown[] }[];
  tools?: { function: { name: string } }[];
};

/** What the fake model says to a request: text, tool calls, or a refusal. */
export type Answer = {
  text?: string;
  calls?: { name: string; input: unknown }[];
  status?: number;
  body?: unknown;
  /** Keeps the reply open this long before it ends, for something to cancel. */
  holdMs?: number;
};

/** A small OpenAI-compatible server on this computer, such as Ollama or LM Studio run. */
export async function fakeEndpoint(
  answer: (request: ChatRequest) => Answer,
  {
    models = ["moss-vl:8b"],
    key,
    port = 0,
  }: { models?: string[]; key?: string; port?: number } = {},
) {
  const requests: ChatRequest[] = [];
  const server = http.createServer(async (request, response) => {
    const json = (status: number, body: unknown) =>
      response
        .writeHead(status, { "content-type": "application/json" })
        .end(typeof body === "string" ? body : JSON.stringify(body));
    if (key && request.headers.authorization !== `Bearer ${key}`)
      return json(401, { error: { message: "No." } });
    if (request.url === "/v1/models") return json(200, { data: models.map((id) => ({ id })) });
    if (request.url !== "/v1/chat/completions") return json(404, "Not found");
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as ChatRequest;
    requests.push(body);
    const said = answer(body);
    if (said.status) return json(said.status, said.body);
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta: object, finish: string | null = null) =>
      response.write(
        `data: ${JSON.stringify({ id: "1", model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
      );
    if (said.text) send({ role: "assistant", content: said.text });
    if (said.holdMs) await new Promise((done) => setTimeout(done, said.holdMs));
    for (const [index, call] of (said.calls ?? []).entries())
      send({
        tool_calls: [
          {
            index,
            // Counted from zero in each answer, as some servers do.
            id: `call_${index}`,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.input) },
          },
        ],
      });
    send({}, said.calls?.length ? "tool_calls" : "stop");
    response.write(
      `data: ${JSON.stringify({ id: "1", model: body.model, choices: [], usage: { prompt_tokens: 900, completion_tokens: 40, total_tokens: 940 } })}\n\n`,
    );
    response.end("data: [DONE]\n\n");
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
