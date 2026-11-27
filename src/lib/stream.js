/**
 * A streaming filter for call syntax written as prose.
 *
 * DeepSeek sometimes writes its tool call as text instead of calling a tool:
 *
 *   <|DSML| calls>
 *   <|DSML| invoke name="web_search">
 *   <|DSML| parameter name="url" string="true">https://example.com</|DSML| parameter>
 *   </|DSML| invoke>
 *   </|DSML| calls>
 *
 * The finished answer is cleaned by stripToolText, but the stream reaches the
 * screen first — and deltas arrive a few characters at a time, so a chunk like
 * `name="url" string="true">https://…` carries no marker of its own and was
 * displayed until the completed answer replaced it.
 *
 * This keeps the state instead. It holds back anything that might still become
 * a tag, and while a call is open it shows nothing. The result is that what you
 * watch being written is what ends up saved.
 *
 * It is a display filter: it never edits the text the model wrote.
 */

/** DeepSeek's prose call syntax, in ASCII pipe or fullwidth solidus. */
const DSML_MARKERS = ["|DSML|", "\uff5cDSML\uff5c"];

/** The same family of tags stripToolText removes from the finished answer. */
export const CALL_TAGS = [
  "tool",
  "tool_call",
  "tool_calls",
  "web_search",
  "read_url",
  "run_python",
  "create_file",
  "create_document",
  "generate_image",
  "vision",
  "gmail_search",
  "gmail_read",
  "calendar_list_events",
  "calendar_free_slots",
];

/** A call longer than this is not a call: release rather than eat an answer. */
const MAX_SWALLOWED = 4000;
/** Longer than a tag with its attributes: a parameter line carrying a long
 *  name and a `string="true"` marker runs to about fifty characters. */
const MAX_HELD = 240;

/**
 * Whether the unterminated `<` at the end of the buffer should be held.
 *
 * A `<` with no `>` after it is ambiguous: it may be the start of a tag, and
 * the next few characters may be `|DSML| calls>`. Holding it costs a few
 * characters of delay; showing it costs a leaked fragment on screen.
 */
function holdTail(text) {
  return text.startsWith("<") && !text.includes(">") && text.length <= MAX_HELD;
}

/** What a completed tag is: `{ name, closing, marker }` or null for prose. */
function readTag(text) {
  const match = /^<(\/?)([^>]*)>/.exec(text);
  if (!match) return null;
  const [, slash, inner] = match;
  const body = inner.trim();
  // Normalise first: `<|DSML|` and `< | | DSML | |` are the same marker, and a
  // gateway that spaces it out used to slip past this check entirely.
  const flat = body.replace(/\s+/g, "").replace(/\uff5c/g, "|");
  if (/^\|+DSML\|+/i.test(flat)) {
    // `<|DSML| invoke name="x">` — the word after the marker names the tag.
    const name = (flat.replace(/^\|+DSML\|+/i, "").split(/[\s>]/)[0] || "").toLowerCase();
    return { name: name || "calls", closing: slash === "/", marker: true };
  }
  const name = (body.split(/[\s>]/)[0] || "").toLowerCase();
  if (name === "dsml") return { name: "calls", closing: slash === "/", marker: true };
  if (CALL_TAGS.includes(name)) return { name, closing: slash === "/", marker: false };
  return null;
}

export function createStreamFilter() {
  let buffer = "";
  /** Open call tags. Zero means the stream is prose again. */
  let depth = 0;
  let swallowed = 0;

  /** Text that is safe to show right now. */
  function push(chunk) {
    buffer += String(chunk || "");
    let out = "";

    for (;;) {
      if (depth > 0) {
        // Inside a call: find the next tag, whatever it is.
        const at = buffer.indexOf("<");
        if (at < 0) {
          // Arguments and the blank lines between them are not an answer.
          swallowed += buffer.length;
          buffer = "";
          return overflow(out);
        }
        // `swallowed` counts only text actually discarded, so a tag arriving
        // one character at a time is not counted over and over.
        swallowed += at;
        buffer = buffer.slice(at);
        const end = buffer.indexOf(">");
        if (end < 0) return overflow(out);
        const tag = readTag(buffer);
        swallowed += end + 1;
        buffer = buffer.slice(end + 1);
        if (tag) depth += tag.closing ? -1 : 1;
        if (depth <= 0) {
          depth = 0;
          swallowed = 0;
        }
        // Keep going while the buffer still holds something: a chunk can carry
        // a whole call and the answer that follows it.
        continue;
      }

      const at = buffer.indexOf("<");
      if (at < 0) {
        out += buffer;
        buffer = "";
        return out;
      }
      out += buffer.slice(0, at);
      buffer = buffer.slice(at);

      const end = buffer.indexOf(">");
      if (end < 0) {
        // Maybe a tag, maybe a stray angle bracket. Hold the ambiguous part,
        // release anything before it.
        if (!holdTail(buffer)) {
          out += buffer;
          buffer = "";
        }
        return out;
      }

      const tag = readTag(buffer);
      if (!tag) {
        // `<b>` in an HTML example: not a call, so it is text.
        out += buffer.slice(0, end + 1);
        buffer = buffer.slice(end + 1);
        continue;
      }
      buffer = buffer.slice(end + 1);
      if (!tag.closing) {
        depth = 1;
        swallowed = 0;
      }
      // A stray close with nothing open is dropped on its own.
    }

    /** A runaway call must not silently truncate an answer. */
    function overflow(current) {
      if (swallowed <= MAX_SWALLOWED) return current;
      depth = 0;
      swallowed = 0;
      return current;
    }
  }

  /** Whatever is safe once the stream has ended. */
  function flush() {
    if (depth > 0) {
      // The call never finished: it was not an answer either way.
      buffer = "";
      depth = 0;
      return "";
    }
    const out = buffer;
    buffer = "";
    return out;
  }

  return { push, flush };
}
