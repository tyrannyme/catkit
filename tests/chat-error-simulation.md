# Chat error simulation

Start CatKit with the normal development command (`pnpm dev`), then open
`/tests/chat-error-harness.html` on its renderer dev server. The harness renders
the real `ChatPanel` and `useEveChat` NDJSON reader. Its provider responses and
pack persistence are in memory; it makes no provider calls and writes no projects.

Send any message to simulate a Codex usage-limit failure. The fixture's reset
time is deliberately fixed. Add `?connected=false` to check the guidance without
an OpenCode Go connection.

Choose another response in the browser console before sending:

```js
window.chatSimulation.scenario("success");
```

| Scenario              | Response                                                       |
| --------------------- | -------------------------------------------------------------- |
| `usage` (default)     | Eve's `step.failed`, `turn.failed`, `session.waiting` sequence |
| `terminal`            | Usage failure followed by `session.failed`                     |
| `usage-with-revision` | An unfinished revision is saved before usage fails             |
| `http`                | HTTP 429 with a serialized `usage_limit_reached` error         |
| `network`             | The message POST throws `Failed to fetch`                      |
| `generic`             | An ordinary model failure                                      |
| `success`             | A completed assistant reply                                    |

`window.chatSimulation.disconnect()` interrupts the stream. The reader reconnects
automatically; `window.chatSimulation.posts` counts message submissions so that
unexpected retries are visible. Reloading resets the fixture.

Check in the browser:

- Usage failures show an accessible notice with the provider's reset time and
  guidance, without a connection retry button. The composer and conversation
  selector remain available.
- Stream reconnection preserves the usage failure. A subsequent successful
  message clears it and preserves the conversation history.
- Terminal usage failures also release the composer.
- Exhaustion after an unfinished revision sends no automatic follow-up.
- A rejected HTTP send keeps the draft and formats the usage error. A network
  send failure keeps the draft and releases the Send button.
- Guidance suggests OpenCode Go only when it is connected.

This exercises the renderer's failure handling with Eve-shaped events, rather
than exhausting an actual Codex account or testing the upstream provider transport.
