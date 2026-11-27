const { sanitizeMermaid } = await import("../../webapp/src/services/markdown/mermaid.ts");

// A semicolon is a statement separator in Mermaid. Inside a sequence message it
// ends the statement, and the whole diagram fails to parse — the live symptom
// was "Mermaid rendering failed" for an otherwise valid sequence diagram.
const withSemicolon = [
  "sequenceDiagram",
  "    participant B as Browser",
  "    participant S as Server",
  "    B->>S: Finished (encrypted; both sides derive the same session keys)",
  "    S->>B: HTTP response",
].join("\n");

const cleaned = sanitizeMermaid(withSemicolon);
console.log(`message=${/Finished \(encrypted, both sides/.test(cleaned) ? "clean" : "dirty"}`);
console.log(`arrow=${/B->>S:/.test(cleaned) ? "kept" : "lost"}`);
console.log(`other=${/HTTP response/.test(cleaned) ? "kept" : "lost"}`);

// A line that is not an arrow message is untouched, semicolons and all.
const flowchart = "flowchart TD\n    A[Start] --> B[End]";
console.log(`untouched=${sanitizeMermaid(flowchart) === flowchart}`);

// Image tags stay escaped; that rule predates this one.
console.log(`image=${sanitizeMermaid("flowchart TD\n  A[<img src=x>]").includes("&lt;img")}`);
