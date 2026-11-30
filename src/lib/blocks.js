/**
 * The block guide: what the client can draw.
 *
 * The model writes a fenced block containing pure JSON; the app renders a card.
 * One line per block, and only the fields that matter — a long schema is
 * skimmed and then forgotten.
 *
 * Rules of this file: shapes and formatting only. The turn plan decides which
 * cards, if any, are allowed; this guide never asks for a card or a search.
 */
export const BLOCK_GUIDE = [
  "Fenced card schemas (pure JSON inside; put the JSON on the next line, never on the fence line itself). The turn plan decides which, if any, may appear:",
  '- ```place {"name":"…","image":"<url from the evidence>","tag":"…","facts":["…"],"stat":"…"} — one subject with a photograph.',
  '- ```hours {"title":"…","range":"9:00am – 6:00pm","note":"Last admission: 5:00pm","badge":"Open daily","rows":[["WEST zone","9am–6pm"]]} — opening hours.',
  '- ```flow {"title":"…","steps":[{"title":"…","detail":"…","icon":"monitor","accent":"blue","pill":false,"children":[]}],"note":"…"} — a process or an architecture, one step per stage. Icons: monitor, search, globe, lock, shield, certificate, server, key, check, user, cloud.',
  '- ```compare {"title":"…","left":{"name":"…","image":"…","tag":"…","facts":["…"]},"right":{"name":"…","image":"…","tag":"…","facts":["…"]},"note":"…"} — two subjects side by side.',
  '- ```chart {"title":"…","type":"bar|line","labels":["…"],"values":[1,2],"unit":"…","caption":"…"} — numbers across categories (bar) or over time (line).',
  "- A chart caption can state the change rather than only the level (for example, +0.18M over six years).",
  '- ```timeline {"title":"…","events":[{"date":"…","title":"…","detail":"…"}]} — dated events in order.',
  '- ```gallery {"title":"…","images":[{"url":"…","caption":"…"}]} — several photographs, each with a caption.',
  '- ```stat {"title":"…","stats":[{"label":"…","value":"…","delta":"…"}]} — a few headline numbers, each with its own value.',
  '- ```callout {"kind":"warning","title":"…","text":"…"} — a caveat set apart (kind: warning, tip or note).',
  '- ```spec {"title":"…","rows":[["Label","Value"]]} — a key-to-value sheet.',
  '- ```infographic {"title":"…","subtitle":"…","hero":{"value":"3×","label":"…","detail":"…"},"steps":[{"icon":"database","title":"…","detail":"…"}],"note":"…"} — a designed one-pager: one headline number, two to four steps with icons, and one takeaway. Icons: database, cloud, layers, bolt, chart, shield, server, users, check, route, key.',
  '- ```architecture {"title":"…","subtitle":"…","layers":[{"name":"CONVERSATION LAYER","items":[{"title":"Messages","detail":"History · Memory · Context"}]}],"note":"…"} — a layered system or stack: each layer is a rounded container, each item a card, with arrows between layers.',
  "- A ```flow is a chain: each step causes or follows the one before it. Parallel ideas — three arenas, five habits, a list of tips — are headings and bullets, never a flow. A flow whose steps are independent is a picture that explains nothing; do not draw one.",
  "- Any terminal command goes in a fenced block with its language: ```bash for curl, npm, npx, git, docker, psql, wrangler, a shell script or a sequence of commands; ```powershell on Windows. Never put a command in running text or inline code: the app draws a Copy button on every fenced block, and a command in prose has to be selected by hand. One command per block when the reader is meant to run them one at a time.",
  "- Never write a ```document block: it is not a card schema. A prepared file is linked by the engine.",
  "- A flight card already shows its number, times, gates and status. Prose adds only what changed and what to do next. Two sentences at most.",
  "- A transit card already shows its legs. Prose adds only practical context the card cannot show, such as which exit to take: one sentence at most.",
  "- ```mermaid (flowchart TD or LR) — a branching diagram or decision flow; this fence contains Mermaid source, not JSON.",
  "- In Mermaid, never put a semicolon inside a label or a message: it ends the statement and the whole diagram fails to parse. Use a comma.",
].join("\n");
