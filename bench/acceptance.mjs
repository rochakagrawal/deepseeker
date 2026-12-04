/** Extract the final visible answer from DeepSeeker's streaming protocol. */
export function applyAnswerEvent(state, event) {
  if (event.type === "reset") state.visible = "";
  if (event.type === "delta") state.visible += String(event.text || "");
  if (event.type === "done") {
    state.done = true;
    state.incomplete = event.incomplete === true;
    state.model = event.conversation?.model || null;
    state.tools = (event.toolsUsed || []).map(({ name }) => name);
    const saved = event.conversation?.messages?.findLast((message) => message.role === "assistant");
    state.saved = typeof saved?.content === "string" ? saved.content : null;
  }
}

export function answerFailures(state) {
  if (!state.done) return ["stream ended before completion"];
  const failures = [];
  if (state.incomplete) failures.push("answer is marked incomplete");
  if (state.saved === null) failures.push("final answer was not saved");
  else if (!state.saved.trim()) failures.push("saved answer is empty");
  else if (state.visible !== state.saved) failures.push("streamed and saved answers differ");
  return failures;
}

export function acceptanceFailures(result, expect = {}) {
  if (result.error) return [result.error];
  const failures = [];
  const text = result.text.normalize("NFKC").replace(/[\u2010\u2011]/g, "-");
  for (const [label, pattern] of Object.entries(expect.requiredContent || {})) {
    if (!new RegExp(pattern, "iu").test(text)) failures.push(`missing ${label}`);
  }
  for (const [label, pattern] of Object.entries(expect.forbiddenContent || {})) {
    if (new RegExp(pattern, "iu").test(text)) failures.push(`unexpected ${label}`);
  }
  if (expect.maxWords && result.words > expect.maxWords) failures.push(`exceeded ${expect.maxWords} words`);
  if (expect.singleSentence) {
    const segments = [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(text)];
    if (segments.filter(({ segment }) => segment.trim()).length !== 1 || /\r?\n|^(?:#|[-*] |[0-9]+\. )/.test(text)) {
      failures.push("expected one sentence without headings or lists");
    }
  }
  if (expect.paragraphs && text.trim().split(/\r?\n[ \t]*\r?\n/).length !== expect.paragraphs) {
    failures.push(`expected ${expect.paragraphs} paragraphs`);
  }
  let after = 0;
  for (const pattern of expect.contentOrder || []) {
    const match = new RegExp(pattern, "iu").exec(text.slice(after));
    if (!match) {
      failures.push(`missing or out of order: ${pattern}`);
      break;
    }
    after += match.index + match[0].length;
  }
  if (expect.card && !result.cards.includes(expect.card)) failures.push(`missing ${expect.card} card`);
  if (expect.images && result.images === 0) failures.push("image missing");
  if (expect.images === false && result.images > 0) failures.push("unexpected image");
  if (expect.sources && result.sources === 0) failures.push("sources missing");
  if (expect.minInlineCitations) {
    const body = text.split(/\n(?:#{1,6} )?Sources:\s*\n/i, 1)[0];
    const citations = [...body.matchAll(/\[\[\d{1,2}\]\]\(https?:\/\/[^\s)]+\)/g)];
    if (citations.length < expect.minInlineCitations) failures.push("verified inline citations missing");
  }
  if (expect.enforceMaxSeconds && result.seconds > expect.maxSeconds) {
    failures.push(`completion exceeded ${expect.maxSeconds}s`);
  }
  if (expect.maxFirstSeconds && (!Number.isFinite(result.firstDelta) || result.firstDelta > expect.maxFirstSeconds)) {
    failures.push(`first text exceeded ${expect.maxFirstSeconds}s`);
  }
  if (expect.noTools && result.tools.length) failures.push("called tools for a direct question");
  return failures;
}


export function countVisualImages(text) {
  const urls = new Set();
  const add = (url) => {
    if (typeof url === "string" && /^(?:https?:\/\/|\/media\/)/i.test(url)) urls.add(url);
  };
  for (const match of text.matchAll(/!\[[^\]]*\]\(([^\s)]+)/g)) add(match[1]);
  for (const match of text.matchAll(/\x60{3}(gallery|place|photoannotation)[ \t]*\r?\n([\s\S]*?)\x60{3}/gi)) {
    try {
      const data = JSON.parse(match[2]);
      if (match[1].toLowerCase() === "gallery") {
        for (const image of Array.isArray(data?.images) ? data.images : []) add(typeof image === "string" ? image : image?.url);
      } else {
        add(data?.image);
      }
    } catch {
      // Invalid card data does not count as a displayed image.
    }
  }
  return urls.size;
}
