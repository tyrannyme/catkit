import assert from "node:assert/strict";
import http from "node:http";
import type net from "node:net";
import { test } from "node:test";
import { conversationOrigin } from "../shared/eve-origin.ts";
import { startRelays } from "./eve-relays.ts";

test("relay ports forward requests and open streams to Eve's port", async (t) => {
  const server = http.createServer((request, response) => {
    if (request.url === "/stream") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("data: hello\n\n");
      return;
    }
    response.end(`answered ${request.url}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  const relays = await startRelays("127.0.0.1", () => port, 3);
  t.after(() => {
    relays.close();
    server.closeAllConnections();
    server.close();
  });
  assert.equal(new Set(relays.ports).size, 3);
  const stream = await fetch(`http://127.0.0.1:${relays.ports[0]}/stream`);
  const reader = stream.body!.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /data: hello/);
  const answer = await fetch(`http://127.0.0.1:${relays.ports[0]}/info`);
  assert.equal(await answer.text(), "answered /info", "a call gets through beside an open stream");
  await reader.cancel();
});

test("each conversation keeps one relay origin, and conversations spread over them", () => {
  const origins = ["a", "b", "c", "d"];
  const ids = Array.from({ length: 40 }, () => crypto.randomUUID());
  for (const id of ids)
    assert.equal(conversationOrigin(origins, id), conversationOrigin(origins, id));
  assert.equal(new Set(ids.map((id) => conversationOrigin(origins, id))).size, 4);
});
