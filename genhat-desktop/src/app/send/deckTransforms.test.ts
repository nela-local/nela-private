import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyDeckTransforms } from "./deckTransforms.js";

const deck = `<!doctype html><html><body>
<section class="slide"><h1>Title</h1><p>Intro copy.</p></section>
<section class="slide"><h2>Market</h2><p>Old headline.</p></section>
<section class="slide"><h2>Close</h2><p>Thanks.</p></section>
</body></html>`;

describe("applyDeckTransforms", () => {
  it("replaces text on one slide and leaves the others", () => {
    const out = applyDeckTransforms(deck, [
      { op: "set_text", slide: 2, find: "Old headline.", replace: "New headline." },
    ]);
    assert.match(out.html, /New headline\./);
    assert.match(out.html, /Intro copy\./);
    assert.match(out.html, /Thanks\./);
    assert.equal(out.changes.length, 1);
    assert.match(out.changes[0]!, /slide 2/);
  });

  it("deletes and inserts without rewriting the rest", () => {
    const out = applyDeckTransforms(deck, [
      { op: "delete_slide", slide: 3 },
      {
        op: "insert_slide",
        after: 1,
        html: `<section class="slide"><h2>Added</h2><p>Fresh.</p></section>`,
      },
    ]);
    assert.equal(out.slideCount, 3);
    assert.doesNotMatch(out.html, /Thanks\./);
    assert.match(out.html, /Fresh\./);
    assert.match(out.html, /Old headline\./);
  });

  it("rejects a slide number that is not in the deck", () => {
    assert.throws(
      () => applyDeckTransforms(deck, [{ op: "set_text", slide: 9, find: "x", replace: "y" }]),
      /slide from 1 to 3/
    );
  });
});
