# Reviews: judging finished models, and what makes them ready

`review` runs the automatic checks first. Models that fail them come back as `settled` with what to
fix. The others come back as one numbered sheet, with the brief, the measurements, the rubric and
the review's ID. `answer` is the `submit_review` call that answers it, with a place for every verdict.

Whoever built a model sees what they meant to build. If you can start a fresh agent, give it the
images, the `rubric` and the `models` from the result and nothing about how they were made, and
submit its verdicts as `submit_review { independent: true }`. If you can't, judge them yourself as
strictly and leave that out. The record says which it was.

- Judge the picture against the brief: silhouette, proportions, how the parts meet, material,
  scale. `review_view` gives a closer look at one model.
- `revise` with every defect you see and where it is. Vague defects can't be fixed.
- `ready` only when you would ship it. A model that is fine is ready: don't invent defects.
- `lastFindings` are the defects of the last review: say in `previous` whether each is fixed.
- Changing a model after its renders makes the verdict stale. Review it again.

Review related models together, up to 12, so that differences within a family show. Before
detailing something complex, such as a character or a vehicle, `review { mode: "blockout" }` judges
the rough shape, while changing it is still cheap.

If the user set `review.by` to `person`, they decide, and the result says how. With `model`,
the provider they chose judges and you only read the outcome.
