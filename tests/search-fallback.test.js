import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parseDuckDuckGo } from "../src/mcp.js";

const HTML = `
<div class="result results_links results_links_deep web-result">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=zz">Example &amp; Title</a>
  </h2>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa">First <b>snippet</b> here.</a>
</div>
<div class="result results_links">
  <h2><a class="result__a" href="https://example.org/b">Second result</a></h2>
  <td class="result__snippet">Another snippet &quot;quoted&quot;.</td>
</div>
<div class="result result--ad">
  <a class="result__a" href="//duckduckgo.com/y.js?ad_provider=x">Ad</a>
  <a class="result__snippet">Buy things.</a>
</div>
`;

test("the keyless fallback reads DuckDuckGo's HTML results", () => {
  const results = parseDuckDuckGo(HTML, 5);
  assert.equal(results.length, 2);
  assert.equal(results[0].url, "https://example.com/a");
  assert.equal(results[0].title, "Example & Title");
  assert.equal(results[0].snippet, "First snippet here.");
  assert.equal(results[1].url, "https://example.org/b");
  assert.equal(results[1].snippet, 'Another snippet "quoted".');
  // Limits are respected.
  assert.equal(parseDuckDuckGo(HTML, 1).length, 1);
});

test("search falls back to a keyless provider after every key", () => {
  const source = readFileSync(new URL("../src/mcp.js", import.meta.url), "utf8");
  assert.match(source, /async function runExaMcpSearch/);
  assert.match(source, /async function runDuckDuckGoSearch/);
  assert.match(source, /const keyless = new Set\(\["exa-mcp", "duckduckgo"\]\)/);
  assert.match(source, /"exa-mcp",\s*\n\s*"duckduckgo",/);
  // The MCP fallback sends the goal too.
  assert.match(source, /\.\.\.\(goal \? \{ objective: goal \} : \{\}\)/);
});

test("Exa is asked for the goal, not only the words", () => {
  const source = readFileSync(new URL("../src/mcp.js", import.meta.url), "utf8");
  assert.match(source, /\.\.\.\(goal \? \{ objective: goal \} : \{\}\)/);
  assert.match(source, /objective: goal \}, provider, trace/);
  // The engine fills the goal from the user's question when the model omits it.
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(stepped, /args = \{ \.\.\.args, objective: String\(turn\.question\.content/);
  // The tool exposes it so the writer can say what the search is for.
  assert.match(source, /objective: \{\s*\n\s*type: "string",\s*\n\s*description:\s*\n?\s*"What this search is for/);
});
