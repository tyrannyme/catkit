import assert from "node:assert/strict";
import { test } from "node:test";
import { modelCitation } from "../src/renderer/citations.ts";
import {
  draftStorageKey,
  emptyDraft,
  loadDraft,
  saveDraft,
} from "../src/renderer/composer-draft.ts";

const memory = () => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
};

test("a draft comes back with its text and citations", () => {
  const storage = memory();
  const key = draftStorageKey("pack", "thread");
  const draft = {
    input: "make it taller",
    citations: [modelCitation("c1", ["Tree"], "too short")],
  };
  saveDraft(storage, key, draft);
  assert.deepEqual(loadDraft(storage, key), draft);
  assert.deepEqual(loadDraft(storage, draftStorageKey("pack", "other")), emptyDraft);
});

test("an emptied draft is forgotten", () => {
  const storage = memory();
  const key = draftStorageKey("pack", "thread");
  saveDraft(storage, key, { input: "hello", citations: [] });
  saveDraft(storage, key, { input: "", citations: [] });
  assert.equal(storage.data.size, 0);
});

test("a citation alone is a draft", () => {
  const storage = memory();
  const key = draftStorageKey("pack", "thread");
  saveDraft(storage, key, { input: "", citations: [modelCitation("c1", ["Tree"], "")] });
  assert.equal(loadDraft(storage, key).citations.length, 1);
});

test("damaged or unavailable storage gives an empty draft and never throws", () => {
  const storage = memory();
  const key = draftStorageKey("pack", "thread");
  storage.data.set(key, "{not json");
  assert.deepEqual(loadDraft(storage, key), emptyDraft);
  storage.data.set(key, JSON.stringify({ input: 3, citations: [{ nonsense: true }] }));
  assert.deepEqual(loadDraft(storage, key), emptyDraft);
  const broken = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("full");
    },
    removeItem: () => {
      throw new Error("blocked");
    },
  };
  assert.deepEqual(loadDraft(broken, key), emptyDraft);
  saveDraft(broken, key, { input: "x", citations: [] });
  saveDraft(broken, key, emptyDraft);
});
