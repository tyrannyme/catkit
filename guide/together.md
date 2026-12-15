# Working together: claims, conflicts and jobs

Everyone on one library shares one engine: agents over MCP, agents in shells and the studio. Jobs
take fair turns between them, and two jobs never write one model at the same time.

- `workspace_status` shows what runs, who claimed what, open reviews and models whose module changed
  since they were built. Look before you pick work in a pack others use.
- Take a `claim` on the models, scenes or modules you will work on for a while, with a note. It lasts
  30 minutes and starts again each time you write to them. Let go with `release_claims` when you're
  done. A `claimed` error names the holder: pick other work, or ask the user.
- A `conflict` error means it changed since you read it. Read it again, and redo your change on the
  new version rather than forcing yours.
- A job goes on whether or not anyone waits. `get_job` waits for it and returns what the call would
  have; `job_state` says at once how far it is, such as "2 of 7: Daymark"; `cancel_job` stops it and
  `list_jobs` finds one whose ID you lost. Results last a day.
- `interrupted` means CatKit stopped in the middle of a job: `saved` in it names what was kept, so
  check that before you run it again.
- If a call breaks off and you can't tell whether it went through, look in `list_jobs` before you
  repeat it. An MCP client can also add a `requestId` of its own, such as a random ID, to a call's
  input. Sent again within a day with the same ID and input, also after a reconnect, the call isn't
  done twice: it gets the first answer, or the job that still runs, marked `repeat: true`. A call
  that failed and saved nothing runs again.
