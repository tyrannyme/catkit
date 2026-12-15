import { defineChannel, GET } from "eve/channels";
import { sessions } from "eve/server";
import { connectionRetryStatus } from "../lib/connection-retry.ts";
import { blenderPlace } from "../lib/engine-call.ts";
import { readSessionRunStatus } from "../lib/session-status.ts";

// When this server process started. A run whose newest event is older than this has
// sent nothing since Eve restarted, which tells CatKit's restart check it may be left behind.
const startedAt = Math.round(performance.timeOrigin);

export default defineChannel({
  cors: true,
  routes: [
    GET("/catkit/v1/session/:sessionId/status", async (request, { params }) => {
      const token = process.env.CATKIT_EVE_TOKEN;
      if (!token || request.headers.get("authorization") !== `Bearer ${token}`)
        return Response.json({ error: "Unauthorized." }, { status: 401 });

      const sessionId = params.sessionId;
      if (!sessionId || !/^wrun_[A-Za-z0-9_]{1,80}$/.test(sessionId))
        return Response.json({ error: "Invalid session ID." }, { status: 400 });

      // Only the newest line: a session's end is the last thing it records.
      const status = await readSessionRunStatus(sessionId, (id) =>
        sessions.attach(id).stream({ startIndex: -1, follow: false }),
      );
      // A model call waiting out a dropped connection, which the chat shows while it works.
      const retry = connectionRetryStatus(sessionId);
      // The session's Blender job, running or waiting behind someone else's.
      const blender = await blenderPlace(sessionId);
      return Response.json(
        { status, startedAt, ...(retry && { retry }), ...(blender && { blender }) },
        { headers: { "cache-control": "no-store" } },
      );
    }),
  ],
});
