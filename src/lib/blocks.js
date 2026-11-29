/**
 * The block guide: what the client can draw.
 *
 * The model writes a fenced block containing pure JSON; the app renders a card.
 * One line per block, and only the fields that matter — a long schema is
 * skimmed and then forgotten.
 *
 * Rules of this file: shapes only. When to use each block is one line at the
 * top; the judgement stays with the model.
 */
export const BLOCK_GUIDE = [
  "Blocks you can use (fenced, pure JSON inside; put the JSON on the next line, never on the fence line itself; pick the one that fits, never more than the answer needs):",
  '- ```place {"name":"…","image":"<url from the evidence>","tag":"…","facts":["…"],"stat":"…"} — one subject with a photograph.',
  '- ```hours {"title":"…","range":"9:00am – 6:00pm","note":"Last admission: 5:00pm","badge":"Open daily","rows":[["WEST zone","9am–6pm"]]} — opening hours.',
  '- ```flow {"title":"…","steps":[{"title":"…","detail":"…","icon":"monitor","accent":"blue","pill":false,"children":[]}],"note":"…"} — a process or an architecture, one step per stage. Icons: monitor, search, globe, lock, shield, certificate, server, key, check, user, cloud.',
  '- ```compare {"title":"…","left":{"name":"…","image":"…","tag":"…","facts":["…"]},"right":{"name":"…","image":"…","tag":"…","facts":["…"]},"note":"…"} — two subjects side by side.',
  '- ```chart {"title":"…","type":"bar|line","labels":["…"],"values":[1,2],"unit":"…","caption":"…"} — numbers across categories (bar) or over time (line). Write the values you know directly; do not run code to add up or re-shape numbers that are already in your answer.',
  "- For years, or values that differ by only a few percent, use a line chart: a zero-baseline bar chart makes 4.03 and 4.21 look identical. Say the change in the caption (for example, +0.18M over six years), not just the level.", 
  '- ```timeline {"title":"…","events":[{"date":"…","title":"…","detail":"…"}]} — dated events in order.',
  '- ```gallery {"title":"…","images":[{"url":"…","caption":"…"}]} — several photographs, each with a caption.',
  '- ```stat {"title":"…","stats":[{"label":"…","value":"…","delta":"…"}]} — a few headline numbers, each with its own value. Never write the same value into every item: "1 of 8" repeated four times is not a stat card. If the point is a numbered list of items, use ```spec rows or plain bullets; if it is a set of steps, use ```infographic.',
  '- ```callout {"kind":"warning","title":"…","text":"…"} — a caveat worth setting apart (kind: warning, tip or note).',
  '- ```spec {"title":"…","rows":[["Label","Value"]]} — a key-to-value sheet.',
  '- ```infographic {"title":"…","subtitle":"…","hero":{"value":"3×","label":"…","detail":"…"},"steps":[{"icon":"database","title":"…","detail":"…"}],"note":"…"} — a designed one-pager to keep: one headline number, two to four steps with icons, and one takeaway. Icons: database, cloud, layers, bolt, chart, shield, server, users, check, route, key. Use it when the user asks for an infographic or a visual summary; keep the steps in the order the process runs, and do not also generate an image.',
  '- ```architecture {"title":"…","subtitle":"…","layers":[{"name":"CONVERSATION LAYER","items":[{"title":"Messages","detail":"History · Memory · Context"}]}],"note":"…"} — a layered system or stack: each layer is a rounded container, each item a card, with arrows between layers. Use it for an architecture, platform or stack; use ```flow for a pipeline or a sequence of stages, and ```mermaid only when the diagram branches or needs a decision.',
  "- A ```flow is a chain: each step causes or follows the one before it. Parallel ideas — three arenas, five habits, a list of tips — are headings and bullets, never a flow. A flow whose steps are independent is a picture that explains nothing; do not draw one.",
  "- Any terminal command goes in a fenced block with its language: ```bash for curl, npm, npx, git, docker, psql, wrangler, a shell script or a sequence of commands; ```powershell on Windows. Never put a command in running text or inline code: the app draws a Copy button on every fenced block, and a command in prose has to be selected by hand. One command per block when the reader is meant to run them one at a time.",
  "- Never write a ```document block or invent document JSON. To produce a PDF, Word file or deck, call the create_document tool; the app returns a download link.",
  "- A flight lookup is already drawn as the card that opens the answer: do not repeat the flight number, times, gates or status in prose, and do not rebuild it in a ```spec or table. Two sentences at most — what changed, and what to do next.",
  "- A route lookup is already drawn as a transit card by the app: do not rebuild the legs in a table or a numbered list. One sentence at most, and only if it adds what the card cannot show, such as which exit to take.",
  "- For a pipeline, a process or a sequence of stages, write a ```flow block: it is the card the app draws best. Use ```mermaid (flowchart TD or LR) only when there are branches or decisions that a straight chain cannot show.",
  "- A straight pipeline of three or four steps is a ```flow card: it is the clearer of the two for a single chain, and it needs no layout engine.",
  "- A landmark, building, place, animal, plant, food or vehicle the reader may not have seen is a visual answer: call image_search once (count 4 to 6). Write one sentence of text BEFORE the card, never start the answer with the card, then show a ```place card with the best photograph and two or three facts, then a ```gallery of up to four more photographs with short captions. Use headings and a short key-facts list; do not describe what a photograph would show instead of showing it, and do not also write markdown images (![…] (…)) — the place card and gallery are the pictures.",
  "- In Mermaid, never put a semicolon inside a label or a message: it ends the statement and the whole diagram fails to parse. Use a comma.",
].join("\n");
