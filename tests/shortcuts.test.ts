import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error jsdom ships no types, and @types/jsdom isn't installed.
import { JSDOM } from "jsdom";
import { dialogOpen, typingTarget } from "../src/renderer/shortcuts.ts";

const { window } = new JSDOM("<!doctype html><body></body>");
for (const name of ["HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLSelectElement"])
  Object.defineProperty(globalThis, name, { value: window[name], configurable: true });
const document: Document = window.document;

function element(html: string): Element {
  const holder = document.createElement("div");
  holder.innerHTML = html;
  return holder.firstElementChild!;
}

test("only text entry counts as typing, so Ctrl Z still undoes after a slider drag", () => {
  for (const html of [
    "<input>",
    '<input type="text">',
    '<input type="search">',
    '<input type="number">',
    '<input type="url">',
    '<input type="email">',
    '<input type="password">',
    '<input type="tel">',
    "<textarea></textarea>",
    "<select></select>",
  ])
    assert.equal(typingTarget(element(html)), true, html);
  for (const html of [
    '<input type="range">',
    '<input type="checkbox">',
    '<input type="radio">',
    '<input type="color">',
    "<button></button>",
    "<div></div>",
  ])
    assert.equal(typingTarget(element(html)), false, html);
  assert.equal(typingTarget(null), false);
  assert.equal(typingTarget(window), false);
});

test("studio shortcuts wait while a modal dialog, an alert or a native modal is open", () => {
  const root = document.createElement("div");
  assert.equal(dialogOpen(root), false);
  // A popover or the agent setup sheet is a dialog but not modal.
  root.innerHTML = '<div role="dialog"></div>';
  assert.equal(dialogOpen(root), false);
  for (const html of [
    '<div role="dialog" aria-modal="true"></div>',
    '<div role="alertdialog"></div>',
    "<dialog open></dialog>",
  ]) {
    root.innerHTML = html;
    assert.equal(dialogOpen(root), true, html);
  }
  root.innerHTML = "<dialog></dialog>";
  assert.equal(dialogOpen(root), false);
});
