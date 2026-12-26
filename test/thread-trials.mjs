// node test/thread-trials.mjs — no Worker, credentials or real requests.
import assert from "node:assert/strict";
import { MockLanguageModelV4 } from "ai/test";
import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const dir = mkdtempSync(".test-thread-trials-");
const out = join(dir, "fixture.mjs");
async function fixture() {
  try {
    await build({ entryPoints: ["src/resident/thread-trials.ts"], bundle: true, packages: "external", platform: "node", format: "esm", outfile: out });
    return await import(pathToFileURL(out).href);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const { ThreadTrials } = await fixture();
let enabled = false, busy = false, saved, calls = 0, usage = 0;
const host = {
  enabled: () => enabled, busy: () => busy, read: () => saved, save: value => { saved = value; },
  record: () => { usage++; },
  catalog: async () => ({ aelios: true, models: ["p/one", "p/one", "p/two", "kiro/box", "custom/old", "bad id"].map(id => ({ id })) }),
  model: id => new MockLanguageModelV4({
    doGenerate: async () => {
      calls++;
      if (id === "p/two") throw new Error("private upstream error");
      return { content: [{ type: "text", text: "OK" }], finishReason: { unified: "stop", raw: "stop" },
        usage: { inputTokens: { total: 2 }, outputTokens: { total: 1 } }, warnings: [] };
    }
  })
};
const trials = new ThreadTrials(host);
assert.equal((await trials.list()).code, "not_configured");
enabled = true;
assert.equal((await trials.verify("p/one")).code, "expired");
assert.deepEqual((await trials.list()).models, ["p/one", "p/two"]);
assert.equal((await trials.verify("q/other")).code, "expired");
busy = true;
assert.equal((await trials.verify("p/one")).code, "busy");
busy = false;
assert.equal(calls, 0);
assert.ok((await trials.verify("p/one")).ok);
assert.ok((await trials.verify("p/one")).ok);
assert.equal((await trials.verify("p/two")).code, "wait");
assert.equal(calls, 1);
assert.equal(usage, 1);
const next = new ThreadTrials(host);
assert.deepEqual((await next.list()).verified, ["p/one"]);
assert.deepEqual(await next.verify("p/two"), { code: "failed" });
assert.deepEqual(next.checked(), ["p/one"]);
assert.equal(calls, 2);
console.log("PASS thread trials: no automatic spending, only eligible models, no duplicate, errors stay private, only successes persist");
