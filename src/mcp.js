/**
 * Composio Connect MCP client (read-only Gmail and Calendar).
 *
 * Composio exposes a router, not one tool per action: you search for a tool,
 * read its schema, then execute it. Doing that from the model would cost two
 * extra completion round trips per question, so this module keeps the router
 * on the server and offers the four reads that are actually needed as ordinary
 * function tools. One model call, one MCP call, one answer.
 *
 * The API key lives on the Worker (`COMPOSIO_API_KEY`); the phone and the Mac
 * never see it. Only read tools are exposed: nothing here can send, delete,
 * invite, or move anything.
 */

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { GROQ_MODELS } from "./lib/models.js";
import { buildDocument } from "./documents.js";
import { sgtToday } from "./lib/flightDate.js";
import { callsignCandidates } from "./lib/airlines.js";
import { focusedReading, readingNote } from "./lib/focus.js";

const MCP_URL = "https://connect.composio.dev/mcp";
const PROTOCOL_VERSION = "2025-06-18";
const SESSION_TTL = 30 * 60 * 1000;
const CALL_TIMEOUT = 25_000;
const MAX_RESULT_CHARS = 9000;

/** A warm isolate reuses the MCP session; a cold one pays one handshake. */
let session = null;

function apiKey(env) {
  return typeof env?.COMPOSIO_API_KEY === "string" ? env.COMPOSIO_API_KEY.trim() : "";
}

/** Which settings switch owns a tool; "" when the tool is not group-gated. */
export function toolGroupFor(name) {
  return TOOL_GROUPS[name] || "";
}

export function toolsAvailable(env) {
  return apiKey(env).length > 0;
}

function clamp(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(Math.max(Math.trunc(number), min), max);
}

/**
 * The four tools offered to the model. Hand-written schemas, because the
 * upstream ones are large and every token here is paid on each tool turn.
 */
const TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "gmail_search",
      description:
        "Search the user's Gmail. Returns each matching message with its id, date, sender, subject and the first part of the body, then a next_page_token. Use Gmail query syntax, e.g. 'from:bank newer_than:7d' or 'is:unread'. To see more of the same search, call again with that token — never re-run the query, which returns the same first page and makes you rebuild the list from scratch. The body excerpt usually answers the question on its own — only call gmail_read when you need the rest of one specific message.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Gmail search query." },
          max_results: { type: "integer", minimum: 1, maximum: 40, description: "How many messages to return, up to 40. Larger values page internally. Default 10." },
          page_token: { type: "string", description: "The next_page_token from an earlier call with the same query, to fetch the following page." },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "gmail_read",
      description:
        "Read one Gmail message in full by its message id, including the body text. To read several, call this tool several times in the SAME reply — all the ids at once — instead of one reply per message. Each reply is a full model round, so batching is what keeps a long task quick.",
      parameters: {
        type: "object",
        properties: { message_id: { type: "string", description: "The id from gmail_search results." } },
        required: ["message_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "calendar_list_events",
      description:
        "List Google Calendar events in a time range. Use RFC3339 timestamps, e.g. 2026-11-06T00:00:00+08:00.",
      parameters: {
        type: "object",
        properties: {
          time_min: { type: "string", description: "Start of the range, RFC3339 with offset." },
          time_max: { type: "string", description: "End of the range, RFC3339 with offset." },
          calendar_id: { type: "string", description: "Calendar id, or 'primary'. Defaults to primary." },
          max_results: { type: "integer", minimum: 1, maximum: 50, description: "Default 25." },
        },
        required: ["time_min", "time_max"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "calendar_free_slots",
      description:
        "Find busy periods and free gaps in Google Calendar between two RFC3339 timestamps. Use this for 'when am I free' questions.",
      parameters: {
        type: "object",
        properties: {
          time_min: { type: "string", description: "Start of the range, RFC3339 with offset." },
          time_max: { type: "string", description: "End of the range, RFC3339 with offset." },
          timezone: { type: "string", description: "IANA zone for the result, e.g. Asia/Singapore." },
        },
        required: ["time_min", "time_max"],
      },
    },
  },
];

export function toolDefinitions(groups) {
  return [
    ...TOOL_DEFS,
    WEB_TOOL,
    IMAGE_SEARCH_TOOL,
    MAP_TOOL,
    READ_TOOL,
    WOLFRAM_TOOL,
    GITHUB_TOOL,
    LTA_TOOL,
    CLOUDFLARE_TOOL,
    SGDATA_TOOL,
    FLIGHT_TOOL,
    WATCH_TOOL,
    MARKET_TOOL,
    MAPBOX_TOOL,
    RESEARCH_TOOL,
    TRANSIT_TOOL,
    PYTHON_TOOL,
    FILE_TOOL,
    DOCUMENT_TOOL,
    EDIT_PDF_TOOL,
    IMAGE_TOOL,
    EDIT_IMAGE_TOOL,
  ].filter(
    (tool) => !groups || groups[TOOL_GROUPS[tool.function.name]] === true,
  );
}

/**
 * Memories are written by the model only when the user asks for it. This tool
 * needs no external key, so it is offered even when Composio is not configured.
 */
const MEMORY_TOOL = {
  type: "function",
  function: {
    name: "save_memory",
    description:
      "Save a durable preference or fact the user explicitly asked you to remember for future conversations. Use it only when the user says to remember, note, or keep something, or states a lasting preference ('from now on', 'always', 'I prefer'). Call it once with a short title and the rule itself. Do not save passwords, tokens, card numbers or anything transient, and never save a note about the current turn, a failure, a missing tool or a placeholder — that is not a memory. After it succeeds, confirm briefly.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Three to eight words naming the memory." },
        content: { type: "string", description: "The instruction or preference, written as a rule for future replies." },
        tags: { type: "string", description: "Optional comma-separated keywords that help find it later." },
      },
      required: ["title", "content"],
    },
  },
};

/** Read the detail behind the short profile: projects, history, preferences. */
const RECALL_TOOL = {
  type: "function",
  function: {
    name: "recall_memory",
    description:
      "Look up the user's saved profile details when the answer depends on something specific about them: their projects, employers, writing rules, family, or past decisions. The short profile is already in your context; use this when it is not enough. Returns the matching entries, or nothing when none match.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look up, e.g. 'Vibe branch rules' or 'writing preferences'." },
      },
      required: ["query"],
    },
  },
};

/** The tools that work without a Composio key. */
export function memoryToolDefinitions() {
  return [MEMORY_TOOL, RECALL_TOOL];
}

/** True when the question is asking for a fact to be kept. */
export function wantsMemory(message) {
  const text = String(message || "");
  // "I can't remember my password" is a question, not an instruction to store.
  if (/\b(can(?:'|no)t|couldn't|don't|do not|didn't)\s+remember\b/i.test(text)) return false;
  return /\b(remember|memori[sz]e|keep in mind|don't forget|do not forget|from now on|going forward|note that|save this)\b/i.test(
    text,
  );
}

/** Tool names grouped by the setting that switches them on. */
const TOOL_GROUPS = {
  gmail_search: "gmail",
  gmail_read: "gmail",
  calendar_list_events: "calendar",
  calendar_free_slots: "calendar",
  web_search: "web",
  image_search: "web",
  show_map: "web",
  read_url: "web",
  research: "web",
  transit_route: "web",
  wolfram: "web",
  github_search: "code",
  cloudflare: "code",
  flight: "web",
  watch: "web",
  sg_data: "web",
  sg_bus_arrivals: "web",
  market: "web",
  mapbox_route: "web",
  run_python: "code",
  create_file: "code",
  create_document: "code",
  edit_pdf: "code",
  generate_image: "image",
  edit_image: "image",
};

const WEB_TOOL = {
  type: "function",
  function: {
    name: "web_search",
    description:
      "Search the live web through the configured index. Use it whenever the answer depends on current information: news, prices, releases, scores, dates after your training data, or anything the user calls 'latest', 'today' or 'right now'. Set news=true for dated news coverage; that lane prefers a source-rated news index.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to search for." },
        news: { type: "boolean", description: "Use the news index for headlines and recent events." },
        freshness: {
          type: "string",
          enum: ["day", "week", "month", "year"],
          description: "How recent the results should be. Default week for news.",
        },
        count: { type: "integer", minimum: 1, maximum: 8, description: "Results to return. Default 5." },
        objective: {
          type: "string",
          description:
            "What this search is for: the task or decision behind the query. Say which documents should rank first and which facts to pull from them.",
        },
      },
      required: ["query"],
    },
  },
};

const IMAGE_SEARCH_TOOL = {
  type: "function",
  function: {
    name: "image_search",
    description:
      "Find real photographs on the web (Brave image index) and return ranked candidate image URLs with their source page. This finds existing pictures; it does not generate them. Call it whenever one or more genuinely relevant photographs would help the answer. You decide whether to show none, one, or several; the engine never forces an image or gallery.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What the picture should show." },
        focus: { type: "string", description: "Optional exact subject/name to rank for." },
        current: { type: "boolean", description: "Prefer the current officeholder/person and down-rank predecessors." },
        count: { type: "integer", minimum: 1, maximum: 8, description: "How many results. Default 6." },
      },
      required: ["query"],
    },
  },
};

const MAP_TOOL = {
  type: "function",
  function: {
    name: "show_map",
    description:
      "Show a map for a place. Use it when the answer depends on location — how to get somewhere, what is nearby, where a place sits. Do not use it for a value such as a height, price, population or date, and never as decoration. The app draws the map from the place name; you do not need to write coordinates or any markup.",
    parameters: {
      type: "object",
      properties: {
        place: { type: "string", description: "The place to show, e.g. 'Kangchenjunga base camp'." },
      },
      required: ["place"],
    },
  },
};

const FLIGHT_TOOL = {
  type: "function",
  function: {
    name: "flight",
    description:
      "Live flight tracking by flight number: current position, altitude, speed, heading, whether it is airborne, scheduled departure and arrival times, terminal, gate and delay, and an arrival estimate from the aircraft's progress. Use it for 'where is EK354', 'track AI 2381', 'is my flight in the air'. A flight that has not departed, or is outside receiver coverage, has no position; that is not proof the aircraft is parked.",
    parameters: {
      type: "object",
      properties: {
        flight: { type: "string", description: "Flight number as shown on the ticket, e.g. EK354, SQ322, AK123." },
        date: {
          type: "string",
          description: "Optional day, YYYY-MM-DD, for a future flight ('tomorrow'). Today when omitted.",
        },
      },
      required: ["flight"],
    },
  },
};

const WATCH_TOOL = {
  type: "function",
  function: {
    name: "watch",
    description:
      "Set a watch: the app checks in the background and notifies the user when something changes, even with the app closed. Use it when someone says 'tell me when…', 'let me know when…', 'watch this flight'. Only set a watch the user actually asked for.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["flight"], description: "What to watch. Currently flights." },
        target: { type: "string", description: "For a flight, the flight number, e.g. EK354." },
        condition: { type: "string", enum: ["landed", "departed"], description: "What event to tell them about." },
      },
      required: ["kind", "target", "condition"],
    },
  },
};

const CLOUDFLARE_TOOL = {
  type: "function",
  function: {
    name: "cloudflare",
    description:
      "Read the Cloudflare account: domains (zones), DNS records for a domain, or the Workers scripts deployed. Use it for questions about the user's own Cloudflare setup — 'what domains do I have', 'what DNS records does example.com have', 'which workers are deployed'. Read-only.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["zones", "dns", "workers"], description: "zones for domains, dns for one domain's records, workers for deployed scripts." },
        domain: { type: "string", description: "For kind=dns, the domain whose records to list, e.g. getquantumready.app." },
      },
      required: ["kind"],
    },
  },
};

const SGDATA_TOOL = {
  type: "function",
  function: {
    name: "sg_data",
    description:
      "Singapore open data (data.gov.sg): find a dataset by name, or read rows from one. Use it for official Singapore statistics — HDB resale prices, population, dengue clusters, hawker centres, school enrolment. Search first, then read rows with the dataset id it returns.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["search", "rows"], description: "search to find datasets, rows to read one." },
        query: { type: "string", description: "For search: what to look for, e.g. 'HDB resale price'." },
        dataset_id: { type: "string", description: "For rows: the id from a search result." },
        limit: { type: "integer", minimum: 1, maximum: 20, description: "Rows to return. Default 5." },
      },
      required: ["kind"],
    },
  },
};

const GITHUB_TOOL = {
  type: "function",
  function: {
    name: "github_search",
    description:
      "Search GitHub: repositories, issues and pull requests, or code. Use it for anything about an open-source project, a library's popularity or activity, an error someone has already reported, or whether a feature exists.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["repos", "issues", "code"], description: "repos for projects, issues for tickets and PRs, code for source." },
        query: { type: "string", description: "Search terms, e.g. 'cloudflare workers durable objects' or 'repo:vercel/next.js memory leak'." },
      },
      required: ["query"],
    },
  },
};

const LTA_TOOL = {
  type: "function",
  function: {
    name: "sg_bus_arrivals",
    description:
      "Live Singapore bus arrivals for a bus stop: the next three buses for each service, with minutes and crowd level. Use it when someone asks when the next bus is coming. Needs the five-digit stop code shown on the bus stop sign; if you do not have it, ask, or use transit_route for directions instead.",
    parameters: {
      type: "object",
      properties: {
        stop_code: { type: "string", description: "Five-digit LTA bus stop code, e.g. 75129." },
        service: { type: "string", description: "Optional bus number to filter to, e.g. 382." },
      },
      required: ["stop_code"],
    },
  },
};

const WOLFRAM_TOOL = {
  type: "function",
  function: {
    name: "wolfram",
    description:
      "Exact computation and curated data: algebra, calculus, equations, units and conversions, dates, statistics, physical constants, populations, distances, chemistry. Use it whenever the answer must be calculated precisely or comes from a reference dataset — do not do that arithmetic in your head.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to compute or look up, in plain words or maths notation, e.g. 'integrate x^2 sin(x) dx' or 'population of Singapore 2026'." },
      },
      required: ["query"],
    },
  },
};

const MARKET_TOOL = {
  type: "function",
  function: {
    name: "market",
    description:
      "Financial data: a share price, company news, or a currency conversion. Use it for any ticker, share price, market move, or exchange rate — never answer those from memory, they change by the minute.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["quote", "news", "fx"], description: "quote for a price, news for headlines, fx for a currency rate." },
        symbol: { type: "string", description: "Ticker for quote or news, e.g. AAPL, TSLA, NVDA." },
        base: { type: "string", description: "Currency to convert from, e.g. SGD." },
        quote: { type: "string", description: "Currency to convert to, e.g. INR." },
      },
      required: ["kind"],
    },
  },
};

const MAPBOX_TOOL = {
  type: "function",
  function: {
    name: "mapbox_route",
    description:
      "Driving, walking or cycling directions anywhere in the world, outside Singapore. Use transit_route for Singapore public transport instead. Returns distance, duration and the main roads.",
    parameters: {
      type: "object",
      properties: {
        from: { type: "string", description: "Starting place or address." },
        to: { type: "string", description: "Destination place or address." },
        mode: { type: "string", enum: ["driving", "walking", "cycling"], description: "Defaults to driving." },
      },
      required: ["from", "to"],
    },
  },
};

const RESEARCH_TOOL = {
  type: "function",
  function: {
    name: "research",
    description:
      "Look something up on the web and get back ONE evidence packet: the top ten results with snippets, plus the readable text of the three most relevant pages. Use this instead of web_search for anything current — news, prices, reviews, releases, people, companies, 'what happened with X'. One call is normally enough; ask a second only when the packet genuinely lacks the fact. Planning to open pages yourself is wasted: the pages are already in the packet.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look up. Write it as a search query, not a sentence." },
        focus: { type: "string", description: "What to pull out of the results, e.g. 'the price and the release date'." },
      },
      required: ["query"],
    },
  },
};

const TRANSIT_TOOL = {
  type: "function",
  function: {
    name: "transit_route",
    description:
      "Public transport directions in Singapore: bus and MRT legs with service numbers, walking time, total duration and fare. Use it whenever the question is how to get from one place to another in Singapore — 'which bus goes from X to Y', 'how do I get to Y from here'. Give place names, not coordinates. Do not answer route questions from memory.",
    parameters: {
      type: "object",
      properties: {
        from: { type: "string", description: "Starting place name, e.g. 'Livia, Pasir Ris Grove' or a postal code." },
        to: { type: "string", description: "Destination place name, e.g. 'Punggol' or a postal code." },
      },
      required: ["from", "to"],
    },
  },
};

const EDIT_PDF_TOOL = {
  type: "function",
  function: {
    name: "edit_pdf",
    description:
      "Edit an attached PDF and return a new PDF: place an image on a page at a chosen position, or overlay a line of text. Use it when the user asks to embed a graphic or logo in an existing PDF, stamp a picture, or add a short line to it. Give the PDF URL from the attachment note and the image URL from its note; coordinates are points from the page's top-left corner.",
    parameters: {
      type: "object",
      properties: {
        file: { type: "string", description: "URL or /media/ path of the PDF to edit." },
        image: { type: "string", description: "URL or /media/ path of the image to place." },
        page: { type: "integer", minimum: 1, description: "Page number, 1 based. Default 1." },
        x: { type: "number", description: "Left offset in points from the page's left edge." },
        y: { type: "number", description: "Top offset in points from the page's top edge." },
        width: { type: "number", description: "Image width in points. Default a quarter of the page width." },
        height: { type: "number", description: "Image height in points. Default keeps the image's ratio." },
        text: { type: "string", description: "Optional line of text to overlay." },
        textSize: { type: "number", description: "Font size for the overlaid text. Default 12." },
      },
      required: ["file"],
    },
  },
};

const PYTHON_TOOL = {
  type: "function",
  function: {
    name: "run_python",
    description:
      "Run Python in a sandbox and return what it prints. Use it for arithmetic, statistics, parsing CSV or JSON the user pasted, or checking a calculation. The sandbox cannot see the user's files, so include the data in the code.",
    parameters: {
      type: "object",
      properties: {
        code: { type: "string", description: "Python source. Print the results you want to see." },
      },
      required: ["code"],
    },
  },
};

const DOCUMENT_TOOL = {
  type: "function",
  function: {
    name: "create_document",
    description:
      "Create a real document the user can download and open: a slide deck (pptx), a Word document (docx), or a PDF. All three formats are available — never claim you cannot produce a PDF. Use it whenever the answer is a report, deck, brief, proposal, plan, letter or one-pager. Write the content as sections; each section becomes a slide in a deck and a headed block in docx and pdf. For a workflow, flow chart or diagram, put the boxes in `diagram` instead of describing them in prose: the PDF draws the boxes and arrows on one page. PDFs may not contain fillable form fields or editable checkboxes; if the user must tick boxes, use docx.",
    parameters: {
      type: "object",
      properties: {
        filename: { type: "string", description: "Name without the extension, e.g. 'pqc-brief'." },
        format: { type: "string", enum: ["pptx", "docx", "pdf"], description: "pptx for slides, docx for Word, pdf for print." },
        title: { type: "string", description: "Short document title. Not a list of the diagram boxes." },
        subtitle: { type: "string", description: "Optional subtitle or one-line summary." },
        diagram: {
          type: "object",
          description:
            "A workflow or flow chart: 2 to 6 boxes in order and optional labels on the arrows between them. Drawn as its own page in the PDF, and in words nowhere else. When this is set the document is the diagram page, so leave sections empty.",
          properties: {
            title: { type: "string", description: "Optional heading above the diagram." },
            boxes: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  label: { type: "string", description: "The box title, a few words." },
                  detail: { type: "string", description: "Optional second line inside the box, at most eight words." },
                },
                required: ["label"],
              },
            },
            arrows: {
              type: "array",
              items: { type: "string" },
              description: "A short label for each arrow, in order: what moves between the two stages.",
            },
            notes: {
              type: "array",
              items: { type: "string" },
              description:
                "Two or three one-line takeaways printed under the diagram. Each explains why the flow is shaped this way, or what breaks without a stage — not a restatement of a box label.",
            },
          },
          required: ["boxes"],
        },
        sections: {
          type: "array",
          description: "The document body, in order.",
          items: {
            type: "object",
            properties: {
              heading: { type: "string", description: "Section heading." },
              paragraphs: { type: "array", items: { type: "string" }, description: "Prose paragraphs." },
              bullets: { type: "array", items: { type: "string" }, description: "Short bullet points." },
            },
            required: ["heading"],
          },
        },
      },
      required: ["filename", "format", "title", "sections"],
    },
  },
};

const IMAGE_TOOL = {
  type: "function",
  function: {
    name: "generate_image",
    description:
      "Generate an image from a text prompt and return a link to it. Use it when the user asks for a picture, illustration, logo, card, or any visual. The result is a square PNG. Never use this for a diagram, flowchart, architecture, chart, or anything containing words: an image model approximates pixels, so labels and connections come out wrong. Write a ```flow card instead (or ```mermaid when it branches) and the app draws it exactly.",
    parameters: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Detailed description of the image." },
      },
      required: ["prompt"],
    },
  },
};

const EDIT_IMAGE_TOOL = {
  type: "function",
  function: {
    name: "edit_image",
    description:
      "Edit or restyle an existing image: take an image URL (an attachment the user made, one you generated, or a photo from the evidence) and a prompt describing the change, and return a link to the edited PNG. Use it for 'make this look like…', 'change the background', 'turn this into a sketch', 'add/remove…'. It cannot add legible text or labels.",
    parameters: {
      type: "object",
      properties: {
        image: { type: "string", description: "http(s) URL of the source image, or a data: URL." },
        prompt: { type: "string", description: "What to change, e.g. 'a watercolour version of this photo'." },
        strength: {
          type: "number",
          description: "0.2 keeps the original closely; 0.9 reimagines it. Default 0.6.",
        },
      },
      required: ["image", "prompt"],
    },
  },
};

const FILE_TOOL = {
  type: "function",
  function: {
    name: "create_file",
    description:
      "Create a file the user can download: a filled table (csv), a report (md), plain text (txt), JSON, or a simple HTML page. Use it whenever the answer should be a file rather than a message — for example filling in a form's fields.",
    parameters: {
      type: "object",
      properties: {
        filename: { type: "string", description: "Name without the extension, e.g. 'filled-form'." },
        format: { type: "string", enum: ["csv", "md", "txt", "json", "html"], description: "File type." },
        content: { type: "string", description: "The whole file contents." },
      },
      required: ["filename", "format", "content"],
    },
  },
};

const READ_TOOL = {
  type: "function",
  function: {
    name: "read_url",
    description:
      "Open a specific web page and return its readable text. Use this whenever the user pastes a link or asks about a particular page (a GitHub repo, an article, docs). Do not search for the URL instead.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "The full http or https URL." },
        focus: {
          type: "string",
          description:
            "What the answer should come from this page. On a long page the passages that match this are returned instead of the beginning.",
        },
      },
      required: ["url"],
    },
  },
};

/** The images a page leads with: og:image first, then the first few <img>. */
function pageImages(html, base) {
  const found = new Set();
  const og =
    /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i.exec(html) ||
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i.exec(html);
  if (og) found.add(og[1]);
  for (const match of html.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)) {
    found.add(match[1]);
    if (found.size >= 8) break;
  }
  const out = [];
  for (const raw of found) {
    try {
      const absolute = new URL(raw.replace(/&amp;/g, "&"), base).toString();
      if (!/^https?:/i.test(absolute)) continue;
      if (/\.(svg|gif)(\?|$)/i.test(absolute)) continue;
      out.push(absolute);
    } catch {
      // Relative or malformed; skip it.
    }
  }
  return [...new Set(out)].slice(0, 4);
}

/** Crude but effective: strip the parts of a page a reader would skip. */
function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

const FILE_TYPES = {
  csv: "text/csv; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  json: "application/json; charset=utf-8",
  html: "text/html; charset=utf-8",
};

async function runCreateFile(env, args) {
  const format = Object.keys(FILE_TYPES).includes(args?.format) ? args.format : "txt";
  const content = String(args?.content || "");
  if (!content.trim()) throw new Error("The file needs some content.");
  const safeName =
    String(args?.filename || "file")
      .replace(/[^\w.-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "file";

  const key = `media/${crypto.randomUUID()}.${format}`;
  // The object key is a UUID; the name the user sees is what a download should
  // save as, so it travels with the object.
  await env.MEDIA.put(key, content, {
    httpMetadata: {
      contentType: FILE_TYPES[format],
      contentDisposition: `attachment; filename="${safeName}.${format}"`,
    },
  });
  await env.DB.prepare("INSERT OR IGNORE INTO media (key, created_at) VALUES (?, ?)").bind(key, Date.now()).run();
  return `Created ${safeName}.${format}: /${key}\nGive the user this link as a markdown link labelled "Download ${safeName}.${format}".`;
}

async function runCreateDocument(env, args) {
  const safeName =
    String(args?.filename || "document")
      .replace(/[^\w.-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "document";

  // Built here rather than in the sandbox: a deck is tens of kilobytes of
  // binary, and the sandbox only answers with text.
  const document = buildDocument(args || {});
  if (document.bytes.length < 200) throw new Error("The document came out empty; add some sections.");

  const key = `media/${crypto.randomUUID()}.${document.extension}`;
  await env.MEDIA.put(key, document.bytes, {
    httpMetadata: {
      contentType: document.contentType,
      contentDisposition: `attachment; filename="${safeName}.${document.extension}"`,
    },
  });
  await env.DB.prepare("INSERT OR IGNORE INTO media (key, created_at) VALUES (?, ?)").bind(key, Date.now()).run();
  const base = String(env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  const url = base ? `${base}/${key}` : `/${key}`;
  return `Created ${safeName}.${document.extension} (${Math.round(document.bytes.length / 1024)} KB): ${url}\nGive the user this link as a markdown link labelled "Download ${safeName}.${document.extension}".`;
}

/**
 * Decoding base64 with `Uint8Array.from` over the mapped characters measures at
 * ~38x the image in heap (73 MB for a 2 MB picture), because it materialises the
 * whole string as a mapped array before building the view. In an isolate with a
 * 128 MB ceiling that is enough to be killed with error 1102. Decoding into a
 * preallocated buffer costs the size of the image plus the base64 text, and
 * nothing else.
 */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

function decodeImageBase64(value) {
  const text = String(value).replace(/\s/g, "");
  // Refuse before atob: a runaway string is the allocation we are avoiding.
  if (text.length > MAX_IMAGE_BYTES * 2) throw new Error("The generated image was larger than 8 MB.");
  const binary = atob(text);
  if (binary.length > MAX_IMAGE_BYTES) throw new Error("The generated image was larger than 8 MB.");
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function runGenerateImage(env, args) {
  if (typeof env?.AI?.run !== "function") {
    throw new Error("Image generation is not available on this Worker (AI binding missing).");
  }
  const prompt = String(args?.prompt || "").trim().slice(0, 1000);
  if (!prompt) throw new Error("A prompt is required.");

  const extract = (result) => {
    if (result instanceof ArrayBuffer) return new Uint8Array(result);
    if (result instanceof Uint8Array) return result;
    if (result?.image instanceof ArrayBuffer) return new Uint8Array(result.image);
    if (result?.image instanceof Uint8Array) return result.image;
    if (result?.image instanceof Array) return new Uint8Array(result.image);
    if (typeof result?.image === "string") return decodeImageBase64(result.image);
    return null;
  };

  // One model, two attempts. flux-1-schnell is the only text-to-image model on
  // this account that returns bytes with this call shape (SDXL Lightning and
  // Leonardo answer with an empty object). Its safety filter occasionally
  // refuses a harmless prompt, so the retry restates it plainly.
  let bytes = null;
  let lastError = null;
  for (const attempt of [prompt, `simple clean illustration, ${prompt}`]) {
    try {
      const result = await env.AI.run("@cf/black-forest-labs/flux-1-schnell", { prompt: attempt });
      bytes = extract(result);
      if (bytes && bytes.byteLength >= 100) break;
      lastError = new Error("The image model returned no image.");
    } catch (error) {
      lastError = error;
      console.log("image model failed", error instanceof Error ? error.message : String(error));
    }
  }
  if (!bytes) throw lastError || new Error("The image model returned no image.");
  if (!bytes || bytes.byteLength < 100) throw new Error("The image model returned no image.");
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error("The generated image was larger than 8 MB.");

  const key = `media/${crypto.randomUUID()}.png`;
  await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: "image/png" } });
  await env.DB.prepare("INSERT OR IGNORE INTO media (key, created_at) VALUES (?, ?)").bind(key, Date.now()).run();
  const base = String(env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  const url = base ? `${base}/${key}` : `/${key}`;
  return `Generated image: ${url}\nGive the user this link as a markdown image: ![${prompt.slice(0, 60)}](${url})`;
}

/** Read the source image for an edit: http(s), a data URL, or an R2 key. */
async function readImageBytes(env, value) {
  const source = String(value || "").trim();
  if (!source) throw new Error("An image URL is required.");
  const data = /^data:([^;]+);base64,(.*)$/i.exec(source);
  if (data) {
    const binary = atob(data[2]);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }
  if (!/^https?:/i.test(source)) throw new Error("The image must be an http(s) or data URL.");
  const base = String(env?.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  // Our own media is in R2: no network round trip.
  if (base && source.startsWith(`${base}/media/`)) {
    const object = await env.MEDIA.get(source.slice(base.length + 1));
    if (object) return new Uint8Array(await object.arrayBuffer());
  }
  const response = await fetch(source, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`The source image could not be fetched (${response.status}).`);
  const type = response.headers.get("content-type") || "";
  if (!type.startsWith("image/")) throw new Error("That URL is not an image.");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error("The source image is larger than 8 MB.");
  return bytes;
}

/**
 * Edit an image with Workers AI's img2img model.
 *
 * Free within the plan, like generate_image: no key, no third-party account.
 * It is a 512px Stable Diffusion model, so it restyles and re-imagines; it does
 * not retouch at full resolution and it cannot write legible text.
 */
/** Pixel size of a PNG or JPEG, so an edit keeps the photo's shape. */
function imageSize(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data.length > 24 && data[0] === 0x89 && data[1] === 0x50) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
    let at = 2;
    while (at + 9 < data.length) {
      if (data[at] !== 0xff) {
        at += 1;
        continue;
      }
      const marker = data[at + 1];
      const length = (data[at + 2] << 8) | data[at + 3];
      // SOF0..SOF15, excluding DHT (C4), JPG (C8) and DAC (CC).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return {
          height: (data[at + 5] << 8) | data[at + 6],
          width: (data[at + 7] << 8) | data[at + 8],
        };
      }
      at += 2 + length;
    }
  }
  return null;
}

async function runEditImage(env, args) {
  const prompt = String(args?.prompt || "").trim().slice(0, 1000);
  if (!prompt) throw new Error("A prompt is required.");
  const source = await readImageBytes(env, args?.image);
  const token = String(env?.CLOUDFLARE_API_TOKEN || "").trim();
  if (!token) {
    throw new Error("Image editing needs the Cloudflare API token on this Worker.");
  }
  // The binding's `multipart` contract is undocumented and rejected every shape
  // tried; the REST endpoint takes a normal multipart form and is the documented
  // way to send an image to a model. Same model, same free neuron allowance.
  const account = "b8ee1904e33777adee1b4002ce430af9";
  const model = "@cf/black-forest-labs/flux-2-klein-4b";
  // FLUX.2 names reference images input_image_0..3. The undocumented field
  // "input_image" was silently ignored, so every "edit" was really a fresh
  // text-to-image generation: new faces, new room, same words in the prompt.
  const form = new FormData();
  form.append(
    "prompt",
    `Using image 0 as the source, change only what is asked and keep everything else ` +
      `(the same people, faces, poses, clothing and background) unchanged. ${prompt}`,
  );
  form.append("input_image_0", new Blob([source], { type: "image/png" }), "input.png");
  // Keep the photo's shape. Without this the model answers in its default
  // square and a portrait or landscape picture loses its edges.
  const size = imageSize(source);
  if (size && size.width > 0 && size.height > 0) {
    const limit = 1024;
    const scale = Math.min(limit / size.width, limit / size.height);
    const round16 = (value) => Math.max(256, Math.round((value * scale) / 16) * 16);
    form.append("width", String(round16(size.width)));
    form.append("height", String(round16(size.height)));
  }
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${model}`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: form,
      signal: AbortSignal.timeout(90000),
    },
  );
  const type = response.headers.get("content-type") || "";
  let bytes = null;
  if (type.startsWith("image/")) {
    bytes = new Uint8Array(await response.arrayBuffer());
  } else {
    const text = await response.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    if (!response.ok || data?.success === false) {
      const detail =
        data?.errors?.[0]?.message || data?.error?.message || text.slice(0, 200) || `HTTP ${response.status}`;
      throw new Error(`Image editing failed: ${detail}`);
    }
    const image = data?.result?.image;
    if (typeof image === "string") bytes = decodeImageBase64(image);
  }
  if (!bytes || bytes.byteLength < 100) throw new Error("The edit model returned no image.");
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error("The edited image was larger than 8 MB.");
  const key = `media/${crypto.randomUUID()}.png`;
  await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: "image/png" } });
  await env.DB.prepare("INSERT OR IGNORE INTO media (key, created_at) VALUES (?, ?)").bind(key, Date.now()).run();
  const base = String(env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  const url = base ? `${base}/${key}` : `/${key}`;
  return `Edited image: ${url}\nGive the user this link as a markdown image: ![${prompt.slice(0, 60)}](${url})`;
}

// Keep enough of the page for focused reading to find a relevant section beyond
// the navigation/opening. The packet still carries only a focused 3,200-character
// excerpt per page; this cap is the reader's input, not the writer's context.
const PAGE_TEXT_CHARS = 16000;

/** Jina turns a URL into clean markdown. It is good, and sometimes slow. */
async function jinaRead(env, url, budgetMs = 12000) {
  const key = String(env?.JINA_API_KEY || "").trim();
  const headers = {
    accept: "text/plain",
    // 让 Jina 用无头浏览器渲染后给 markdown；公司官网的正文常常只有渲染后
    // 才出现，直接抓原始 HTML 只剩菜单。
    "x-respond-with": "markdown",
    "x-timeout": "12",
  };
  if (key) headers.authorization = `Bearer ${key}`;
  const response = await fetch(`https://r.jina.ai/${url}`, {
    headers,
    signal: AbortSignal.timeout(budgetMs),
  });
  if (!response.ok) throw new Error(`Jina ${response.status}`);
  const text = await response.text();
  return { text: text.slice(0, PAGE_TEXT_CHARS), truncated: text.length > PAGE_TEXT_CHARS };
}

/** Menus, cookie banners and footers across the web's usual shapes. */
const CHROME_WORDS =
  /\b(menu|search|careers?|investors?|newsroom|press|contact|cookies?|legal|privacy|subscribe|newsletter|share|download|follow us|back to top|accept all|manage preferences)\b/gi

/**
 * 抽取出来的东西是不是"导航栏 + 页脚"而不是正文。公司官网大量使用前端渲染，
 * 自己抓到的 HTML 只有菜单——旧的实现只要凑满 600 字符就当成内容返回，于是
 * 模型读到的是导航而不是页面（SocGen 就是这样）。
 */
function looksLikeChrome(text) {
  const body = String(text || "")
  if (body.length < 80) return true
  const words = body.split(/\s+/).filter(Boolean)
  const hits = (body.match(CHROME_WORDS) || []).length
  // 菜单词占比高，或平均"词块"很短（菜单项而非句子），都按导航处理。
  const chromeRatio = hits / Math.max(1, words.length)
  return hits >= 6 && chromeRatio > 0.08
}

/** 优先取 <main>/<article>：正文通常在里面，菜单在外面。 */
function mainRegion(html) {
  const main = /<main[\s>][\s\S]*?<\/main>/i.exec(html)
  if (main) return main[0]
  const article = /<article[\s>][\s\S]*?<\/article>/i.exec(html)
  if (article) return article[0]
  return html
}

/** Text from a page we fetched ourselves. Fast, and enough for most articles. */
async function pageText(url) {
  const response = await fetch(url, {
    headers: {
      // 真实浏览器的 UA：不少公司站点按 UA 决定给不给正文。
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
      accept: "text/html,application/xhtml+xml",
      "accept-language": "en-GB,en;q=0.9",
    },
    signal: AbortSignal.timeout(8000),
    redirect: "follow",
  })
  if (!response.ok) throw new Error(`page ${response.status}`);
  const raw = (await response.text()).slice(0, 400000);
  const title = (/<title[^>]*>([^<]{0,160})/i.exec(raw) || [])[1] || "";
  const html = mainRegion(raw);
  const text = html
    .replace(/<(script|style|nav|footer|header|aside|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  const image = pageImages(raw, url)[0] || "";
  return { title: title.trim(), text: text.slice(0, PAGE_TEXT_CHARS), image, truncated: text.length > PAGE_TEXT_CHARS };
}

/** Firecrawl renders the page in a browser: the slow, last-resort tier. */
export async function firecrawlRead(env, url) {
  const key = String(env?.FIRECRAWL_API_KEY || "").trim();
  if (!key) throw new Error("Firecrawl key is not set.");
  const response = await fetch("https://api.firecrawl.dev/v2/scrape", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ url, formats: ["markdown"], onlyMainContent: true }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Firecrawl ${response.status}`);
  const body = await response.json();
  const markdown = String(body?.data?.markdown || "").trim();
  if (!markdown) throw new Error("Firecrawl returned no text.");
  return { text: markdown.slice(0, PAGE_TEXT_CHARS), truncated: markdown.length > PAGE_TEXT_CHARS };
}

/**
 * Three tiers, cheapest first — speed matters more than completeness here:
 *   1. fetch it ourselves      ~1 s, works for most articles
 *   2. Jina                    ~2-8 s, handles mild JavaScript
 *   3. Firecrawl               ~5-15 s, renders the page properly
 * Only when a page needs a browser do we pay for one.
 */
/**
 * Headless Chrome, the last resort for a page no text reader could open.
 *
 * Workers Free gives 10 browser minutes a day and then a 429 until the next
 * UTC day, so this is not a general fetcher: it runs only after our own fetch,
 * Jina and Firecrawl have all returned nothing usable. The adapter keeps its
 * own cap well below the allowance (40 renders at a few seconds each) and
 * records the attempt, so the budget cannot be spent invisibly.
 */
const BROWSER_DAY_CAP = 40;

const browserDay = () => new Date().toISOString().slice(0, 10);

export async function browserAttemptsLeft(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
      .bind(`browser:${browserDay()}`)
      .first();
    return Math.max(0, BROWSER_DAY_CAP - Number(row?.value || 0));
  } catch {
    // Without the counter, assume there is room: a missing row is not a reason
    // to fail a turn, and the provider still enforces its own daily limit.
    return 1;
  }
}

async function noteBrowserAttempt(env) {
  try {
    await env.DB.prepare(
      `INSERT INTO settings (key, value) VALUES (?, '1')
       ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1`,
    )
      .bind(`browser:${browserDay()}`)
      .run();
  } catch {
    // Counting is best effort.
  }
}

export async function browserRead(env, url) {
  if (!env?.BROWSER) return null;
  if ((await browserAttemptsLeft(env)) <= 0) return null;
  await noteBrowserAttempt(env);
  let browser = null;
  try {
    const puppeteer = (await import("@cloudflare/puppeteer")).default;
    browser = await puppeteer.launch(env.BROWSER);
    const page = await browser.newPage();
    // domcontentloaded, not networkidle: a page that keeps an analytics socket
    // open would otherwise burn the whole browser allowance waiting for quiet.
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 });
    const text = await page.evaluate(() => document.body?.innerText || "");
    const title = await page.title();
    return { text: String(text || ""), title: String(title || "") };
  } catch (error) {
    console.log("browser read failed:", error instanceof Error ? error.message : String(error));
    return null;
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch {
        // A browser that will not close must not fail the turn.
      }
    }
  }
}

async function readPage(env, url) {
  // 自己的抓取只有在"像正文"时才被接受：600 个字符的菜单曾经被当成内容，
  // 于是浏览器渲染的那两级从未被尝试（SocGen 的页面就是这个症状）。
  let own = null;
  try {
    own = await pageText(url);
    if (own.text.length >= 600 && !looksLikeChrome(own.text)) {
      return { url, title: own.title, text: own.text, image: own.image, truncated: own.truncated, via: "fetch" };
    }
  } catch {
    // Fall through to the next tier.
  }
  try {
    const jina = await jinaRead(env, url, 12000);
    if (jina.text.trim().length >= 400 && !looksLikeChrome(jina.text)) {
      return { url, title: "", text: jina.text, truncated: jina.truncated, via: "jina" };
    }
    if (jina.text.trim().length >= 400) {
      own = { text: jina.text, truncated: jina.truncated, title: own?.title || "", image: own?.image || "" };
    }
  } catch {
    // Fall through to Firecrawl.
  }
  try {
    const firecrawl = await firecrawlRead(env, url);
    if (firecrawl.text.trim().length >= 400 && !looksLikeChrome(firecrawl.text)) {
      return { url, title: "", text: firecrawl.text, truncated: firecrawl.truncated, via: "firecrawl" };
    }
    own = own || { text: firecrawl.text, truncated: firecrawl.truncated, title: "", image: "" };
  } catch {
    // 全部失败时把已有的一段（即使像菜单）标明为部分内容返回，让模型知道
    // 这是残缺的，而不是当成完整页面。
  }
  // Last resort: a real browser. Only pages that defeated three readers reach
  // this, so the daily allowance buys exactly the evidence nothing else could.
  try {
    const rendered = await browserRead(env, url);
    // A bot wall is not the page. Accepting "we think you are a bot" as the
    // article is worse than reporting that the page could not be read.
    const wall =
      rendered &&
      rendered.text.length < 2000 &&
      /captcha|are you a robot|unusual traffic|verify (?:that )?you are human|access denied|bot detection/i.test(
        rendered.text,
      );
    if (rendered && !wall && rendered.text.trim().length >= 400 && !looksLikeChrome(rendered.text)) {
      return {
        url,
        title: rendered.title,
        text: rendered.text,
        image: "",
        truncated: false,
        via: "browser",
      };
    }
  } catch {
    // A browser failure leaves the partial text below.
  }
  if (own && own.text.trim().length > 0) {
    return { url, title: own.title, text: own.text, image: own.image, truncated: own.truncated, via: "partial" };
  }
  return null;
}

/**
 * One search plus the full text of the top pages, in a single call.
 *
 * The old flow made the model search, read snippets, decide it needed more,
 * open a page, read it, and only then answer — four model rounds for one
 * question. Here the fetching happens without the model: it receives the
 * evidence packet and writes.
 */
const RESEARCH_TTL_MS = 15 * 60 * 1000;

/** Stable cache key for a research request. */
async function researchKey(query, pages, deep, queries = []) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${query}|${pages}|${deep ? "deep" : "quick"}|${queries.join("|")}`),
  );
  return `cache/research/${[...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("")}.json`;
}

/**
 * Rewrite a question into a couple of alternative search queries.
 *
 * A literal question misses pages that describe the same thing in other words:
 * "how were the caves built" never surfaced the article that says the sections
 * were prefabricated in Johor. Two extra angles, written by a small model,
 * cover that without guessing keywords in code.
 *
 * Failure is silent: no key, a slow model, unparseable output — the caller
 * keeps its own query and nothing changes.
 */
export async function expandQueries(env, question, region = "") {
  const key = String(env?.GROQ_API_KEY || "").trim();
  const text = String(question || "").trim().slice(0, 400);
  if (!key || !text) return [];
  const prompt = [
    "Write two short web-search queries that would help answer the question below from different angles.",
    "Each query is 3-8 words, one per line, no numbering, no quotes, no explanations.",
    "Use the nouns a source would use, not the question's phrasing.",
    region
      ? `The user is in ${region}. If the question is about a local event, venue or service, include ${region} in the queries; do not add it to a question about another country or a global topic.`
      : "",
    "",
    `Question: ${text}`,
  ]
    .filter(Boolean)
    .join("\n");
  try {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: GROQ_MODELS[0],
        messages: [{ role: "user", content: prompt }],
        temperature: 0.4,
        max_tokens: 90,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return [];
    const body = await response.json();
    const raw = String(body?.choices?.[0]?.message?.content || "");
    return [
      ...new Set(
        raw
          .split("\n")
          .map((line) => line.replace(/^[\s\-*\d.)]+/, "").replace(/^"+|"+$/g, "").trim())
          .filter((line) => line.length >= 3 && line.length <= 120),
      ),
    ].slice(0, 2);
  } catch {
    return [];
  }
}

/**
 * The words to search with, as opposed to the words to answer with.
 *
 * "Which banks are hiring risk analysts right now, and what are they paying?
 * 120 words." was sent to the index verbatim, so the length instruction became
 * a search term. A query is the question minus its formatting.
 */
export function cleanSearchQuery(text) {
  return String(text || "")
    .replace(/\b(?:keep|limit)\s+(?:it\s+)?(?:to|under)\s+\d+\s*words?\b/gi, " ")
    .replace(/\b(?:in|within|under|max)\s+\d+\s*words?\b/gi, " ")
    .replace(/\b\d+\s*words?\b/gi, " ")
    .replace(/\b(?:please|thanks|thank you)\b/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/[\s?.!,;:]+$/g, "")
    .trim()
    .slice(0, 220);
}

/**
 * The two sides of a comparison, as separate searches.
 *
 * A comparison answered from one query is one source's framing of both sides.
 * "Compare Snowflake and Databricks" becomes three queries — the question, one
 * per name — so each side gets its own pages. Deliberately shallow: it splits
 * a named pair, and leaves anything else to the query expansion.
 */
export function comparisonQueries(text) {
  const value = String(text || "");
  const pair =
    /\bcompare\s+(?:the\s+)?(.{2,60}?)\s+(?:and|with|to|vs\.?|versus)\s+(.{2,60}?)(?=\s+(?:for|in|on|as|at|from)\b|[,.;?]|$)/i.exec(
      value,
    ) ||
    /\b(.{2,40}?)\s+(?:vs\.?|versus)\s+(.{2,40}?)(?=\s+(?:for|in|on|as|at)\b|[,.;?]|$)/i.exec(value);
  if (!pair) return [];
  const clean = (side) =>
    String(side || "")
      .replace(/^(?:the|a|an)\s+/i, "")
      .replace(/[\s.,;:]+$/g, "")
      .trim();
  const left = clean(pair[1]);
  const right = clean(pair[2]);
  const usable = (side) => side.length >= 2 && side.length <= 60 && !/\b(which|what|better|best)\b/i.test(side);
  // "Compare the 2024 and 2025 rules" is a time range, not two subjects. The
  // splitter used to take "2024" as a side, search for the year, and read
  // Wikipedia's 2024 page — a junk query that crowded out a real one.
  const yearLike = (side) => /^\d{1,4}$/.test(side) || /^(?:the\s+)?(?:19|20)\d{2}s?$/i.test(side);
  return usable(left) && usable(right) && !yearLike(left) && !yearLike(right)
    ? [left, right]
    : [];
}

/** Keys that make an index usable. Absent key, absent engine. */
const SEARCH_KEYS = {
  exa: "EXA_API_KEY",
  tavily: "TAVILY_API_KEY",
  serper: "SERPER_API_KEY",
  parallel: "PARALLEL_API_KEY",
  firecrawl: "FIRECRAWL_API_KEY",
};

/**
 * A second engine that is genuinely a second engine.
 *
 * "Search every query on two indexes" is only true when two indexes are
 * configured. With one key the second search re-ran the first one verbatim:
 * the same results, twice the quota, twice the latency.
 */
export function alternateSearchEngine(env, primary) {
  for (const name of ["exa", "tavily", "serper", "parallel", "firecrawl"]) {
    if (name === primary) continue;
    const key = env?.[SEARCH_KEYS[name]];
    if (typeof key === "string" && key.trim()) return name;
  }
  return "";
}

/**
 * Webz.io news search.
 *
 * Webz is the news lane, not a general web index: it returns dated article
 * chunks with a trust rating and a domain rank. It is metered in dollars, so it
 * runs only when a news search is asked for, under a monthly cap, and behind a
 * one-day cache. The default ranking is not trustworthy on its own — it
 * surfaces aggregators and flagged fake news — so the request always filters to
 * trusted news and drops the long tail of low-ranked domains.
 */
const WEBZ_DEFAULT_MONTHLY_CAP = 5;
const WEBZ_DEFAULT_MAX_DOMAIN_RANK = 200000;
const WEBZ_DEFAULT_MIN_SCORE = 6;

/** News wording, including the phrases a real news question uses. "Latest"
 * alone is excluded because it is also a product query. */
export function looksLikeNewsQuery(text) {
  return /\b(news|headlines?|breaking|this week|this morning|yesterday|last night|today's)\b/i.test(
    String(text || ""),
  );
}

/** The billing month, as the ledger and the provider both count it. */
export function webzPeriod(now = Date.now()) {
  const date = new Date(now);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** When the current billing month ends, so a capped isolate can stop asking. */
function webzMonthEnd(now = Date.now()) {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}

/** Set when this isolate learned the month is spent; no need to re-read D1. */
let webzCappedUntil = 0;

/** The provider rejects more than 750 characters or 100 words. */
export function webzQuery(text) {
  const words = String(text || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 100)
    .join(" ");
  return words.slice(0, 750);
}

/** Filters that turn Webz's default ranking into usable evidence. */
export function webzFilters(spec, now = Date.now()) {
  const days = { day: 1, week: 7, month: 30, year: 365 }[String(spec?.freshness || "")] || 7;
  return {
    trust_category: ["trusted_news"],
    domain_rank_lte: Number(spec?.maxDomainRank) || WEBZ_DEFAULT_MAX_DOMAIN_RANK,
    published_from: new Date(now - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  };
}

/** The ledger lives in D1 so the cap survives isolates and deploys. */
let webzSchemaReady = false;
async function ensureWebzSchema(env) {
  if (webzSchemaReady) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS provider_spend (
       provider TEXT NOT NULL,
       period TEXT NOT NULL,
       usd REAL NOT NULL DEFAULT 0,
       calls INTEGER NOT NULL DEFAULT 0,
       updated_at INTEGER NOT NULL DEFAULT 0,
       PRIMARY KEY (provider, period)
     )`,
  ).run();
  webzSchemaReady = true;
}

/** Dollars already spent this month, or null when there is no ledger. */
export async function webzSpentThisMonth(env, now = Date.now()) {
  if (!env?.DB) return null;
  try {
    await ensureWebzSchema(env);
    const row = await env.DB.prepare(
      "SELECT usd, calls FROM provider_spend WHERE provider = 'webz' AND period = ?",
    )
      .bind(webzPeriod(now))
      .first();
    return { usd: Number(row?.usd) || 0, calls: Number(row?.calls) || 0 };
  } catch {
    return null;
  }
}

/** Add one charge to the month. A failed ledger write must not fail the search. */
export async function recordWebzSpend(env, usd, now = Date.now()) {
  if (!env?.DB) return;
  try {
    await ensureWebzSchema(env);
    await env.DB.prepare(
      `INSERT INTO provider_spend (provider, period, usd, calls, updated_at)
       VALUES ('webz', ?, ?, 1, ?)
       ON CONFLICT(provider, period) DO UPDATE SET
         usd = usd + excluded.usd,
         calls = calls + 1,
         updated_at = excluded.updated_at`,
    )
      .bind(webzPeriod(now), Math.max(0, Number(usd) || 0), Date.now())
      .run();
  } catch {
    // The cap is a guard, not a billing system; a lost row must not block an answer.
  }
}

/**
 * Webz's results in the packet shape the writer already reads. The publish date
 * goes in because "this week" claims need one, and the trust rating stays so a
 * later reader can see why a source was allowed through.
 */
export function formatWebzResults(data) {
  const results = Array.isArray(data?.results) ? data.results : [];
  return results
    .slice(0, 10)
    .map((item, index) => {
      const article = item?.article || {};
      const metadata = item?.metadata || {};
      const text = String(item?.chunk?.text || article.summary || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 900);
      const url = String(article.url || "").trim();
      if (!url || !text) return "";
      let host = "";
      try {
        host = new URL(url).hostname.replace(/^www\./, "");
      } catch {
        host = "";
      }
      const published = String(article.published_at || "").slice(0, 10);
      const stamp = [published, metadata.trust_category, metadata.country]
        .filter(Boolean)
        .join(" · ");
      return `${index + 1}. ${String(article.title || host).trim()}${host ? ` (${host})` : ""}\n${url}\n${stamp ? `${stamp} — ` : ""}${text}`;
    })
    .filter(Boolean)
    .join("\n\n");
}

/** Round-robin allocation: every sub-question gets its first page before any
 * sub-question gets a second. This prevents a large shared pool from starving
 * the final part of a multi-part question. */
export function allocateResearchUrls(perQuery, wanted) {
  const out = [];
  const seen = new Set();
  const lists = (Array.isArray(perQuery) ? perQuery : []).map((list) => Array.isArray(list) ? list : []);
  const depth = Math.max(0, ...lists.map((list) => list.length));
  for (let rank = 0; rank < depth && out.length < wanted; rank += 1) {
    for (const list of lists) {
      const url = list[rank];
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push(url);
      if (out.length >= wanted) return out;
    }
  }
  return out;
}

// A film's promotional synopsis often ends at the premise. Ask MediaWiki for
// the matching article and its Plot section in one bounded public request.
export async function readFilmPlot(subject, fetchImpl = fetch) {
  const disambiguated = String(subject || "").trim().slice(0, 180);
  const title = disambiguated.split(/\b(?:film|movie)\b/i)[0].trim().replace(/["']/g, "");
  if (title.length < 2) return null;
  const cast = (disambiguated.split(/\b(?:film|movie)\b/i)[1]?.toLowerCase().match(/[a-z]{3,}/g) || [])
    .filter((word) => !["with", "from", "and", "starring", "without", "pictures", "images", "posters"].includes(word))
    .slice(0, 6);
  const castQuery = cast.map((word) => `"${word}"`).join(" ");
  const url = new URL("https://en.wikipedia.org/w/api.php");
  url.search = new URLSearchParams({
    action: "query", generator: "search", gsrsearch: `intitle:"${title}" ${castQuery || "film"}`,
    gsrnamespace: "0", gsrlimit: "1", prop: "extracts", explaintext: "1", exsectionformat: "wiki",
    format: "json", formatversion: "2",
  }).toString();
  try {
    const response = await fetchImpl(url, {
      headers: { "user-agent": "DeepSeeker/1.0 (film plot lookup)" },
      signal: AbortSignal.timeout(4500),
    });
    if (!response.ok) return null;
    const data = JSON.parse(await readCappedText(response, 256000));
    const pages = (data.query?.pages || []).sort((a, b) => a.index - b.index);
    for (const page of pages) {
      const name = String(page.title || "");
      if (name.toLowerCase().split(" (")[0] !== title.toLowerCase()) continue;
      const extract = String(page.extract || "");
      if (!cast.every((word) => extract.slice(0, 3000).toLowerCase().includes(word))) continue;
      const plot = /(?:^|\n)==\s*(?:Plot|Synopsis)\s*==\s*\n([\s\S]*?)(?=\n==[^=]|$)/i.exec(extract)?.[1]?.trim();
      if (plot) return {
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(name.replace(/ /g, "_"))}#Plot`,
        text: plot.length <= 3600 ? plot : `${plot.slice(0, 1900)}\n\n[Middle excerpt omitted]\n\n${plot.slice(-1550)}`,
      };
    }
  } catch {
    // The web results still provide alternate plot sources.
  }
  return null;
}

async function runResearch(env, args, provider, options = {}) {
  const trace = typeof options.onTrace === "function" ? options.onTrace : undefined;
  const query = cleanSearchQuery(args?.query) || String(args?.query || "").trim().slice(0, 300);
  if (!query) throw new Error("A query is needed.");
  const focus = String(args?.focus || "").trim().slice(0, 160);
  // The region the user chose. It biases the search objective and the query
  // rewrites toward local pages; it is not a filter on other countries.
  const region = String(args?.region || "").trim().slice(0, 60);
  // The region is a hint for a local question, not a tax on every search.
  // Appending it here made "what time is the Lord Mayor's Show in London"
  // carry Singapore into the objective. The rewrite prompt decides, with the
  // question and the region in front of it.
  const goal = String(args?.objective || "").trim().slice(0, 300) || `${query} ${focus}`.trim();

  // Five, not three: a survey or a comparison often needs a fourth or fifth
  // source, and the model can only ask for what the tool will fetch.
  let pagesWanted = Number.isFinite(Number(args?.pages)) ? Math.max(0, Math.min(6, Number(args.pages))) : 4;
  // The classifier's decomposition, before any cache lookup: two runs that ask
  // the same words but split them into different sub-questions must not share
  // one cached packet. Without this, fixing the splitter still served the old
  // packet for fifteen minutes.
  if (args?.targeted) pagesWanted = 1;
  const planned = !args?.targeted && Array.isArray(args?.queries)
    ? args.queries.map((entry) => cleanSearchQuery(entry)).filter(Boolean).slice(0, 4)
    : [];
  // A shared three-page pool silently starved the fourth sub-question. Guarantee
  // one full page per planned part, within the six-page free-research ceiling.
  pagesWanted = Math.max(pagesWanted, Math.min(6, planned.length));
  // Cached in R2, not D1: a repeat question inside 15 minutes costs no search
  // quota and no database read at all.
  const deep = !args?.targeted && args?.deep === true;
  const cacheKey = await researchKey(query, pagesWanted, deep, ["coverage-v2", args?.film || "", ...(args?.targeted ? ["targeted"] : []), ...(args?.prioritizePlanned ? ["planned-first"] : []), ...planned]);
  try {
    const hit = await env.MEDIA.get(cacheKey);
    if (hit) {
      const cached = await hit.json();
      if (cached && Date.now() - Number(cached.at || 0) < RESEARCH_TTL_MS) {
        // A cached packet means no search ran at all. The trace says so,
        // otherwise "why was there no search?" looks like a routing failure.
        if (typeof options?.onTrace === "function") {
          options.onTrace({
            kind: "cache",
            note: `research packet reused, ${Math.round((Date.now() - Number(cached.at || 0)) / 1000)}s old`,
            query,
          });
        }
        return cached.text;
      }
    }
  } catch {
    // A cache miss is not an error.
  }

  // 深研把问题问两遍；普通研究也问两遍——同一事实常被不同来源换个说法写出，
  // 单次查询的检索面太窄（"哪个模型最快"就漏掉了基准站点）。两次查询仍只是
  // 一次工具调用的成本。
  // Two angles, not one query twice: a plain question rarely has anything to
  // do with benchmarks, and appending that word used to bury the pages that
  // actually answered it (a cave's construction method, for instance).
  // Literal question plus up to two rewritten angles. With no expansion (no
  // key, a failed call) it falls back to a plain variant so nothing regresses.
  const expanded = args?.targeted ? [] : await expandQueries(env, `${query} ${focus}`.trim(), region);
  // Each side of a named comparison gets its own search before any generic
  // expansion: "X and Y" is two questions wearing one sentence.
  const sides = args?.targeted ? [] : comparisonQueries(query);
  // The planner's decomposition comes first when it exists, then the named
  // comparison sides, then the rephrased angles.
  const orderedQueries = args?.prioritizePlanned ? [...planned, query] : [query, ...planned];
  const queries = [...new Set([...orderedQueries, ...sides, ...expanded])].slice(0, 4);
  const coverageTopics = [...new Set([...planned, ...sides])].filter((topic) => queries.includes(topic));
  if (planned.length > 0) {
    trace?.({ kind: "plan", note: `sub-questions: ${planned.join(" / ").slice(0, 180)}` });
  }
  if (sides.length > 0) {
    trace?.({ kind: "plan", note: `comparison split: ${sides.join(" / ")}` });
  }
  // One query when there is nothing better to ask. "«question» explained" was
  // a second search that returned the first one's results.
  if (queries.length === 1 && deep) queries.push(`${query} latest`);
  trace?.({
    kind: "plan",
    // Only what is decided here: engine count is decided per query below, and
    // a note that says "two engines" when the second was never needed is a lie
    // the trace would preserve.
    note: `${queries.length} ${queries.length === 1 ? "query" : "queries"} · ${pagesWanted} pages wanted · fallback engine ${
      (!args?.targeted && alternateSearchEngine(env, provider)) || "none"
    }`,
    queries,
  });
  // Two engines per query, merged. One index ranks a page it knows highly and
  // another does not: the Mandai cave's construction method lived on a student
  // publication that the first engine never surfaced for the natural question.
  // A second index costs one more search and widens the net where it matters.
  // A second index widens the net only when it is a different index. Choosing
  // "brave" blind meant every research call searched the same query twice on
  // the same engine — the trace showed four searches where two were done.
  const second = args?.targeted ? "" : alternateSearchEngine(env, provider);
  // One search per query by default. A second index is worth its quota only
  // when the first came back thin — two indexes that both answer well return
  // the same pages, and the duplicate cost was visible in every trace: four
  // searches for two queries, twice the latency, twice the allowance.
  const [primary, filmPlot] = await Promise.all([
    Promise.all(queries.map((variant) =>
      runWebSearch(env, { query: variant, count: 10, objective: goal }, provider, trace).catch(() => ""),
    )),
    args?.film ? readFilmPlot(args.film) : null,
  ]);
  const filmExtract = filmPlot ? `--- ${filmPlot.url} ---\n${filmPlot.text}` : "";
  if (filmPlot) trace?.({ kind: "read", url: filmPlot.url, chars: filmPlot.text.length, mode: "plot" });
  const thin = (text) => (String(text || "").match(/https?:\/\//g) || []).length < 2;
  // Recover at most one thin query to stay within the invocation budget.
  const weakIndex = second ? primary.findIndex(thin) : -1;
  const secondary = weakIndex < 0 ? "" : await runWebSearch(
    env, { query: queries[weakIndex], count: 10, objective: goal }, second, trace,
  ).catch(() => "");
  // Identical result blocks are one result: a fallback engine that collapsed
  // onto the first one must not duplicate the evidence or the sources.
  const unique = new Map();
  for (const set of [...primary, secondary]) {
    if (!set) continue;
    const key = set.slice(0, 200);
    if (!unique.has(key)) unique.set(key, set);
  }
  const results = [...unique.values()].join("\n\n");

  const perQuery = primary.map((text, index) => {
    const candidates = index === weakIndex && secondary ? `${secondary}\n${text}` : text;
    const urls = (String(candidates || "").match(/https?:\/\/[^\s)"']+/g) || []);
    return [...new Set(urls.map((url) => url.replace(/[.,;]+$/, "")))];
  });
  // Deep looks at more pages, then keeps the ones that share the most words
  // with the question — a cheap rerank, but it puts the relevant page first.
  const targetPages = Math.min(5, deep ? Math.max(pagesWanted, 5) : pagesWanted);
  const urls = allocateResearchUrls(perQuery, targetPages);
  const chosen = urls.slice(0, targetPages);
  // Hard ceiling per page. A heavy news site can hold Jina or Firecrawl for
  // twenty seconds, and one slow page must not decide how long the whole
  // answer takes: whatever has arrived by then is what we use.
  if (chosen.length === 0 && !filmPlot) {
    return `Research: ${query}\nResearch coverage: ${JSON.stringify(coverageTopics.map((topic) => ({ topic, read: false })))}\n\nSearch results:\n${results}`;
  }
  // Each page is read against the question, not from its top: a spec whose
  // answer sits in section 7 must not lose that section to its navigation.
  // And a page whose text was cut at the reader cap says so, so the
  // model cannot claim the page is silent about something it never saw.
  const question = `${query} ${focus}`.trim();
  // A default one page check should not wait nine seconds per page: two slow
  // sites then cost eighteen seconds before the writer starts. The search
  // snippets are already in the packet, so a short deadline is enough.
  const pageDeadline = pagesWanted <= 1 ? 5000 : 9000;
  const readable = new Set();
  const pages = await Promise.all(
    chosen.map(async (url) => {
      const page = await Promise.race([
        readPage(env, url),
        new Promise((resolve) => setTimeout(() => resolve(null), pageDeadline)),
      ]);
      if (!page) return "";
      const topic = queries[perQuery.findIndex((candidates) => candidates.includes(url))] || question;
      const picked = focusedReading(page.text, topic, 3200);
      if (page.via !== "partial" && String(page.text || "").trim()) readable.add(url);
      const shown = picked ? picked.text : page.text;
      const marks = [];
      if (page.via === "partial") {
        marks.push(
          "[This page could not be rendered — what follows is only navigation or fragments, not the page's content. Say the page could not be read; do not answer from this text.]",
        );
      }
      if (picked) marks.push(readingNote(picked.read, picked.total, true));
      else if (page.truncated) {
        marks.push(
          `[This page's text was cut at ${page.text.length.toLocaleString("en-US")} characters; a claim that it does not mention something is unverified.]`,
        );
      }
      trace?.({
        kind: "read",
        url: page.url,
        chars: shown.length,
        mode: picked ? "focused" : "full",
        truncated: page.truncated === true || page.via === "partial",
        title: page.title || "",
        // Which reader produced the text: fetch, jina, firecrawl or browser.
        via: page.via || "",
      });
      return `--- ${page.url}${page.title ? ` (${page.title})` : ""} ---\n${shown}${marks.length ? `\n${marks.join(" ")}` : ""}`;
    }),
  );
  const terms = query.toLowerCase().split(/\s+/).filter((word) => word.length > 3);
  const ranked = pages
    .filter(Boolean)
    .map((page) => ({
      page,
      score: terms.reduce((total, term) => total + (page.toLowerCase().includes(term) ? 1 : 0), 0),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, targetPages)
    .map((entry) => entry.page);

  const extracts = ranked.join("\n\n");
  // A packet of one page is not evidence, it is a coincidence. When the first
  // pass yields almost nothing, one controlled follow-up query on the second
  // index is allowed — the reviewer's rule, and inside the engine's budget:
  // this is still a single research call.
  let deepened = extracts;
  // Recovery, not another search. When every chosen page failed to render, the
  // search results still name more sources — read the next two instead of
  // spending a second search on the same query. The old rule fired whenever the
  // packet was merely small, which doubled the search cost of ordinary turns
  // and, with a fallback engine that collapses onto the same index, returned
  // the same pages a second time.
  if (ranked.length === 0 && pagesWanted > 1 && urls.length > chosen.length) {
    const spare = urls.filter((url) => !chosen.includes(url)).slice(0, 2);
    if (spare.length > 0) {
      trace?.({ kind: "plan", note: `no page rendered — trying ${spare.length} more result(s)` });
      const more = await Promise.all(
        spare.map(async (url) => {
          const page = await Promise.race([
            readPage(env, url),
            new Promise((resolve) => setTimeout(() => resolve(null), pageDeadline)),
          ]);
          if (!page) return "";
          const picked = focusedReading(page.text, question, 3200);
          if (page.via !== "partial" && String(page.text || "").trim()) readable.add(url);
          const shown = picked ? picked.text : page.text;
          trace?.({ kind: "read", url, chars: shown.length, mode: picked ? "focused" : "full" });
          return `--- ${page.url}${page.title ? ` (${page.title})` : ""} ---\n${shown}`;
        }),
      );
      const joined = more.filter(Boolean).join("\n\n");
      if (joined) deepened = joined;
    }
  }
  // Real image URLs from the pages, so a photograph is available as data. The
  // model decides whether to show one; nothing tells it to.
  // Rank the images: a real photograph first, decorations and logos last. The
  // model still decides whether to show one.
  const JUNK = /(logo|icon|avatar|sprite|placeholder|favicon|badge|emoji|spinner|pixel|banner|social)/i;
  const images = [
    ...new Set(
      pages
        .filter(Boolean)
        .map((page) => (typeof page === "object" && page.image ? page.image : ""))
        .filter((url) => url && !JUNK.test(url)),
    ),
  ]
    .map((url) => {
      let score = 0;
      if (/\.(jpe?g|webp)(\?|$)/i.test(url)) score += 3;
      if (/\.png(\?|$)/i.test(url)) score += 1;
      if (/\.(svg|gif|ico)(\?|$)/i.test(url)) score -= 3;
      if (/\d{3,4}x\d{3,4}/.test(url)) score += 1;
      return { url, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((entry) => entry.url);

  const coverage = coverageTopics.map((topic) => ({
    topic,
    read: (perQuery[queries.indexOf(topic)] || []).some((url) => readable.has(url)),
  }));
  const packet = [
    `Research: ${query}${focus ? ` (looking for: ${focus})` : ""}`,
    "",
    coverage.length ? `Research coverage: ${JSON.stringify(coverage)}` : "",
    "Search results:",
    results,
    filmExtract || deepened ? `\nFull text of the most relevant pages:\n\n${[filmExtract, deepened].filter(Boolean).join("\n\n")}` : "",
    images.length ? `\nImages on those pages:\n${images.map((url) => `- ${url}`).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  try {
    await env.MEDIA.put(cacheKey, JSON.stringify({ at: Date.now(), text: packet }), {
      httpMetadata: { contentType: "application/json" },
    });
  } catch {
    // Failing to cache must never fail the lookup.
  }
  return packet;
}

/** The route a callsign flies, from adsbdb. Free and keyless. */
async function flightRoute(icao) {
  try {
    const response = await fetch(`https://api.adsbdb.com/v0/callsign/${icao}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const body = await response.json();
    const route = body?.response?.flightroute;
    if (!route || typeof route !== "object") return null;
    return {
      callsign: route.callsign || icao,
      iata: route.callsign_iata || "",
      airline: route.airline?.name || "",
      origin: route.origin?.iata_code || route.origin?.name || "",
      destination: route.destination?.iata_code || route.destination?.name || "",
      originCity: route.origin?.municipality || "",
      destinationCity: route.destination?.municipality || "",
      originName: route.origin?.name || "",
      destinationName: route.destination?.name || "",
      originLat: Number(route.origin?.latitude),
      originLon: Number(route.origin?.longitude),
      destinationLat: Number(route.destination?.latitude),
      destinationLon: Number(route.destination?.longitude),
    };
  } catch {
    return null;
  }
}

/**
 * What a tool call costs in subrequests, before it runs.
 *
 * A research call is not one fetch: it searches, then opens several pages.
 * Treating it as one is how a deep turn quietly spent the whole turn's
 * allowance and died with "Too many subrequests by single Worker invocation".
 */
export function toolCost(name, options = {}) {
  if (name === "research") {
    if (options.targeted) return 18;
    // Up to four queries × four provider attempts, one four-attempt second-index
    // retry, plus four reader tiers for each page. Query expansion and the gather
    // model are the two subrequests reserved by the engine's guard.
    const pages = Math.max(0, Math.min(5, Number(options.pages) || (options.deep ? 5 : 3)));
    return pages * 4 + 20 + (options.film ? 1 : 0);
  }
  if (name === "read_url") return 4;
  if (name === "image_search" || name === "web_search") return 1;
  // One position feed (adsb.lol) and one schedule provider (AirLabs).
  if (name === "flight") return 2;
  return 1;
}

/**
 * Scheduled times, terminals and gates, from AirLabs.
 *
 * AirLabs is the one provider that returned the upcoming rotation with a gate
 * on the free plan; Aviationstack's free feed served only already landed rows,
 * which is how "landed" ended up on tonight's flight. A provider that answers
 * with the wrong day is worse than no provider, so it was removed.
 */
/**
 * AeroDataBox: dated schedules, aircraft and registration.
 *
 * AirLabs' free plan ignores the date and has no aircraft for many flights,
 * which is exactly what "what about tomorrow" ran into. AeroDataBox has a free
 * RapidAPI tier with dated rows; it is used when AERODATABOX_KEY is set, and
 * silently skipped otherwise.
 */
async function aerodataboxFlights(env, flight, date) {
  const key = String(env?.AERODATABOX_KEY || "").trim();
  if (!key) return null;
  const url =
    `https://aerodatabox.p.rapidapi.com/flights/number/${encodeURIComponent(flight)}/${encodeURIComponent(date)}` +
    "?withAircraftImage=false&withLocation=false";
  try {
    const response = await fetch(url, {
      headers: {
        "x-rapidapi-key": key,
        "x-rapidapi-host": "aerodatabox.p.rapidapi.com",
        accept: "application/json",
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) return { error: `HTTP ${response.status}` };
    const payload = await response.json().catch(() => null);
    const rows = Array.isArray(payload) ? payload : [];
    if (rows.length === 0) return null;
    const row = rows[0] || {};
    const port = (side) => ({
      airport: side?.airport?.iata || "",
      city: side?.airport?.shortName || side?.airport?.name || "",
      scheduled: side?.scheduledTime?.local || "",
      // Revised is the airline's estimate; AeroDataBox exposes it separately.
      estimated: side?.revisedTime?.local || "",
      actual: side?.actualTime?.local || "",
      terminal: side?.terminal || "",
      gate: side?.gate || "",
      baggage: side?.baggage || "",
      delayMinutes: null,
    });
    const status = String(row.status || "").toLowerCase();
    return {
      source: "AeroDataBox",
      rows: [
        {
          date: String(row.departure?.scheduledTime?.local || date).slice(0, 10),
          status: status.includes("arriv") || status.includes("land") ? "landed" : status,
          airline: String(row.airline?.name || ""),
          aircraft: String(row.aircraft?.model || row.aircraft?.icaoCode || ""),
          registration: String(row.aircraft?.reg || ""),
          departure: port(row.departure),
          arrival: port(row.arrival),
        },
      ],
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export async function flightSchedule(env, flight, date = "") {
  const key = env?.AIRLABS_KEY;
  const wanted = String(flight || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!key || !wanted) return null;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(new Date());
  // A future day needs the schedules endpoint; /flight only carries the
  // current rotation, which is why "tomorrow" used to return today's answer.
  const future = Boolean(date) && date !== today;
  if (future) {
    const dated = await aerodataboxFlights(env, wanted, date);
    if (dated && !dated.error) return dated;
  }
  const url = future
    ? `https://airlabs.co/api/v9/schedules?flight_iata=${encodeURIComponent(wanted)}&date=${encodeURIComponent(date)}&api_key=${encodeURIComponent(key)}`
    : `https://airlabs.co/api/v9/flight?flight_iata=${encodeURIComponent(wanted)}&api_key=${encodeURIComponent(key)}`;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) {
      const failure = await response.json().catch(() => null);
      const message = String(failure?.error?.message || `HTTP ${response.status}`).slice(0, 160);
      return { source: "AirLabs", error: message };
    }
    const payload = (await response.json())?.response;
    const rowsRaw = Array.isArray(payload) ? payload : payload && typeof payload === "object" ? [payload] : [];
    const row = rowsRaw[0];
    if (!row) return null;
    const lat = Number(row.lat);
    const lon = Number(row.lng);
    const position =
      Number.isFinite(lat) && Number.isFinite(lon) && !(lat === 0 && lon === 0)
        ? {
            lat,
            lon,
            altitude: Number.isFinite(Number(row.alt)) ? Math.round(Number(row.alt) * 3.28084) : null,
            speed: Number.isFinite(Number(row.speed)) ? Math.round(Number(row.speed) / 1.852) : null,
            heading: Number.isFinite(Number(row.dir)) ? Math.round(Number(row.dir)) : null,
            ageSeconds: Number.isFinite(Number(row.updated))
              ? Math.max(0, Math.round(Date.now() / 1000 - Number(row.updated)))
              : null,
            status: String(row.status || ""),
          }
        : null;
    // AeroDataBox has aircraft and registration AirLabs often lacks. Fill the
    // holes for today's rotation; never overwrite a value AirLabs measured.
    if (key) {
      const extra = await aerodataboxFlights(env, wanted, today);
      const e = extra && !extra.error ? extra.rows?.[0] : null;
      if (e) {
        row.aircraft_icao = row.aircraft_icao || e.aircraft;
        row.reg_number = row.reg_number || e.registration;
        for (const side of ["departure", "arrival"]) {
          const pair = [
            ["actual", "actual"],
            ["estimated", "estimated"],
            ["terminal", "terminal"],
            ["gate", "gate"],
            ["baggage", "baggage"],
          ];
          const source = e[side] || {};
          const target = side === "departure" ? { terminal: row.dep_terminal, gate: row.dep_gate } : { terminal: row.arr_terminal, gate: row.arr_gate, baggage: row.arr_baggage };
          for (const [from, to] of pair) {
            if (!target[to] && source[from]) {
              if (side === "departure") {
                if (to === "terminal") row.dep_terminal = source[from];
                else if (to === "gate") row.dep_gate = source[from];
              } else {
                if (to === "terminal") row.arr_terminal = source[from];
                else if (to === "gate") row.arr_gate = source[from];
                else if (to === "baggage") row.arr_baggage = source[from];
              }
            }
          }
        }
      }
    }
    const rows = [
      {
        date: String(row.dep_time || row.arr_time || "").slice(0, 10),
        status: String(row.status || ""),
        airline: String(row.airline_name || ""),
        aircraft: String(row.aircraft_icao || ""),
        registration: String(row.reg_number || ""),
        departure: {
          airport: row.dep_iata || "",
          city: row.dep_city || "",
          scheduled: row.dep_time || "",
          actual: row.dep_actual || "",
          estimated: row.dep_estimated || "",
          terminal: row.dep_terminal || "",
          gate: row.dep_gate || "",
          delayMinutes: row.dep_delayed ? Math.round(Number(row.dep_delayed) || 0) : null,
        },
        arrival: {
          airport: row.arr_iata || "",
          city: row.arr_city || "",
          scheduled: row.arr_time || "",
          actual: row.arr_actual || "",
          estimated: row.arr_estimated || "",
          terminal: row.arr_terminal || "",
          gate: row.arr_gate || "",
          baggage: row.arr_baggage || "",
          delayMinutes: row.arr_delayed ? Math.round(Number(row.arr_delayed) || 0) : null,
        },
      },
    ].filter((entry) => entry.departure.scheduled || entry.arrival.scheduled);
    return rows.length > 0 ? { source: "AirLabs", rows, position } : null;
  } catch (error) {
    return { source: "AirLabs", error: error instanceof Error ? error.message : String(error) };
  }
}

export async function flightLookup(flight) {
  const candidates = callsignCandidates(String(flight || "").slice(0, 12));
  if (!candidates.length) throw new Error("A flight number is needed.");

  let info = null;
  let matched = "";
  for (const callsign of candidates) {
    try {
      const response = await fetch(`https://api.adsb.lol/v2/callsign/${callsign}`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) continue;
      const aircraft = ((await response.json())?.ac || [])[0];
      if (!aircraft) continue;
      matched = callsign;
      info = {
        callsign: String(aircraft.flight || callsign).trim(),
        altitude: typeof aircraft.alt_baro === "number" ? aircraft.alt_baro : null,
        speed: typeof aircraft.gs === "number" ? Math.round(aircraft.gs) : null,
        heading: typeof aircraft.track === "number" ? Math.round(aircraft.track) : null,
        lat: aircraft.lat ?? null,
        lon: aircraft.lon ?? null,
        onGround: aircraft.alt_baro === "ground",
        seenSecondsAgo: typeof aircraft.seen === "number" ? Math.round(aircraft.seen) : null,
        source: "adsb.lol",
      };
      break;
    } catch {
      // Try the next spelling.
    }
  }

  const route = await flightRoute(matched || candidates[candidates.length - 1]);
  if (!info) {
    return { found: false, route, callsign: route?.callsign || candidates[0], flight };
  }
  const observedAt =
    info.seenSecondsAgo === null ? null : new Date(Date.now() - info.seenSecondsAgo * 1000).toISOString();
  return {
    found: true,
    ...info,
    route,
    observedAt,
    // A position is a fix only while it is fresh.
    stale: info.seenSecondsAgo !== null && info.seenSecondsAgo > 120,
  };
}

/** Great-circle distance in nautical miles. */
export function distanceNm(fromLat, fromLon, toLat, toLon) {
  const toRad = (value) => (value * Math.PI) / 180;
  const dLat = toRad(toLat - fromLat);
  const dLon = toRad(toLon - fromLon);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(fromLat)) * Math.cos(toRad(toLat)) * Math.sin(dLon / 2) ** 2;
  return 3440.065 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Where it is, how far is left, and when it will arrive.
 *
 * Arrival is derived, not looked up: remaining distance over the ground speed
 * the aircraft is actually making, plus an allowance for the descent and the
 * taxi in. That makes it honest — an estimate from a measured position rather
 * than a timetable this tool does not have.
 */
export function flightProgress(info, now = Date.now()) {
  const route = info?.route;
  const lat = Number(info?.lat);
  const lon = Number(info?.lon);
  const destLat = Number(route?.destinationLat);
  const destLon = Number(route?.destinationLon);
  if (!info?.found || info.onGround) return null;
  if (![lat, lon, destLat, destLon].every(Number.isFinite)) return null;
  if (!route?.destination) return null;

  const remainingNm = distanceNm(lat, lon, destLat, destLon);
  const speed = Number(info.speed);
  if (!Number.isFinite(speed) || speed < 60) return null;

  // Descent and approach cost minutes the cruise speed does not show; ten
  // minutes is the usual allowance for the last hundred miles and the taxi in.
  const hours = remainingNm / speed + 10 / 60;
  const minutes = Math.round(hours * 60);
  const arrival = new Date(now + minutes * 60 * 1000);
  const clock = (zone) =>
    new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      day: "2-digit",
      month: "short",
    }).format(arrival);
  return {
    remainingNm: Math.round(remainingNm),
    remainingMinutes: minutes,
    duration: `${Math.floor(minutes / 60)} h ${minutes % 60} m`,
    arrivalUtc: `${clock("UTC")} UTC`,
    arrivalSingapore: `${clock("Asia/Singapore")} Singapore time`,
    airport: route.destination,
    airportName: route.destinationName || "",
    // The map is the answer to "where is it": a position with no picture is a
    // spreadsheet. Zoom 6 shows the country, not a suburb.
    map: `MAPBLOCK:${lat.toFixed(4)}, ${lon.toFixed(4)}, ${info.callsign || "flight"}, 6`,
  };
}

/** 2026-11-19T03:15:00+00:00 -> 03:15. The clock is what matters; the date is
 *  printed once per row, and the provider's offset is not trustworthy (it
 *  returned +00:00 for both Dubai and Singapore, where the times are clearly
 *  airport-local), so it is not repeated as if it were a zone. */
const clockOf = (value) => {
  const text = String(value || "");
  const match = /^\d{4}-\d{2}-\d{2}[T ](\d{2}:\d{2})/.exec(text);
  return match ? match[1] : text;
};

/**
 * One flight, as a card and as a short text.
 *
 * The card is the answer for a phone: flight number, status, the two times,
 * terminal and gate, then the detail rows. The text is the same facts in
 * sentences, for speech and for the model. No feed names, no diagnostics, no
 * transponder internals.
 */
const number = (value) => String(Math.round(Number(value))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const coord = (value) => Number(value).toFixed(2);
const terminalGate = (port) =>
  [port?.terminal ? `T${port.terminal}` : "", port?.gate ? `gate ${port.gate}` : ""]
    .filter(Boolean)
    .join(" ");
const shownTime = (port) => port?.actual || port?.estimated || port?.scheduled || "";
const timeKind = (port) => (port?.actual ? "Actual" : port?.estimated ? "Estimated" : "Scheduled");
const longDate = (date) => {
  if (!date) return "";
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(parsed);
};

function flightStatus(fix, dep, arr, providerStatus) {
  if (fix) return fix.onGround ? "On the ground" : "In the air";
  if (arr?.actual) return "Landed";
  if (dep?.actual) return "Departed";
  if (String(providerStatus || "").toLowerCase() === "landed") return "Landed";
  return "Scheduled";
}

async function runFlight(env, args) {
  const asked = String(args?.flight || "").trim().toUpperCase().slice(0, 12);
  if (!asked) return "Which flight? Give the airline and number, for example SQ322.";
  const askedDate = String(args?.date || "").trim().slice(0, 10);
  const today = sgtToday();
  const future = Boolean(askedDate) && askedDate !== today;

  // A future flight has no position to look up: only the published schedule.
  const [schedule, info] = future
    ? [await flightSchedule(env, asked, askedDate).catch(() => null), null]
    : await Promise.all([
        flightSchedule(env, asked).catch(() => null),
        flightLookup(asked).catch(() => null),
      ]);

  const route = info?.route || null;
  const routeLine =
    route && (route.origin || route.destination)
      ? `${route.origin || "?"}${route.destination ? ` → ${route.destination}` : ""}`
      : "";
  const row = schedule?.rows?.[0] || null;
  const dep = row?.departure || null;
  const arr = row?.arrival || null;
  const live = schedule?.position || null;

  const fix = info?.found
    ? {
        lat: info.lat,
        lon: info.lon,
        altitude: info.altitude,
        speed: info.speed,
        heading: info.heading,
        onGround: info.onGround,
        age: info.seenSecondsAgo,
        stale: info.stale === true,
      }
    : live
      ? {
          lat: live.lat,
          lon: live.lon,
          altitude: live.altitude,
          speed: live.speed,
          heading: live.heading,
          onGround: live.status === "landed",
          age: live.ageSeconds,
          stale: Number(live.ageSeconds) > 120,
        }
      : null;

  if (future && !row) {
    return `No schedule is published for ${asked} on ${longDate(askedDate)} yet.`;
  }
  // AirLabs' free plan returns only the next rotation, whatever date is asked
  // for. Showing that row as "tomorrow" would be the same mistake as yesterday's
  // "landed" on today's flight, so it says what it has and what it lacks.
  if (future && row?.date && row.date !== askedDate) {
    return [
      `The schedule provider's only upcoming row for ${asked} departs ${longDate(row.date)} (${clockOf(shownTime(row.departure))} → ${clockOf(shownTime(row.arrival))}).`,
      `It does not publish a dated schedule for ${longDate(askedDate)}, so I can't confirm that day's times, terminal or gate from here.`,
      "The airline's timetable is the source for a specific future date.",
    ].join("\n");
  }
  if (!fix && !row && !routeLine) {
    return `No flight found for ${asked}. Check the flight number.`;
  }

  const status = flightStatus(fix, dep, arr, row?.status);
  const delay = Math.max(Number(dep?.delayMinutes) || 0, Number(arr?.delayMinutes) || 0);

  const card = {
    flight: asked,
    airline: row?.airline || route?.airline || "",
    status,
    date: row?.date ? longDate(row.date) : askedDate ? longDate(askedDate) : "",
    from: dep
      ? {
          iata: dep.airport || "",
          city: dep.city || "",
          time: clockOf(shownTime(dep)),
          kind: timeKind(dep),
          scheduled: clockOf(dep.scheduled),
          terminal: dep.terminal || "",
          gate: dep.gate || "",
        }
      : null,
    to: arr
      ? {
          iata: arr.airport || "",
          city: arr.city || "",
          time: clockOf(shownTime(arr)),
          kind: timeKind(arr),
          scheduled: clockOf(arr.scheduled),
          terminal: arr.terminal || "",
          gate: arr.gate || "",
          baggage: arr.baggage || "",
        }
      : null,
    aircraft: row?.aircraft || "",
    registration: row?.registration || "",
    delay: delay > 0 ? delay : null,
    live: fix
      ? {
          altitude: !fix.onGround && Number.isFinite(fix.altitude) ? `${number(fix.altitude)} ft` : "",
          speed: Number.isFinite(fix.speed) ? `${number(fix.speed)} kt` : "",
          heading: Number.isFinite(fix.heading) ? `${number(fix.heading)}°` : "",
          position:
            Number.isFinite(Number(fix.lat)) && Number.isFinite(Number(fix.lon))
              ? `${coord(fix.lat)}, ${coord(fix.lon)}`
              : "",
          age: Number.isFinite(fix.age) ? `${fix.age}s` : "",
        }
      : null,
  };

  const lines = [`FLIGHTBLOCK:${JSON.stringify(card)}`, `${asked}${routeLine ? ` · ${routeLine}` : ""}`, `${status}.`];

  if (fix && !fix.onGround) {
    const details = [];
    if (Number.isFinite(fix.altitude)) details.push(`${number(fix.altitude)} ft`);
    if (Number.isFinite(fix.speed)) details.push(`${number(fix.speed)} kt`);
    if (Number.isFinite(fix.heading)) details.push(`heading ${number(fix.heading)}°`);
    if (details.length > 0) lines.push(details.join(" · "));
    if (Number.isFinite(Number(fix.lat)) && Number.isFinite(Number(fix.lon))) {
      const age = Number.isFinite(fix.age) ? ` · fix ${fix.age}s old` : "";
      lines.push(`Position ${coord(fix.lat)}, ${coord(fix.lon)}${age}`);
    }
  }

  const minutesOff = (scheduled, actual) => {
    const parse = (value) => {
      const match = /(\d{2}):(\d{2})/.exec(String(value || ""));
      return match ? Number(match[1]) * 60 + Number(match[2]) : null;
    };
    const a = parse(actual);
    const b = parse(scheduled);
    if (a === null || b === null) return null;
    let diff = a - b;
    if (diff > 720) diff -= 1440;
    if (diff < -720) diff += 1440;
    return diff;
  };
  const timing = (port) => {
    const diff = minutesOff(port?.scheduled, port?.actual);
    if (diff === null) return "";
    if (diff === 0) return ", on time";
    return `, ${Math.abs(diff)} min ${diff < 0 ? "early" : "late"}`;
  };

  if (dep?.scheduled || dep?.actual || dep?.estimated) {
    const when = clockOf(shownTime(dep));
    const kind = timeKind(dep).toLowerCase();
    lines.push(
      `${kind === "actual" ? "Departed" : `${timeKind(dep)} departure`} ${when}${timing(dep)}` +
        (dep.scheduled && kind !== "scheduled" ? ` (scheduled ${clockOf(dep.scheduled)})` : "") +
        (terminalGate(dep) ? ` · ${terminalGate(dep)}` : ""),
    );
  }
  if (arr?.scheduled || arr?.actual || arr?.estimated) {
    const when = clockOf(shownTime(arr));
    const kind = timeKind(arr).toLowerCase();
    lines.push(
      `${kind === "actual" ? "Arrived" : `${timeKind(arr)} arrival`} ${when}${timing(arr)}` +
        (arr.scheduled && kind !== "scheduled" ? ` (scheduled ${clockOf(arr.scheduled)})` : "") +
        (arr.terminal ? ` · T${arr.terminal}` : "") +
        (arr.baggage ? ` · baggage belt ${arr.baggage}` : ""),
    );
  }
  if (delay > 0) lines.push(`Delayed ${delay} min.`);

  const progress =
    fix && !fix.onGround && !fix.stale
      ? flightProgress({
          found: true,
          lat: fix.lat,
          lon: fix.lon,
          speed: fix.speed,
          callsign: asked,
          route,
          onGround: false,
        })
      : null;
  if (progress) {
    lines.push(
      `${number(progress.remainingNm)} nm to ${progress.airport} · estimated arrival ${progress.arrivalSingapore} (${progress.arrivalUtc})`,
    );
    if (progress.map) lines.push(progress.map);
  } else if (!fix && !row) {
    lines.push("No live position right now.");
  }

  return lines.join("\n");
}

export async function ensureWatchSchema(env) {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS watches (
       id TEXT PRIMARY KEY,
       kind TEXT NOT NULL DEFAULT '',
       target TEXT NOT NULL DEFAULT '',
       condition TEXT NOT NULL DEFAULT '',
       conversation_id TEXT NOT NULL DEFAULT '',
       platform TEXT NOT NULL DEFAULT '',
       active INTEGER NOT NULL DEFAULT 1,
       created_at INTEGER NOT NULL DEFAULT 0,
       last_checked INTEGER NOT NULL DEFAULT 0,
       fired_at INTEGER NOT NULL DEFAULT 0,
       saw_air INTEGER NOT NULL DEFAULT 0,
       last_state TEXT NOT NULL DEFAULT ''
     )`,
  ).run();
  // A fired watch is also an event, because a WKWebView cannot receive Web
  // Push: the Mac app collects these instead. One row per notification.
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS watch_events (
       id TEXT PRIMARY KEY,
       conversation_id TEXT NOT NULL DEFAULT '',
       title TEXT NOT NULL DEFAULT '',
       body TEXT NOT NULL DEFAULT '',
       platform TEXT NOT NULL DEFAULT '',
       created_at INTEGER NOT NULL DEFAULT 0,
       delivered_at INTEGER NOT NULL DEFAULT 0
     )`,
  ).run();
  // Existing tables predate the later columns.
  for (const column of [
    "saw_air INTEGER NOT NULL DEFAULT 0",
    "last_state TEXT NOT NULL DEFAULT ''",
  ]) {
    try {
      await env.DB.prepare(`ALTER TABLE watches ADD COLUMN ${column}`).run();
    } catch {
      // Already there.
    }
  }
}

async function runWatch(env, args, options = {}) {
  const kind = args?.kind === "flight" ? "flight" : "";
  const target = String(args?.target || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  const condition = ["landed", "departed"].includes(args?.condition) ? args.condition : "";
  if (!kind || !target || !condition) throw new Error("A watch needs a kind, a target and a condition.");
  await ensureWatchSchema(env);
  const existing = await env.DB.prepare(
    "SELECT id FROM watches WHERE kind = ? AND target = ? AND condition = ? AND active = 1 LIMIT 1",
  )
    .bind(kind, target, condition)
    .first();
  if (existing) return `Already watching ${target} — you'll be told when it ${condition === "landed" ? "lands" : "departs"}.`;
  await env.DB.prepare(
    `INSERT INTO watches (id, kind, target, condition, conversation_id, platform, active, created_at, last_checked, fired_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, 0, 0)`,
  )
    .bind(
      `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      kind,
      target,
      condition,
      String(options.conversationId || ""),
      String(options.platform || ""),
      Date.now(),
    )
    .run();
  // Start the alarm that checks it. Without this the watch would sit in the
  // database and nothing would ever look at it.
  try {
    const id = env.WATCHER.idFromName("watches");
    await env.WATCHER.get(id).fetch("https://watcher/arm");
  } catch {
    // The watch still exists; the next one created will arm the clock.
  }
  return condition === "landed"
    ? `Watching ${target}. I'll check every five minutes while it is in the air, and notify you the moment it lands — even with the app closed. If it never shows up as airborne (cancelled, or already down before the first check) the watch expires quietly after twelve hours.`
    : `Watching ${target}. I'll notify you as soon as it is seen airborne — even with the app closed. The check runs every five minutes.`;
}

/** Read-only Cloudflare account lookups. */
async function runCloudflare(env, args) {
  const token = String(env?.CLOUDFLARE_API_TOKEN || "").trim();
  if (!token) throw new Error("The Cloudflare token is not set on the Worker.");
  const call = async (path) => {
    const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.success === false) {
      const why = body?.errors?.[0]?.message || response.status;
      throw new Error(`Cloudflare refused that (${why}). The token needs Zone:Read.`);
    }
    return body.result;
  };

  const kind = ["zones", "dns", "workers"].includes(args?.kind) ? args.kind : "zones";

  if (kind === "zones") {
    const zones = await call("/zones?per_page=50");
    if (!zones?.length) return "No domains on this Cloudflare account.";
    return [
      "Cloudflare domains:",
      ...zones.map((zone) => `- ${zone.name} — ${zone.status} (${zone.id})`),
    ].join("\n");
  }

  if (kind === "workers") {
    const accounts = await call("/accounts?per_page=5");
    const account = accounts?.[0];
    if (!account) return "No Cloudflare account found for this token.";
    const scripts = await call(`/accounts/${account.id}/workers/scripts`);
    if (!scripts?.length) return "No Workers deployed.";
    return [
      `Workers on ${account.name}:`,
      ...scripts.map((script) => `- ${script.id} — modified ${new Date(script.modified_on).toISOString().slice(0, 10)}`),
    ].join("\n");
  }

  const domain = String(args?.domain || "").trim();
  if (!domain) throw new Error("A domain is needed for DNS records.");
  const zones = await call(`/zones?name=${encodeURIComponent(domain)}`);
  const zone = zones?.[0];
  if (!zone) throw new Error(`No domain called ${domain} on this account.`);
  const records = await call(`/zones/${zone.id}/dns_records?per_page=50`);
  if (!records?.length) return `No DNS records for ${domain}.`;
  return [
    `DNS records for ${domain}:`,
    ...records.map((record) => `- ${record.type} ${record.name} → ${String(record.content).slice(0, 80)}${record.proxied ? " (proxied)" : ""}`),
  ].join("\n");
}

/** data.gov.sg: official Singapore datasets. */
async function runSgData(env, args) {
  const key = String(env?.DATA_GOV_SG_KEY || "").trim();
  const kind = ["search", "rows"].includes(args?.kind) ? args.kind : "search";
  const headers = { accept: "application/json" };
  if (key) headers.authorization = `Bearer ${key}`;

  if (kind === "search") {
    const query = String(args?.query || "").trim().toLowerCase().slice(0, 80);
    if (!query) throw new Error("A search term is needed.");
    const terms = query.split(/\s+/).filter((word) => word.length > 2);
    // The catalogue is large and paged; six pages in parallel covers the
    // common datasets without turning one lookup into a crawl.
    const found = [];
    const pages = await Promise.all(
      [1, 2, 3, 4, 5, 6].map(async (page) => {
        try {
          const response = await fetch(
            `https://api-production.data.gov.sg/v2/public/api/datasets?page=${page}`,
            { headers, signal: AbortSignal.timeout(15000) },
          );
          if (!response.ok) return [];
          const body = await response.json();
          return body?.data?.datasets || [];
        } catch {
          return [];
        }
      }),
    );
    for (const dataset of pages.flat()) {
      const name = String(dataset.name || "").toLowerCase();
      // Any term counts, ranked by how many matched: requiring all of them
      // missed "Resale Flat Prices" for the query "hdb resale prices".
      const score = terms.filter((term) => name.includes(term)).length;
      if (score > 0) found.push({ dataset, score });
    }
    if (found.length === 0) return `No data.gov.sg dataset matched “${query}”.`;
    const best = found.sort((a, b) => b.score - a.score).slice(0, 5).map((entry) => entry.dataset);
    return [
      `data.gov.sg datasets for “${query}”:`,
      ...best.map((dataset) => `- ${dataset.name} — id ${dataset.datasetId}`),
      "",
      "Read rows with kind=rows and the id.",
    ].join("\n");
  }

  const id = String(args?.dataset_id || "").trim();
  if (!/^d_[a-f0-9]+$/i.test(id)) throw new Error("A dataset id from a search result is needed.");
  const limit = Math.min(Math.max(Number(args?.limit) || 5, 1), 20);
  const response = await fetch(
    `https://api-production.data.gov.sg/v2/public/api/datasets/${id}/datastore/search?limit=${limit}`,
    { headers, signal: AbortSignal.timeout(15000) },
  );
  if (!response.ok) {
    throw new Error(`That dataset has no readable rows (${response.status}). Try another from the search.`);
  }
  const body = await response.json();
  const rows = body?.data?.rows || body?.data?.records || [];
  if (!Array.isArray(rows) || rows.length === 0) return `Dataset ${id} returned no rows.`;
  return [`Rows from ${id}:`, JSON.stringify(rows.slice(0, limit), null, 1).slice(0, 3000)].join("\n");
}

/** GitHub search, with the token so rate limits are the account's, not anonymous. */
async function runGithubSearch(env, args) {
  const key = String(env?.GITHUB_TOKEN || "").trim();
  if (!key) throw new Error("The GitHub token is not set on the Worker.");
  const kind = ["repos", "issues", "code"].includes(args?.kind) ? args.kind : "repos";
  const query = String(args?.query || "").trim().slice(0, 200);
  if (!query) throw new Error("A search query is needed.");

  const path = kind === "issues" ? "issues" : kind === "code" ? "code" : "repositories";
  const response = await fetch(
    `https://api.github.com/search/${path}?q=${encodeURIComponent(query)}&per_page=6`,
    {
      headers: {
        authorization: `Bearer ${key}`,
        accept: "application/vnd.github+json",
        "user-agent": "DeepSeeker/1.0",
      },
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!response.ok) throw new Error(`GitHub search failed (${response.status}).`);
  const body = await response.json();
  const items = Array.isArray(body.items) ? body.items : [];
  if (items.length === 0) return `No GitHub results for “${query}”.`;

  if (kind === "issues") {
    return [
      `GitHub issues and pull requests for “${query}”:`,
      ...items.map(
        (item) =>
          `- ${item.title} — ${item.repository_url?.split("/repos/")[1] || "?"} · ${item.state} · ${item.html_url}`,
      ),
    ].join("\n");
  }
  if (kind === "code") {
    return [
      `GitHub code for “${query}”:`,
      ...items.map((item) => `- ${item.repository?.full_name}: ${item.path} — ${item.html_url}`),
    ].join("\n");
  }
  return [
    `GitHub repositories for “${query}”:`,
    ...items.map(
      (item) =>
        `- ${item.full_name} ★${item.stargazers_count} — ${(item.description || "no description").slice(0, 140)} (${item.html_url})`,
    ),
  ].join("\n");
}

/** Live bus arrivals from LTA DataMall. */
async function runBusArrivals(env, args) {
  const key = String(env?.LTA_ACCOUNT_KEY || "").trim();
  if (!key) throw new Error("The LTA AccountKey is not set on the Worker. Run ./key.sh LTA_ACCOUNT_KEY.");
  const stop = String(args?.stop_code || "").trim();
  if (!/^\d{4,5}$/.test(stop)) throw new Error("A five-digit bus stop code is needed.");
  const wanted = String(args?.service || "").trim().slice(0, 6);

  const response = await fetch(`https://datamall2.mytransport.sg/ltaodataservice/v3/BusArrival?BusStopCode=${stop}`, {
    headers: { accountkey: key, accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`LTA returned ${response.status}.`);
  const body = await response.json();
  const services = Array.isArray(body.Services) ? body.Services : [];
  if (services.length === 0) return `No buses are due at stop ${stop} right now.`;

  const describe = (when) => {
    if (!when || !when.EstimatedArrival) return "no estimate";
    const minutes = Math.round((new Date(when.EstimatedArrival).getTime() - Date.now()) / 60000);
    if (Number.isNaN(minutes)) return "no estimate";
    if (minutes <= 0) return "arriving";
    const crowd = when.Load === "SEA" ? "seats" : when.Load === "SDA" ? "standing" : "crowded";
    return `${minutes} min (${crowd})`;
  };

  const rows = services
    .filter((bus) => !wanted || String(bus.ServiceNo) === wanted)
    .slice(0, 12)
    .map((bus) => {
      const times = [bus.NextBus, bus.NextBus2, bus.NextBus3].map(describe).join(" · ");
      return `- ${bus.ServiceNo}: ${times}`;
    });

  if (rows.length === 0) return `Service ${wanted} does not serve stop ${stop}.`;
  return [`Live arrivals at stop ${stop}:`, ...rows].join("\n");
}

/**
 * Wolfram answers things that must be exact — an integral, a unit conversion, a
 * population figure. The LLM endpoint returns prose sized for a model; the
 * short-answer endpoint is the fallback.
 */
async function runWolfram(env, args) {
  const appid = String(env?.WOLFRAM_APPID || "").trim();
  if (!appid) throw new Error("The Wolfram AppID is not set on the Worker.");
  const query = String(args?.query || "").trim().slice(0, 500);
  if (!query) throw new Error("A question is needed.");

  // Short answer first: it returns "140.1 L" in about a second, where the
  // long-form endpoint took long enough to time out under load.
  const endpoints = [
    `https://api.wolframalpha.com/v1/result?i=${encodeURIComponent(query)}&appid=${appid}`,
    `https://www.wolframalpha.com/api/v1/llm-api?input=${encodeURIComponent(query)}&appid=${appid}`,
  ];
  for (const url of endpoints) {
    try {
      const response = await fetch(url, {
        headers: { "user-agent": "Mozilla/5.0 (compatible; DeepSeeker/1.0)" },
        signal: AbortSignal.timeout(12000),
      });
      console.log("wolfram", response.status, url.includes("result") ? "short" : "llm");
      console.log("wolfram", response.status, url.includes("llm-api") ? "llm" : "result");
      if (!response.ok) continue;
      const text = (await response.text()).trim();
      if (text) return text.slice(0, 3000);
    } catch (error) {
      console.log("wolfram error", error instanceof Error ? error.message : String(error));
    }
  }
  throw new Error(`Wolfram could not answer “${query}”.`);
}

const FINNHUB = "https://finnhub.io/api/v1";
const MAPBOX = "https://api.mapbox.com";

async function finnhub(env, path) {
  const key = String(env?.FINNHUB_API_KEY || "").trim();
  if (!key) throw new Error("The market key is not set on the Worker.");
  const response = await fetch(`${FINNHUB}${path}${path.includes("?") ? "&" : "?"}token=${key}`, {
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(`Finnhub ${response.status}`);
  return response.json();
}

/** Quotes, company news and currency — the three things people actually ask. */
async function runMarket(env, args) {
  const kind = String(args?.kind || "quote").toLowerCase();
  const symbol = String(args?.symbol || "").trim().toUpperCase().slice(0, 12);

  if (kind === "fx") {
    const base = String(args?.base || "").trim().toUpperCase().slice(0, 3);
    const quote = String(args?.quote || "").trim().toUpperCase().slice(0, 3);
    if (!base || !quote) throw new Error("Both currencies are needed, e.g. SGD → INR.");
    const response = await fetch(`https://api.frankfurter.app/latest?from=${base}&to=${quote}`, {
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error(`Exchange rate lookup failed (${response.status}).`);
    const body = await response.json();
    const rate = body?.rates?.[quote];
    if (!rate) throw new Error(`No rate for ${base} → ${quote}.`);
    return `1 ${base} = ${rate} ${quote} (ECB reference rate, ${body.date}).`;
  }

  if (kind === "news") {
    const today = new Date();
    const from = new Date(today.getTime() - 7 * 86400000).toISOString().slice(0, 10);
    const path = symbol
      ? `/company-news?symbol=${symbol}&from=${from}&to=${today.toISOString().slice(0, 10)}`
      : "/news?category=general";
    const items = await finnhub(env, path);
    const list = (Array.isArray(items) ? items : []).slice(0, 6);
    if (list.length === 0) return `No fresh headlines for ${symbol || "the market"}.`;
    return [
      `Headlines${symbol ? ` for ${symbol}` : ""} (last 7 days):`,
      ...list.map((item) => {
        const when = new Date(Number(item.datetime || 0) * 1000).toISOString().slice(0, 10);
        return `- ${item.headline} — ${item.source || "?"}, ${when}${item.url ? ` (${item.url})` : ""}`;
      }),
    ].join("\n");
  }

  if (!symbol) throw new Error("A ticker is needed, e.g. AAPL.");
  const [quote, profile] = await Promise.all([
    finnhub(env, `/quote?symbol=${symbol}`),
    finnhub(env, `/stock/profile2?symbol=${symbol}`).catch(() => null),
  ]);
  if (!quote || typeof quote.c !== "number" || quote.c === 0) {
    throw new Error(`No quote for ${symbol}. Check the ticker.`);
  }
  const name = profile?.name || symbol;
  const currency = profile?.currency || "USD";
  const change = Number(quote.d || 0);
  const percent = Number(quote.dp || 0);
  return [
    `${name} (${symbol}) — ${quote.c} ${currency}, ${change >= 0 ? "+" : ""}${change.toFixed(2)} (${percent >= 0 ? "+" : ""}${percent.toFixed(2)}%) today.`,
    `Day range ${quote.l}–${quote.h}, previous close ${quote.pc}.`,
    profile?.exchange ? `Listed on ${profile.exchange}.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

async function mapboxGeocode(env, place) {
  const key = String(env?.MAPBOX_TOKEN || "").trim();
  if (!key) throw new Error("The Mapbox token is not set on the Worker.");
  const response = await fetch(
    `${MAPBOX}/geocoding/v5/mapbox.places/${encodeURIComponent(place)}.json?limit=1&access_token=${key}`,
    { signal: AbortSignal.timeout(12000) },
  );
  if (!response.ok) throw new Error(`Mapbox could not look up “${place}” (${response.status}).`);
  const body = await response.json();
  const hit = (body?.features || [])[0];
  if (!hit?.center) throw new Error(`Mapbox does not know “${place}”.`);
  return { lon: hit.center[0], lat: hit.center[1], name: hit.place_name || place };
}

/** Road directions anywhere outside Singapore. */
async function runMapboxRoute(env, args) {
  const from = String(args?.from || "").trim().slice(0, 120);
  const to = String(args?.to || "").trim().slice(0, 120);
  const mode = ["driving", "walking", "cycling"].includes(args?.mode) ? args.mode : "driving";
  if (!from || !to) throw new Error("Both a starting place and a destination are needed.");
  const key = String(env?.MAPBOX_TOKEN || "").trim();

  const [start, end] = await Promise.all([mapboxGeocode(env, from), mapboxGeocode(env, to)]);
  const url =
    `${MAPBOX}/directions/v5/mapbox/${mode}/${start.lon},${start.lat};${end.lon},${end.lat}` +
    `?overview=false&steps=true&access_token=${key}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Mapbox could not plan that route (${response.status}).`);
  const body = await response.json();
  const route = (body?.routes || [])[0];
  if (!route) return `No ${mode} route found from ${start.name} to ${end.name}.`;

  const km = Math.round((route.distance || 0) / 100) / 10;
  const mins = Math.round((route.duration || 0) / 60);
  const steps = (route.legs || [])
    .flatMap((leg) => leg.steps || [])
    .filter((step) => step.name)
    .slice(0, 6)
    .map((step) => `${step.name} (${Math.round((step.distance || 0) / 100) / 10} km)`);

  return [
    `${mode === "driving" ? "Drive" : mode === "walking" ? "Walk" : "Cycle"}: ${start.name} → ${end.name}`,
    `${km} km, about ${mins} min.`,
    steps.length ? `Main roads: ${steps.join(" → ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

const ONEMAP = "https://www.onemap.gov.sg";

/**
 * OneMap issues a 3-day access token for an email and password. The Worker
 * caches it (in the settings table, so every isolate shares it) and mints a new
 * one when it is close to expiry — the user never sees a token.
 */
async function onemapToken(env) {
  const email = String(env?.ONEMAP_EMAIL || "").trim();
  const password = String(env?.ONEMAP_PASSWORD || "").trim();
  if (!email || !password) throw new Error("OneMap credentials are not set on the Worker.");

  try {
    const cached = await env.DB.prepare("SELECT value FROM settings WHERE key = 'onemap_token'").first();
    if (cached?.value) {
      const parsed = JSON.parse(cached.value);
      if (parsed.token && Number(parsed.expires || 0) - 3600_000 > Date.now()) return parsed.token;
    }
  } catch {
    // No cache is not a failure; fetch a token below.
  }

  const response = await fetch(`${ONEMAP}/api/auth/post/getToken`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) throw new Error(`OneMap refused the login (${response.status}).`);
  const body = await response.json();
  const token = String(body?.access_token || "");
  if (!token) throw new Error("OneMap returned no access token.");
  const expires = Number(body?.expiry_timestamp || 0) * 1000;

  try {
    await env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES ('onemap_token', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
      .bind(JSON.stringify({ token, expires }))
      .run();
  } catch {
    // A missing cache just means one extra login next time.
  }
  return token;
}

/** OneMap's geocoder wants a place name; it returns WGS84 coordinates. */
/**
 * Which of OneMap's many matches is meant.
 *
 * Its first result for "Changi Airport" is an aircraft flyover and for "Marina
 * Bay" a cruise centre, which made a rail card start at a flyover. A journey
 * between stations should use stations: prefer a station or interchange, prefer
 * the name the user used, and avoid the POIs that happen to share a word.
 */
export function pickPlace(results, place) {
  const query = String(place || "").toLowerCase().trim();
  // A rail journey should begin and end at a rail station; a request that names
  // a terminal, a gate or a street is already specific and is left alone.
  const specific = /\b(terminal|gate|block|road|street|avenue|drive|lane|close|crescent)\b/i.test(query);
  const rail = /\b(mrt|lrt)\b[^,]*\bstation\b|\b(mrt|lrt) station\b/i;
  const firePolice = /\b(fire|police|neighbourhood)\s+station\b/i;
  const otherPoi = /\b(flyover|aircraft|carpark|car park|taxi stand|drop[- ]?off|pick[- ]?up)\b/i;
  const terminal = /\b(terminal|bus interchange|interchange)\b/i;
  const station = /\bstation\b/i;

  const usable = (Array.isArray(results) ? results : []).filter(
    (hit) => hit?.LATITUDE && hit?.LONGITUDE,
  );
  // Only names that actually contain what the user typed are candidates: a
  // penalised station still beats an unrelated place that scored zero.
  const named = usable.filter((hit) =>
    String(hit.SEARCHVAL || hit.BUILDING || "")
      .toLowerCase()
      .includes(query),
  );
  const pool = named.length > 0 ? named : usable;

  let best = null;
  let bestScore = -Infinity;
  pool.forEach((hit, index) => {
    const name = String(hit.SEARCHVAL || hit.BUILDING || "").toLowerCase();
    const exact = name === query;
    const prefix = !exact && name.startsWith(query);
    let score = 0;
    if (rail.test(name)) score += specific ? 3 : 8;
    else if (station.test(name)) score += 3;
    if (terminal.test(name)) score += 2;
    if (firePolice.test(name)) score -= 8;
    if (otherPoi.test(name)) score -= 8;
    if (exact) score += 5;
    else if (prefix) score += 3;
    else if (name.includes(query)) score += 1;
    // A later match never wins a tie: OneMap's order is relevance.
    score -= index * 0.01;
    if (score > bestScore) {
      best = hit;
      bestScore = score;
    }
  });
  return best;
}

async function onemapGeocode(token, place) {
  const url = `${ONEMAP}/api/common/elastic/search?searchVal=${encodeURIComponent(place)}&returnGeom=Y&getAddrDetails=Y&pageNum=1`;
  const response = await fetch(url, { headers: { authorization: token } });
  if (!response.ok) throw new Error(`OneMap could not look up “${place}” (${response.status}).`);
  const body = await response.json();
  const hit = pickPlace(body?.results, place);
  if (!hit?.LATITUDE || !hit?.LONGITUDE) throw new Error(`OneMap does not know “${place}”.`);
  return {
    lat: Number(hit.LATITUDE),
    lon: Number(hit.LONGITUDE),
    name: hit.SEARCHVAL || place,
    address: hit.ADDRESS || "",
  };
}

function sgtNow() {
  const sgt = new Date(Date.now() + 8 * 3600_000);
  const pad = (value) => String(value).padStart(2, "0");
  return {
    date: `${pad(sgt.getUTCMonth() + 1)}-${pad(sgt.getUTCDate())}-${sgt.getUTCFullYear()}`,
    time: `${pad(sgt.getUTCHours())}:${pad(sgt.getUTCMinutes())}:00`,
  };
}

function minutes(seconds) {
  return Math.max(0, Math.round(Number(seconds || 0) / 60));
}

/** Singapore rail line codes, so the app can colour a leg like the network map. */
const LINE_CODES = [
  [/east[- ]west/i, "EW"],
  [/north[- ]south/i, "NS"],
  [/north[- ]east/i, "NE"],
  [/circle/i, "CC"],
  [/downtown/i, "DT"],
  [/thomson|east[- ]coast/i, "TE"],
  [/bukit panjang/i, "BP"],
  [/sengkang/i, "SK"],
  [/punggol/i, "PG"],
  [/changi/i, "CG"],
];

export function lineCode(service, mode) {
  const raw = String(service || "");
  const named = LINE_CODES.find(([pattern]) => pattern.test(raw));
  if (named) return named[1];
  const short = raw.match(/\b([A-Z]{2})\b/);
  if (short) return short[1];
  return mode === "BUS" ? "BUS" : "";
}

function describeLeg(leg) {
  const mode = String(leg?.mode || "").toUpperCase();
  const from = leg?.from?.name || leg?.from?.name_cn || "?";
  const to = leg?.to?.name || leg?.to?.name_cn || "?";
  const service = leg?.route || leg?.service || leg?.routeShortName || "";
  const during = minutes(leg?.duration);
  if (mode === "WALK") return `walk ${during} min: ${from} → ${to}`;
  if (mode === "BUS") return `bus ${service} (${during} min): ${from} → ${to}`;
  if (mode === "SUBWAY" || mode === "RAIL" || mode === "METRO") {
    return `${service || "MRT"} (${during} min): ${from} → ${to}`;
  }
  return `${mode || "leg"} ${service} (${during} min): ${from} → ${to}`.trim();
}

/** Seconds in a Google duration ("1269s") as whole minutes, at least one. */
const googleMinutes = (value) => {
  const match = /^(\d+)s$/.exec(String(value || "").trim());
  const seconds = match ? Number(match[1]) : 0;
  return Number.isFinite(seconds) && seconds > 0 ? Math.max(1, Math.round(seconds / 60)) : 0;
};

/** Google vehicle types to the card's mode names. */
const googleMode = (type) => {
  const value = String(type || "").toUpperCase();
  if (value === "BUS" || value === "INTERCITY_BUS" || value === "TROLLEYBUS") return "bus";
  if (value === "FERRY") return "ferry";
  if (value === "TRAM" || value === "LIGHT_RAIL") return "lrt";
  if (value) return "mrt";
  return "leg";
};

/**
 * Google Routes API, public transport.
 *
 * It returns the MRT line and the bus service number, the boarding and alighting
 * stops, the stop count and the departure and arrival times, which OneMap's
 * planner does not expose as cleanly. Returns null when there is no key or no
 * route, so the caller can fall back to OneMap.
 */
async function googleTransitRoute(env, from, to, points = null) {
  const key = String(env?.GOOGLE_MAPS_API_KEY || "").trim();
  if (!key) return null;
  // A bare "Livia" geocodes to the wrong place in Google (another road, a town
  // abroad). OneMap already resolved the Singapore name, so hand Google the
  // coordinates and let it plan the transit.
  const anchor = (value) => (/singapore/i.test(value) ? value : `${value}, Singapore`);
  const place = (value, point) =>
    point && Number.isFinite(point.lat) && Number.isFinite(point.lon)
      ? { location: { latLng: { latitude: point.lat, longitude: point.lon } } }
      : { address: anchor(value) };
  // Late at night the first service can be hours away, which turns a 40 minute
  // journey into a 300 minute "route". Outside service hours, plan the first
  // morning service instead and say so on the card.
  const sgt = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const sgtHour = sgt.getUTCHours();
  const overnight = sgtHour >= 23 || sgtHour < 5;
  let departure = new Date(Date.now() + 60 * 60 * 1000);
  if (overnight) {
    const target = new Date(sgt);
    if (sgtHour >= 23) target.setUTCDate(target.getUTCDate() + 1);
    target.setUTCHours(8, 0, 0, 0);
    departure = new Date(target.getTime() - 8 * 60 * 60 * 1000);
  }
  const body = {
    origin: place(from, points?.start),
    destination: place(to, points?.end),
    travelMode: "TRANSIT",
    departureTime: departure.toISOString(),
    languageCode: "en",
    units: "METRIC",
    computeAlternativeRoutes: true,
  };
  const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask":
        "routes.duration,routes.distanceMeters,routes.legs.steps.travelMode,routes.legs.steps.staticDuration,routes.legs.steps.transitDetails,routes.legs.steps.navigationInstruction,routes.travelAdvisory.transitFare",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(9000),
  });
  if (!response.ok) throw new Error(`Google Routes ${response.status}`);
  const data = await response.json();
  const routes = Array.isArray(data?.routes) ? data.routes : [];
  if (routes.length === 0) return null;

  const built = routes.map((route) => {
    const steps = route?.legs?.[0]?.steps || [];
    const legs = [];
    let walking = null;
    const flushWalk = (destination) => {
      if (!walking) return;
      legs.push({
        mode: "walk",
        line: "",
        service: "",
        from: walking.from,
        to: destination || walking.to,
        minutes: walking.minutes,
      });
      walking = null;
    };
    for (const step of steps) {
      const transit = step?.transitDetails;
      const minutes = googleMinutes(step?.staticDuration);
      if (!transit) {
        if (step?.travelMode !== "WALK") continue;
        const instruction = String(step?.navigationInstruction?.instructions || "")
          .split("\n")[0]
          .trim();
        if (!walking) {
          walking = { from: legs.length === 0 ? "Origin" : "Transfer", to: "", minutes: 0 };
        }
        walking.minutes += minutes;
        continue;
      }
      const line = transit?.transitLine || {};
      const stops = transit?.stopDetails || {};
      const mode = googleMode(line?.vehicle?.type);
      const service = String(line?.name || "").trim();
      const short = String(line?.nameShort || "").trim();
      const board = String(stops?.departureStop?.name || "").trim();
      const agency = String(line?.agencies?.[0]?.name || "").trim();
      flushWalk(board);
      legs.push({
        mode,
        line: short || lineCode(service, String(line?.vehicle?.type || "")),
        service: agency || service || short,
        from: board,
        to: String(stops?.arrivalStop?.name || "").trim(),
        minutes,
        stops: Number(transit?.stopCount) || 0,
        headsign: String(transit?.headsign || "").trim(),
        at: String(transit?.localizedValues?.departureTime?.time?.text || "").trim(),
      });
    }
    flushWalk(to);
    const fare = route?.travelAdvisory?.transitFare;
    const fareValue = Number(fare?.units) + Number(fare?.nanos || 0) / 1e9;
    const currencyCode = String(fare?.currencyCode || "").toUpperCase();
    const symbol =
      currencyCode === "SGD" || currencyCode === "USD"
        ? "$"
        : currencyCode === "EUR"
          ? "€"
          : currencyCode === "GBP"
            ? "£"
            : currencyCode
              ? `${currencyCode} `
              : "$";
    return {
      minutes: googleMinutes(route?.duration),
      fare: Number.isFinite(fareValue) && fareValue > 0 ? fareValue.toFixed(2) : "",
      currency: symbol,
      legs: legs.filter((leg) => leg.from || leg.to),
    };
  });

  // Google returns the same itinerary at several departures when alternatives
  // are requested; two cards differed only by a one minute walk. Keep one per
  // transit signature, the quickest of them.
  const seen = new Map();
  for (const option of built) {
    const signature =
      option.legs
        .filter((leg) => leg.mode !== "walk")
        .map((leg) => `${leg.mode}:${leg.line}:${leg.from}>${leg.to}`)
        .join("|") || `walk:${option.minutes}`;
    const previous = seen.get(signature);
    if (!previous || option.minutes < previous.minutes) seen.set(signature, option);
  }
  const options = [...seen.values()].sort((a, b) => a.minutes - b.minutes).slice(0, 3);

  const whenLabel = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Singapore",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(departure);
  const when = overnight ? `first service, ${whenLabel}` : whenLabel;
  return {
    from: points?.start?.name || from,
    to: points?.end?.name || to,
    departure: when,
    source: "Google Routes",
    options,
  };
}

/**
 * "Changi Airport by public transport" is a phrase, not a place.
 *
 * The router copies the destination out of the sentence, so the mode of travel
 * ends up in the geocoder. Strip the tail; keep the name.
 */
export function cleanPlaceName(value) {
  return String(value || "")
    .replace(/\s+(?:by|via|using)\s+(?:public\s+transport|mrt|bus|train|taxi|grab|car)\b.*$/i, "")
    .replace(/\s+(?:please|thanks)$/i, "")
    .replace(/[\s.,;:]+$/g, "")
    .trim()
    .slice(0, 120);
}

async function runTransitRoute(env, args) {
  const from = cleanPlaceName(args?.from);
  const to = cleanPlaceName(args?.to);
  if (!from || !to) throw new Error("Both a starting place and a destination are needed.");

  // OneMap anchors a bare Singapore name to the right building, but it is not
  // a dependency: when its login is down (520) the answer must still be a
  // route, planned by Google from the place names. Before this, a OneMap
  // outage meant 43 seconds and no card at all.
  let token = "";
  let start = null;
  let end = null;
  try {
    token = await onemapToken(env);
    start = await onemapGeocode(token, from);
    end = await onemapGeocode(token, to);
  } catch (error) {
    console.log("onemap geocode unavailable:", error instanceof Error ? error.message : String(error));
  }
  let google = null;
  try {
    google = await googleTransitRoute(env, from, to, { start, end });
  } catch (error) {
    console.log("google transit failed, using OneMap:", error instanceof Error ? error.message : String(error));
  }
  if (google) {
    const list = google.options.map((option, index) => {
      const legs = option.legs
        .map(
          (leg) =>
            `  ${leg.mode}${leg.line ? ` ${leg.line}` : ""}: ${leg.from} → ${leg.to} (${leg.minutes} min)`,
        )
        .join("\n");
      const fare = option.fare ? ` — fare ${option.currency || "$"}${option.fare}` : "";
      return `Option ${index + 1}: ${option.minutes} min${fare}\n${legs}`;
    });
    return [
      `Public transport: ${from} → ${to}`,
      `Departure ${google.departure} SGT`,
      "",
      list.join("\n\n"),
      "",
      `TRANSITBLOCK:${JSON.stringify(google)}`,
    ].join("\n");
  }

  if (!token || !start || !end) {
    throw new Error(
      "Transit planning is unavailable right now: OneMap could not be reached and Google Routes returned no plan. Say so plainly rather than guessing a route.",
    );
  }
  const { date, time } = sgtNow();
  const url =
    `${ONEMAP}/api/public/routingsvc/route?routeType=PT&start=${start.lat},${start.lon}` +
    `&end=${end.lat},${end.lon}&date=${date}&time=${time}&mode=TRANSIT&maxWalkDistance=800&numItineraries=3`;

  const response = await fetch(url, { headers: { authorization: token } });
  if (!response.ok) throw new Error(`OneMap could not plan that route (${response.status}).`);
  const body = await response.json();
  const itineraries = body?.plan?.itineraries || [];
  if (itineraries.length === 0) {
    return `No public transport route found from ${start.name} to ${end.name}.`;
  }

  const options = itineraries.slice(0, 3).map((itinerary, index) => {
    const legs = (itinerary?.legs || []).map(describeLeg).filter(Boolean);
    const fareValue = Number(itinerary?.fare);
    const fare = Number.isFinite(fareValue) && fareValue > 0 ? ` — fare $${fareValue.toFixed(2)}` : "";
    return `Option ${index + 1}: ${minutes(itinerary?.duration)} min${fare}\n  ${legs.join("\n  ")}`;
  });

  // The card is the tool's own data, not the model's reconstruction: a route
  // answer with no card was the norm when the writer had to draw it (measured
  // 0/3). It travels as one marker line and the app draws it.
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const [monthPart, dayPart, yearPart] = date.split("-");
  const when = `${Number(dayPart)} ${month[Number(monthPart) - 1] || ""}, ${time.slice(0, 5)}`;
  const card = {
    from: start.name,
    to: end.name,
    source: "OneMap",
    // "24 Nov, 10:24" reads the way a Singapore timetable does.
    departure: yearPart ? when : `${date} ${time.slice(0, 5)}`,
    options: itineraries.slice(0, 3).map((itinerary) => ({
      minutes: minutes(itinerary?.duration),
      fare:
        Number.isFinite(Number(itinerary?.fare)) && Number(itinerary?.fare) > 0
          ? Number(itinerary.fare).toFixed(2)
          : "",
      legs: (itinerary?.legs || []).map((leg) => {
        const mode = String(leg?.mode || "").toUpperCase();
        const service = String(leg?.route || leg?.service || leg?.routeShortName || "");
        return {
          mode: mode === "WALK" ? "walk" : mode === "BUS" ? "bus" : mode ? "mrt" : "leg",
          line: lineCode(service, mode),
          service,
          from: String(leg?.from?.name || leg?.from?.name_cn || ""),
          to: String(leg?.to?.name || leg?.to?.name_cn || ""),
          minutes: minutes(leg?.duration),
        };
      }),
    })),
  };

  return [
    `Public transport: ${start.name} (${start.address}) → ${end.name} (${end.address})`,
    `Departure ${date} ${time} SGT`,
    "",
    options.join("\n\n"),
    "",
    `TRANSITBLOCK:${JSON.stringify(card)}`,
  ].join("\n");
}

/** Bytes for a tool reference: an http URL or a /media/ key. */
async function loadToolBytes(env, value) {
  const ref = String(value || "").trim();
  if (!ref) throw new Error("A file reference is required.");
  if (/^https?:\/\//i.test(ref)) {
    const response = await fetch(ref, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`Could not read ${ref} (${response.status}).`);
    return new Uint8Array(await response.arrayBuffer());
  }
  const key = ref.startsWith("/") ? ref.slice(1) : ref;
  const object = await env.MEDIA.get(key);
  if (!object) throw new Error(`The file ${ref} is no longer available.`);
  return new Uint8Array(await object.arrayBuffer());
}

/**
 * Edit an attached PDF instead of describing how to edit it.
 *
 * Places an image and/or a line of text on a chosen page and returns a new PDF,
 * so the original design, fonts and page size survive. Coordinates are points
 * from the top-left corner, which is how a reader describes a position.
 */
async function runEditPdf(env, args) {
  const bytes = await loadToolBytes(env, args?.file);
  let pdf = null;
  try {
    pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
  } catch {
    throw new Error("That file is not a readable PDF.");
  }
  const pages = pdf.getPages();
  if (pages.length === 0) throw new Error("That PDF has no pages.");
  const pageNumber = Math.min(Math.max(1, Number(args?.page) || 1), pages.length);
  const page = pages[pageNumber - 1];
  const { width: pageWidth, height: pageHeight } = page.getSize();
  const imageRef = String(args?.image || "").trim();
  const overlay = String(args?.text || "").trim();
  if (!imageRef && !overlay) throw new Error("Nothing to change: give an image or text.");

  if (imageRef) {
    const imageBytes = await loadToolBytes(env, imageRef);
    let image = null;
    try {
      image = await pdf.embedPng(imageBytes);
    } catch {
      image = await pdf.embedJpg(imageBytes);
    }
    const width = Number(args?.width) > 0 ? Number(args.width) : pageWidth * 0.25;
    const height =
      Number(args?.height) > 0 ? Number(args.height) : (width * image.height) / image.width;
    const left = Math.min(Math.max(0, Number(args?.x) || 0), Math.max(0, pageWidth - width));
    const top = Number(args?.y) || 0;
    const bottom = Math.min(Math.max(0, pageHeight - top - height), Math.max(0, pageHeight - height));
    page.drawImage(image, { x: left, y: bottom, width, height });
  }

  if (overlay) {
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const size = Number(args?.textSize) > 0 ? Number(args.textSize) : 12;
    const left = Math.min(Math.max(0, Number(args?.x) || 0), Math.max(0, pageWidth - size));
    const top = Number(args?.y) || 0;
    page.drawText(overlay.slice(0, 400), {
      x: left,
      y: Math.max(0, pageHeight - top - size),
      size,
      font,
      color: rgb(0, 0, 0),
    });
  }

  const output = await pdf.save();
  const key = `media/${crypto.randomUUID()}.pdf`;
  await env.MEDIA.put(key, output, {
    httpMetadata: {
      contentType: "application/pdf",
      contentDisposition: 'attachment; filename="edited.pdf"',
    },
  });
  await env.DB.prepare("INSERT OR IGNORE INTO media (key, created_at) VALUES (?, ?)")
    .bind(key, Date.now())
    .run();
  const base = String(env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  const url = base ? `${base}/${key}` : `/${key}`;
  return `Edited page ${pageNumber} of ${pages.length}. Download: ${url}\nGive the user this link as a markdown link labelled "Download the edited PDF".`;
}

async function runPython(env, args) {
  const code = String(args?.code || "").slice(0, 20000);
  if (!code.trim()) throw new Error("Some Python is required.");
  const text = await callMetaTool(env, "COMPOSIO_REMOTE_WORKBENCH", { code_to_execute: code });
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  // Composio wraps the sandbox result one level down.
  const result = parsed?.data ?? parsed;
  if (result && (result.stdout !== undefined || result.error)) {
    const parts = [];
    if (result.stdout) parts.push(String(result.stdout).trim());
    if (result.stderr) parts.push(`stderr: ${String(result.stderr).trim()}`);
    if (result.error) parts.push(`error: ${String(result.error).trim()}`);
    return trim(parts.join("\n") || "(the code printed nothing)");
  }
  return trim(text || "(the code printed nothing)");
}

const BLOCKED_HOST = /^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|\[::1\]|.*\.local)$/i;

const GITHUB_REPO = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i;
const GITHUB_BLOB = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/blob\/([^/]+)\/(.+)$/i;

/**
 * GitHub's rendered page carries the README and a file list, but not the code.
 * Asking "what does this actually do" from that is guesswork. The API gives the
 * file tree and the contents of the main source files instead.
 */
function githubHeaders(env) {
  const headers = { "user-agent": "DeepSeeker/1.0", accept: "application/vnd.github+json" };
  const token = typeof env?.GITHUB_TOKEN === "string" ? env.GITHUB_TOKEN.trim() : "";
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

async function githubRequest(env, path) {
  const response = await fetch(`https://api.github.com${path}`, {
    headers: githubHeaders(env),
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) return null;
  return response.json().catch(() => null);
}

function decodeBase64(value) {
  try {
    const binary = atob(String(value).replace(/\s/g, ""));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
}

async function readGithub(env, owner, repo, explicitPath) {
  if (explicitPath) {
    const file = await githubRequest(env, `/repos/${owner}/${repo}/contents/${explicitPath}`);
    if (!file?.content) return null;
    return `https://github.com/${owner}/${repo}/blob/HEAD/${explicitPath}\n\n${decodeBase64(file.content).slice(0, 9000)}`;
  }

  const meta = await githubRequest(env, `/repos/${owner}/${repo}`);
  if (!meta) return null;

  const branch = meta.default_branch || "main";
  const tree = await githubRequest(env, `/repos/${owner}/${repo}/git/trees/${branch}?recursive=1`);
  const paths = (tree?.tree ?? []).filter((node) => node.type === "blob").map((node) => node.path);
  const files = paths.filter((path) => !/(^|\/)(node_modules|dist|build|vendor|\.git)\//.test(path));

  // Prefer the files that explain the project: short paths, source over tests.
  const score = (path) => {
    let value = path.split("/").length * 3;
    if (/\.(py|js|ts|tsx|go|rs|java|rb|php)$/i.test(path)) value -= 4;
    if (/(^|\/)(app|main|index|server|api|mcp[_-]?server)\./i.test(path)) value -= 6;
    if (/test|spec|fixture/i.test(path)) value += 5;
    return value;
  };
  const token = typeof env?.GITHUB_TOKEN === "string" && env.GITHUB_TOKEN.trim().length > 0;
  const fileCount = token ? 8 : 3;
  const perFile = token ? 4000 : 2600;
  const budget = token ? 18000 : 6000;

  const chosen = files
    .filter((path) => /\.(py|js|ts|tsx|go|rs|java|rb|php|md)$/i.test(path))
    .sort((a, b) => score(a) - score(b))
    .slice(0, fileCount);

  let code = "";
  for (const path of chosen) {
    if (code.length > budget) break;
    const file = await githubRequest(env, `/repos/${owner}/${repo}/contents/${path}`);
    if (!file?.content || (file.size ?? 0) > 120000) continue;
    code += `\n\n--- ${path} ---\n${decodeBase64(file.content).slice(0, perFile)}`;
  }

  return [
    `Repository: ${owner}/${repo}`,
    meta.description ? `Description: ${meta.description}` : "",
    `Stars: ${meta.stargazers_count} · Forks: ${meta.forks_count} · Open issues: ${meta.open_issues_count}`,
    `Language: ${meta.language || "-"} · Last push: ${meta.pushed_at} · Created: ${meta.created_at}`,
    `Files (${paths.length}): ${paths.slice(0, 80).join(", ")}`,
    code,
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, token ? 24000 : 12000);
}

/**
 * Some sites ship an empty shell and build the page in JavaScript. When the
 * static fetch finds almost nothing, a rendering reader is asked instead.
 */
async function readViaRenderer(url) {
  try {
    const response = await fetch(`https://r.jina.ai/${url}`, {
      headers: { accept: "text/plain", "user-agent": "DeepSeeker/1.0" },
      signal: AbortSignal.timeout(25000),
    });
    if (!response.ok) return "";
    const text = (await response.text()).trim();
    return text.length > 300 ? text : "";
  } catch {
    return "";
  }
}

/**
 * AlterLab's scrape API is the fallback for pages our own fetch cannot read:
 * bot walls, JS-only sites, paywall shells. It needs a key (5,000 free pages on
 * signup), so it stays dormant until ALTERLAB_API_KEY is set on the Worker.
 */
/** AlterLab returns content as an object of formats, not a string. */
function alterlabText(data) {
  if (!data) return "";
  const content = data.content;
  if (typeof content === "string") return content;
  if (content && typeof content === "object") {
    return content.markdown || content.text || content.html || "";
  }
  return typeof data.markdown === "string" ? data.markdown : "";
}

async function readViaAlterLab(env, url) {
  const key = typeof env?.ALTERLAB_API_KEY === "string" ? env.ALTERLAB_API_KEY.trim() : "";
  if (!key) {
    console.log("alterlab: no ALTERLAB_API_KEY on the Worker");
    return "";
  }
  try {
    const response = await fetch("https://api.alterlab.io/api/v1/scrape", {
      method: "POST",
      headers: { "X-API-Key": key, "content-type": "application/json" },
      body: JSON.stringify({ url, formats: ["markdown"] }),
      signal: AbortSignal.timeout(25000),
    });
    if (!response.ok) {
      console.log("alterlab scrape failed", response.status, (await response.text().catch(() => "")).slice(0, 200));
      return "";
    }
    let data = await response.json().catch(() => null);
    // A protected page is answered with a job to poll, not with the page.
    for (let attempt = 0; attempt < 10 && data && !alterlabText(data) && data.poll_url; attempt += 1) {
      const pollUrl = new URL(data.poll_url, "https://api.alterlab.io").toString();
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const polled = await fetch(pollUrl, {
        headers: { "X-API-Key": key, accept: "application/json" },
        signal: AbortSignal.timeout(10000),
      }).catch(() => null);
      if (!polled || !polled.ok) break;
      data = await polled.json().catch(() => null);
    }
    const content = alterlabText(data);
    if (!content.trim()) {
      console.log("alterlab empty response", JSON.stringify(data).slice(0, 400));
      return "";
    }
    return /<html|<!doctype/i.test(content) ? htmlToText(content) : content.trim();
  } catch (error) {
    console.log("alterlab scrape threw", error instanceof Error ? error.message : String(error));
    return "";
  }
}

/**
 * A Worker isolate has 128 MB. `htmlToText` makes a dozen whole-string passes
 * over whatever it is given, so a 20 MB page becomes hundreds of megabytes of
 * intermediates and the isolate is killed with error 1102 — a bare 503 to the
 * user, with nothing in the turn log because the process is gone.
 *
 * Only the first couple of megabytes are ever useful here: the answer keeps
 * 8,600 characters of it. Read that much and stop.
 */
const MAX_PAGE_BYTES = 2_000_000;

async function readCappedText(response, limit = MAX_PAGE_BYTES) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const room = limit - total;
      if (room <= 0) break;
      const kept = value.byteLength > room ? value.subarray(0, room) : value;
      chunks.push(kept);
      total += kept.byteLength;
      if (total >= limit) break;
    }
  } finally {
    // Not reading the rest is the point; cancelling stops the download too.
    await reader.cancel().catch(() => {});
  }

  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/** Last resort for bot walls: Jina, then Firecrawl, already tiered. */
async function readViaTiered(env, url) {
  try {
    const page = await readPage(env, url);
    return page && page.text.trim().length > 200 ? `${url}\n\n${page.text}` : "";
  } catch {
    return "";
  }
}

async function runReadUrl(env, url, focus = "") {
  focus = String(focus || "").trim().slice(0, 200);
  let target;
  try {
    target = new URL(String(url || "").trim());
  } catch {
    throw new Error("That is not a valid URL.");
  }
  if (!/^https?:$/.test(target.protocol)) throw new Error("Only http and https links can be read.");
  if (BLOCKED_HOST.test(target.hostname)) throw new Error("That address cannot be read.");

  // GitHub gets the API treatment: file tree plus real source, not the README.
  const blob = GITHUB_BLOB.exec(target.toString());
  if (blob) {
    const content = await readGithub(env, blob[1], blob[2], blob[4]);
    if (content) return content;
  }
  const repo = GITHUB_REPO.exec(target.toString());
  if (repo) {
    const summary = await readGithub(env, repo[1], repo[2]);
    if (summary) return summary;
    // Fall through to the page if the API is rate limited.
  }

  let response;
  try {
    response = await fetch(target.toString(), {
      headers: {
        // Some sites refuse an empty or obviously automated user agent.
        "user-agent": "Mozilla/5.0 (compatible; DeepSeeker/1.0; +https://deepseeker-sync.rochak10.workers.dev)",
        accept: "text/html,application/xhtml+xml,application/json,text/plain;q=0.9",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(20000),
    });
  } catch (error) {
    const fallback = await readViaAlterLab(env, target.toString());
    if (fallback) return `${target.toString()}\n\n${fallback.slice(0, 9000)}`;
    const tiered = await readViaTiered(env, target.toString());
    if (tiered) return tiered.slice(0, 9000);
    throw error;
  }

  if (!response.ok) {
    console.log("read_url not ok", response.status, "key:", Boolean(env.ALTERLAB_API_KEY));
    const fallback = await readViaAlterLab(env, target.toString());
    if (fallback) return `${target.toString()}\n\n${fallback.slice(0, 9000)}`;
    const tiered = await readViaTiered(env, target.toString());
    if (tiered) return tiered.slice(0, 9000);
    throw new Error(`That page returned ${response.status}. It may need a login or block automated reads.`);
  }

  const type = (response.headers.get("content-type") || "").toLowerCase();
  const raw = await readCappedText(response);
  const body = type.includes("json") ? raw : type.includes("html") ? htmlToText(raw) : raw;
  const images = type.includes("html") ? pageImages(raw, target.toString()) : [];
  let text = body.replace(/\n{3,}/g, "\n\n").trim();

  if (text.length < 300 && type.includes("html")) {
    const rendered = await readViaRenderer(target.toString());
    if (rendered) {
      text = rendered.replace(/\n{3,}/g, "\n\n").trim();
    }
  }

  // Bot walls often answer 200 with a challenge page: a few words and no real
  // content. Treat that as a failure so the scrape fallback can run.
  const challenged =
    text.length < 600 &&
    /just a moment|attention required|enable javascript|access denied|are you a robot|captcha|checking your browser/i.test(
      raw,
    );
  // A JS-only page can come back as a few words of shell with no challenge
  // marker; if the rendered pass was thin too, the scrape fallback is the last
  // chance to get real content.
  if (!text || challenged || text.length < 120) {
    const fallback = await readViaAlterLab(env, target.toString());
    if (fallback) text = fallback;
    if (!fallback) {
      const tiered = await readViaTiered(env, target.toString());
      if (tiered) text = tiered.replace(/^[^\n]+\n\n/, "");
    }
  }
  if (!text) return "That page had no readable text, even after rendering.";
  // The image list goes after the truncation, or a long page would cut it off.
  const imagesBlock =
    images.length > 0
      ? `\n\nImages on this page (use one as a markdown image if it helps):\n${images
          .map((url) => `![image](${url})`)
          .join("\n")}`
      : "";
  // The old ending was "… (truncated)" after the first 8,600 characters: for
  // a long page that is its navigation, and the model read the wrong half —
  // or worse, answered "the page does not say" about text it never saw. With
  // a question the passages that match it are returned instead, and every
  // partial read names what fraction was examined.
  let reading = text;
  let note = "";
  if (text.length > 8600) {
    if (focus) {
      const picked = focusedReading(text, focus, 8600);
      if (picked) {
        reading = picked.text;
        note = `\n\n${readingNote(picked.read, picked.total, true)}`;
      }
    }
    if (!note) note = `\n\n${readingNote(8600, text.length, false)}`;
    reading = reading.slice(0, 8600);
  }
  return `${target.toString()}\n\n${reading}${note}${imagesBlock}`;
}

const BRAVE_WEB = "BRAVE_SEARCH_SEARCH_WEB_GET";
const BRAVE_NEWS = "BRAVE_SEARCH_SEARCH_NEWS_GET";
const BRAVE_IMAGES = "BRAVE_SEARCH_SEARCH_IMAGES";
const TAVILY_SEARCH = "TAVILY_SEARCH";
const FRESHNESS = { day: "pd", week: "pw", month: "pm", year: "py" };
const RECENCY = { day: "today", week: "this week", month: "this month", year: "this year" };

/**
 * Brave returns a very large JSON payload (thumbnails, favicons, extra
 * snippets). Only the five fields a model can use survive this, so a search
 * costs a few hundred tokens rather than several thousand.
 */
function formatBrave(payload) {
  const items = Array.isArray(payload?.results) ? payload.results : [];
  const lines = [];
  const perHost = new Map();
  for (const item of items.slice(0, 8)) {
    const title = String(item.title || "").trim();
    const url = String(item.url || "").trim();
    if (!title || !url) continue;
    let host = "";
    try {
      host = new URL(url).hostname.replace(/^www\./, "");
    } catch {
      host = "";
    }
    // Two results per site at most: five links from one aggregator is not a
    // summary of the news, it is that aggregator's front page.
    if (host) {
      const seen = perHost.get(host) || 0;
      if (seen >= 2) continue;
      perHost.set(host, seen + 1);
    }
    const age = String(item.age || "").trim();
    const description = String(item.description || "")
      .replace(/\s+/g, " ")
      .trim();
    const extras = Array.isArray(item.extra_snippets)
      ? item.extra_snippets.slice(0, 2).map((extra) => String(extra || "").replace(/\s+/g, " ").trim())
      : [];
    const detail = [description, ...extras].filter(Boolean).join(" … ").slice(0, 420);
    const meta = [host, age].filter(Boolean).join(" · ");
    const image = String(item.thumbnail?.src || item.thumbnail?.original || "").trim();
    const imageLine = /^https?:/i.test(image) ? `\nimage: ${image}` : "";
    lines.push(`${lines.length + 1}. ${title}${meta ? ` (${meta})` : ""}\n${url}${imageLine}\n${detail}`);
  }
  return lines.join("\n\n");
}

/** Firecrawl and Parallel both hand back a plain list; one formatter. */
function formatList(items) {
  const lines = [];
  const perHost = new Map();
  for (const item of items.slice(0, 8)) {
    const title = String(item.title || "").trim();
    const url = String(item.url || "").trim();
    if (!title || !url) continue;
    let host = "";
    try {
      host = new URL(url).hostname.replace(/^www\./, "");
    } catch {
      host = "";
    }
    if (host) {
      const seen = perHost.get(host) || 0;
      if (seen >= 2) continue;
      perHost.set(host, seen + 1);
    }
    const description = String(item.description || item.snippet || (item.excerpts || [])[0] || "")
      .replace(/\s+/g, " ")
      .trim();
    const detail = description.slice(0, 420);
    const age = String(item.publish_date || item.date || "").trim();
    const meta = [host, age].filter(Boolean).join(" · ");
    lines.push(`${lines.length + 1}. ${title}${meta ? ` (${meta})` : ""}\n${url}\n${detail}`);
  }
  return lines.join("\n\n");
}

/**
 * Exa search. Neural search with per-result images (`extras.imageLinks`),
 * which is why it is worth adding: the other providers return text only, and
 * an answer with several subjects needs several pictures.
 */
async function runExaSearch(env, { query, news, count, objective }, timeoutMs = 6000) {
  const key = String(env?.EXA_API_KEY || "").trim();
  if (!key) throw new Error("Exa key is not set.");
  // Exa ranks for a goal as well as a query: the same words mean different
  // pages when the reader is hiring, comparing vendors or checking a fact.
  const goal = String(objective || "").replace(/\s+/g, " ").trim().slice(0, 300);
  const response = await fetch("https://api.exa.ai/search", {
    method: "POST",
    headers: { "x-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({
      query: String(query || "").slice(0, 400),
      type: "auto",
      ...(goal ? { objective: goal } : {}),
      numResults: clamp(count, 1, 10, 6),
      contents: {
        text: { maxCharacters: 1200 },
        ...(news ? { category: "news" } : {}),
        extras: { imageLinks: 2 },
      },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Exa search ${response.status}`);
  const body = await response.json();
  const results = Array.isArray(body?.results) ? body.results : [];
  const formatted = formatList(
    results.map((result) => ({
      url: result.url,
      title: result.title,
      description: result.text || result.summary || "",
      publish_date: result.publishedDate,
    })),
  );
  if (!formatted) throw new Error("Exa returned no results.");
  const images = [
    ...new Set(
      results.flatMap((result) => result.extras?.imageLinks || result.imageLinks || []).filter(Boolean),
    ),
  ].slice(0, 4);
  return images.length
    ? `${formatted}\n\nImages on those pages:\n${images.map((url) => `- ${url}`).join("\n")}`
    : formatted;
}

/** HTML entities in DuckDuckGo's titles and snippets. */
const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decodeEntities = (text) =>
  String(text || "").replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name) => {
    const key = String(name).toLowerCase();
    if (key.startsWith("#x")) {
      const code = Number.parseInt(key.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (key.startsWith("#")) {
      const code = Number.parseInt(key.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return entities[key] ?? whole;
  });

const stripTags = (html) =>
  decodeEntities(String(html || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

/**
 * Read DuckDuckGo's HTML result page.
 *
 * This is the keyless last resort: every other provider needs a key, and a
 * question must still get an answer on a day when the allowances are gone. The
 * markup is plain anchors, so it is parsed here rather than in a DOM.
 */
export function parseDuckDuckGo(html, limit = 5) {
  const source = String(html || "");
  const anchors = [...source.matchAll(/<a\b([^>]*\bclass="[^"]*\bresult__a\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi)];
  const out = [];
  for (let index = 0; index < anchors.length && out.length < limit; index += 1) {
    const [whole, attrs, titleHtml] = anchors[index];
    const href = /href="([^"]+)"/i.exec(attrs)?.[1] || "";
    const raw = href.startsWith("//") ? `https:${href}` : href;
    let url = raw;
    try {
      const parsed = new URL(raw);
      if (/duckduckgo\.com$/i.test(parsed.hostname) && parsed.pathname.startsWith("/y.js")) continue;
      const target = parsed.searchParams.get("uddg");
      if (target) url = target;
    } catch {
      continue;
    }
    if (!/^https?:\/\//i.test(url)) continue;
    const title = stripTags(titleHtml);
    if (!title) continue;
    // The snippet sits between this anchor and the next result.
    const after = (anchors[index].index ?? 0) + whole.length;
    const until = index + 1 < anchors.length ? (anchors[index + 1].index ?? source.length) : Math.min(source.length, after + 4000);
    const block = source.slice(after, until);
    const snippet =
      /<(?:a|div|td)\b[^>]*\bclass="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/i.exec(block)?.[1] || "";
    out.push({ title, url, snippet: stripTags(snippet).slice(0, 420) });
  }
  return out;
}

/** JSON-RPC replies from a streamable-HTTP MCP server: plain JSON or SSE. */
const mcpMessages = (text) => {
  const body = String(text || "").trim();
  if (!body) return [];
  if (body.startsWith("{")) {
    try {
      return [JSON.parse(body)];
    } catch {
      return [];
    }
  }
  const out = [];
  for (const block of body.split(/\n\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("");
    if (!data) continue;
    try {
      out.push(JSON.parse(data));
    } catch {
      // A keep-alive or partial frame is not an error.
    }
  }
  return out;
};

/**
 * Exa's hosted MCP search — no API key.
 *
 * This is the fallback that keeps search working when every keyed provider is
 * missing, out of allowance or cooling down. It speaks streamable HTTP MCP:
 * initialize for a session, then one tools/call. Exa's `objective` is part of
 * that tool, so the goal is sent as well as the query.
 */
async function runExaMcpSearch(env, { query, count, objective }, timeoutMs = 7000) {
  const endpoint = "https://mcp.exa.ai/mcp";
  const deadline = Date.now() + timeoutMs;
  const post = async (payload, session) => {
    const left = deadline - Date.now();
    if (left <= 500) throw new Error("Exa search timed out.");
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(session ? { "mcp-session-id": session } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(left),
    });
    if (!response.ok) throw new Error(`Exa search ${response.status}`);
    return {
      messages: mcpMessages(await response.text()),
      session: response.headers.get("mcp-session-id") || session,
    };
  };
  const hello = await post({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "deepseeker", version: "1.0" },
    },
  });
  const goal = String(objective || "").replace(/\s+/g, " ").trim().slice(0, 300);
  const call = await post(
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "web_search_exa",
        arguments: {
          query: String(query || "").slice(0, 300),
          numResults: clamp(count, 1, 10, 5),
          ...(goal ? { objective: goal } : {}),
        },
      },
    },
    hello.session,
  );
  const reply = call.messages.find((message) => message.id === 2) || call.messages.find((message) => message.result || message.error);
  if (reply?.error) throw new Error(reply.error.message || "Exa search failed.");
  const result = reply?.result;
  if (!result) throw new Error("Exa search returned nothing.");
  if (result.isError) {
    throw new Error(String(result.content?.[0]?.text || "Exa search failed.").slice(0, 200));
  }
  const text = (result.content || [])
    .map((part) => String(part?.text || ""))
    .join("\n")
    .trim();
  if (!text) throw new Error("Exa search returned no results.");
  return text.slice(0, 20000);
}

/** Keyless search: DuckDuckGo's HTML endpoint, used only when every key is gone. */
async function runDuckDuckGoSearch(env, { query, count }, timeoutMs = 6000) {
  const body = new URLSearchParams({ q: String(query || "").slice(0, 300), kl: "wt-wt" });
  const response = await fetch("https://html.duckduckgo.com/html/", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      // The HTML endpoint answers a browser, not a bare client.
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36",
    },
    body: body.toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`DuckDuckGo search ${response.status}`);
  const html = await response.text();
  const results = parseDuckDuckGo(html, clamp(count, 1, 10, 5));
  if (results.length === 0) throw new Error("DuckDuckGo returned no results.");
  return results
    .map((result, index) => `${index + 1}. ${result.title}\n${result.url}\n${result.snippet}`)
    .join("\n\n");
}

/** Firecrawl search: 2 credits per 10 results, so five is the cheap shape. */
async function runFirecrawlSearch(env, { query, news, count }, timeoutMs = 6000) {
  const key = String(env?.FIRECRAWL_API_KEY || "").trim();
  if (!key) throw new Error("Firecrawl key is not set.");
  const response = await fetch("https://api.firecrawl.dev/v2/search", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      query: String(query || "").slice(0, 300),
      limit: clamp(count, 1, 8, 5),
      ...(news ? { sources: ["news"] } : {}),
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Firecrawl search ${response.status}`);
  const body = await response.json();
  const data = body?.data;
  const items = Array.isArray(data)
    ? data
    : [...(Array.isArray(data?.web) ? data.web : []), ...(Array.isArray(data?.news) ? data.news : [])];
  const formatted = formatList(items);
  if (!formatted) throw new Error("Firecrawl returned no results.");
  return formatted;
}

/** Parallel search: an objective plus short keyword queries. */
async function runParallelSearch(env, { query, news, count }, timeoutMs = 6000) {
  const key = String(env?.PARALLEL_API_KEY || "").trim();
  if (!key) throw new Error("Parallel key is not set.");
  const text = String(query || "").slice(0, 300);
  const response = await fetch("https://api.parallel.ai/v1/search", {
    method: "POST",
    headers: { "x-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({
      objective: text,
      // The API requires at least one short keyword query; the text itself is
      // what we have, and a bad rewrite is worse than a plain one.
      search_queries: [text.split(/\s+/).slice(0, 10).join(" ")],
      advanced_settings: {
        max_results: clamp(count, 1, 8, 5),
        ...(news ? { source_policy: { include_domains: [] } } : {}),
      },
      mode: "fast",
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Parallel search ${response.status}`);
  const body = await response.json();
  const items = Array.isArray(body?.results) ? body.results : [];
  const formatted = formatList(items);
  if (!formatted) throw new Error("Parallel returned no results.");
  return formatted;
}

function formatTavily(payload) {
  const items = Array.isArray(payload?.results) ? payload.results : [];
  const lines = [];
  const perHost = new Map();
  for (const item of items.slice(0, 8)) {
    const title = String(item.title || "").trim();
    const url = String(item.url || "").trim();
    if (!title || !url) continue;
    let host = "";
    try {
      host = new URL(url).hostname.replace(/^www\./, "");
    } catch {
      host = "";
    }
    if (host) {
      const seen = perHost.get(host) || 0;
      if (seen >= 2) continue;
      perHost.set(host, seen + 1);
    }
    // Tavily can return the page itself. The first two results get real text,
    // which is what turns a headline into an answerable fact. Short lines are
    // navigation and ad labels, so they are dropped before the text is joined.
    const rawLines = String(item.raw_content || "")
      .split(/\n+/)
      .map((line) => line.trim().replace(/\[([^\]]*)\]\([^)]*\)/g, "$1"))
      .filter((line) => line.length > 60);
    const raw = rawLines.join(" ").replace(/\s+/g, " ").trim();
    const detail = (
      lines.length < 2 && raw.length > 200 ? raw.slice(0, 900) : String(item.content || "").replace(/\s+/g, " ").trim()
    ).slice(0, 900);
    lines.push(`${lines.length + 1}. ${title}${host ? ` (${host})` : ""}\n${url}\n${detail}`);
  }
  return lines.join("\n\n");
}

async function runBrave(env, { query, news, freshness, count }) {
  const text = await callMetaTool(env, "COMPOSIO_MULTI_EXECUTE_TOOL", {
    tools: [
      {
        tool_slug: news ? BRAVE_NEWS : BRAVE_WEB,
        arguments: {
          query,
          count: clamp(count, 1, 8, 5),
          ...(FRESHNESS[freshness] ? { freshness: FRESHNESS[freshness] } : news ? { freshness: "pw" } : {}),
          extra_snippets: true,
        },
      },
    ],
    sync_response_to_workbench: false,
  });
  return { text, format: formatBrave, label: "Brave Search" };
}

async function runTavily(env, { query, news, freshness, count }) {
  // Tavily has no date filter, so recency is expressed in the query itself.
  const recency = RECENCY[freshness] || (news ? "this week" : "");
  const text = await callMetaTool(env, "COMPOSIO_MULTI_EXECUTE_TOOL", {
    tools: [
      {
        tool_slug: TAVILY_SEARCH,
        arguments: {
          query: [query, news ? "news" : "", recency].filter(Boolean).join(" ").slice(0, 380),
          max_results: clamp(count, 1, 8, 5),
          search_depth: "basic",
          include_answer: false,
          include_images: false,
          include_raw_content: true,
        },
      },
    ],
    sync_response_to_workbench: false,
  });
  return { text, format: formatTavily, label: "Tavily" };
}

/**
 * Serper is a third free allowance (2,500 queries), used when both Brave and
 * Tavily are out. It speaks Google's index, so it also covers local results.
 */
/**
 * Webz.io News Search. Cost is real money, so this checks the monthly ledger
 * before spending, caches the response for a day, and records the charge the
 * API reports. Any failure throws, and the caller falls through to the free
 * engines — a paid lane must never be able to block an answer.
 */
async function runWebz(env, spec) {
  const key = typeof env?.WEBZ_API_KEY === "string" ? env.WEBZ_API_KEY.trim() : "";
  if (!key) throw new Error("No Webz key is set on the Worker.");
  if (env?.WEBZ_ENABLED === "0" || env?.WEBZ_ENABLED === "false") throw new Error("Webz is switched off.");
  const cap = Number(env?.WEBZ_MONTHLY_CAP_USD) || WEBZ_DEFAULT_MONTHLY_CAP;
  const spent = await webzSpentThisMonth(env);
  if (spent && spent.usd >= cap) {
    webzCappedUntil = webzMonthEnd();
    throw new Error(`Webz monthly cap reached ($${spent.usd.toFixed(3)} of $${cap}).`);
  }

  const body = {
    query: webzQuery(spec.query),
    k: Math.min(Math.max(Number(spec.count) || 6, 4), 10),
    score_gte: Number(env?.WEBZ_MIN_SCORE) || WEBZ_DEFAULT_MIN_SCORE,
    filters: webzFilters(spec),
  };
  if (!body.query) throw new Error("A search query is required.");

  // One day per identical query: news does not change between two turns, and a
  // cache hit costs nothing.
  const cacheUrl = `https://webz.cache.invalid/search/${encodeURIComponent(JSON.stringify(body))}`;
  let data = null;
  let cached = false;
  try {
    const hit = await caches.default.match(cacheUrl);
    if (hit) {
      data = await hit.json();
      cached = Boolean(data);
    }
  } catch {
    // Cache API absent (tests, other runtimes): search as usual.
  }

  if (!data) {
    const response = await fetch("https://api.webz.io/api/news/context", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 402) {
      webzCappedUntil = webzMonthEnd();
      throw new Error("Webz balance is empty.");
    }
    if (response.status === 429) throw new Error("Webz rate limit reached.");
    if (!response.ok) throw new Error(`Webz returned ${response.status}.`);
    data = await response.json().catch(() => null);
    if (!data) throw new Error("Webz returned an unreadable response.");
    try {
      await caches.default.put(
        cacheUrl,
        new Response(JSON.stringify(data), {
          headers: { "content-type": "application/json", "cache-control": "max-age=86400" },
        }),
      );
    } catch {
      // A cache that cannot be written only costs money, never correctness.
    }
  }

  const formatted = formatWebzResults(data);
  if (!formatted) throw new Error("Webz returned no usable results.");
  if (!cached) {
    const reported = Number(data?.cost);
    const usd = Number.isFinite(reported) && reported > 0 ? reported : (data?.results?.length || 0) * 0.0007;
    await recordWebzSpend(env, usd);
    console.log(
      JSON.stringify({
        event: "webz.search",
        results: data?.results?.length || 0,
        usd,
        spent: ((spent?.usd || 0) + usd).toFixed(4),
        cap,
      }),
    );
  }
  return formatted;
}

async function runSerper(env, spec) {
  const key = typeof env?.SERPER_API_KEY === "string" ? env.SERPER_API_KEY.trim() : "";
  if (!key) throw new Error("No Serper key is set on the Worker.");
  const response = await fetch(`https://google.serper.dev/${spec.news ? "news" : "search"}`, {
    method: "POST",
    headers: { "X-API-KEY": key, "content-type": "application/json" },
    body: JSON.stringify({
      q: spec.query,
      num: Math.min(Math.max(Number(spec.count) || 5, 1), 10),
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Serper returned ${response.status}.`);
  const data = await response.json().catch(() => null);
  const items = (spec.news ? data?.news : data?.organic) || [];
  const lines = [];
  for (const item of items.slice(0, 8)) {
    const title = String(item?.title || "").trim();
    const url = String(item?.link || "").trim();
    const snippet = String(item?.snippet || "").trim();
    if (!title || !url) continue;
    let host = "";
    try {
      host = new URL(url).hostname.replace(/^www\./, "");
    } catch {
      host = "";
    }
    lines.push(`${lines.length + 1}. ${title}${host ? ` (${host})` : ""}\n${url}\n${snippet}`);
  }
  if (lines.length === 0) throw new Error("Serper returned no results.");
  return lines.join("\n\n");
}

/**
 * AlterLab's keyless trial: no signup, no key, no cost. It is the last resort
 * when the three keyed providers are out — 200 requests a day per IP, halved
 * for hosting networks, so it is used sparingly.
 */
async function runAlterLab(env, spec) {
  const response = await fetch("https://api.alterlab.io/api/v1/search/keyless", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      // A browser user agent: the trial endpoint challenges obvious bots.
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
    },
    body: JSON.stringify({ query: spec.query, category: spec.news ? "news" : "web" }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`AlterLab returned ${response.status}.`);
  const data = await response.json().catch(() => null);
  const results = Array.isArray(data?.results) ? data.results : [];
  if (results.length === 0) throw new Error("AlterLab returned no results.");
  return results
    .slice(0, 8)
    .map((item, index) => {
      let host = "";
      try {
        host = new URL(String(item?.url || "")).hostname.replace(/^www\./, "");
      } catch {
        host = "";
      }
      return `${index + 1}. ${String(item?.title || "").trim()}${host ? ` (${host})` : ""}\n${item?.url || ""}\n${String(
        item?.snippet || "",
      ).trim()}`;
    })
    .join("\n\n");
}

async function attemptSearch(env, spec, provider, timeoutMs = 6000) {
  if (provider === "firecrawl") {
    try {
      return { formatted: await runFirecrawlSearch(env, spec, timeoutMs), error: "" };
    } catch (error) {
      return { formatted: "", error: error instanceof Error ? error.message : String(error) };
    }
  }
  if (provider === "exa-mcp") {
    try {
      return { formatted: await runExaMcpSearch(env, spec, timeoutMs), error: "" };
    } catch (error) {
      return { formatted: "", error: error instanceof Error ? error.message : String(error) };
    }
  }
  if (provider === "duckduckgo") {
    try {
      return { formatted: await runDuckDuckGoSearch(env, spec, timeoutMs), error: "" };
    } catch (error) {
      return { formatted: "", error: error instanceof Error ? error.message : String(error) };
    }
  }
  if (provider === "exa") {
    try {
      return { formatted: await runExaSearch(env, spec, timeoutMs), error: "" };
    } catch (error) {
      return { formatted: "", error: error instanceof Error ? error.message : String(error) };
    }
  }
  if (provider === "parallel") {
    try {
      return { formatted: await runParallelSearch(env, spec, timeoutMs), error: "" };
    } catch (error) {
      return { formatted: "", error: error instanceof Error ? error.message : String(error) };
    }
  }
  if (provider === "alterlab") {
    try {
      return { formatted: await runAlterLab(env, spec), error: "" };
    } catch (error) {
      return { formatted: "", error: error instanceof Error ? error.message : String(error) };
    }
  }
  if (provider === "webz") {
    try {
      return { formatted: await runWebz(env, spec), error: "" };
    } catch (error) {
      return { formatted: "", error: error instanceof Error ? error.message : String(error) };
    }
  }
  if (provider === "serper") {
    try {
      return { formatted: await runSerper(env, spec), error: "" };
    } catch (error) {
      return { formatted: "", error: error instanceof Error ? error.message : String(error) };
    }
  }
  const useTavily = provider === "tavily";
  const run = useTavily ? runTavily : runBrave;
  const { text } = await run(env, spec);
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  const entry = parsed?.data?.results?.[0]?.response ?? null;
  const payload = entry?.data ?? entry?.data_preview ?? null;
  const formatted = (useTavily ? formatTavily : formatBrave)(payload);
  const error =
    entry?.error ||
    (entry && entry.successful === false ? "the provider refused the request" : "") ||
    (parsed && parsed.successful === false ? parsed.error || "the provider refused the request" : "");
  return { formatted, error: typeof error === "string" ? error : "" };
}

// A provider that just said "quota exceeded" is skipped for a while instead of
// being asked again on every search, so the other one's free allowance is used
// first. Six hours, because free quotas reset monthly and rate limits hourly.
const searchCooldown = { webz: 0, brave: 0, tavily: 0, serper: 0, parallel: 0, firecrawl: 0, exa: 0, alterlab: 0, "exa-mcp": 0, duckduckgo: 0 };
const SEARCH_COOLDOWN_MS = 6 * 60 * 60 * 1000;

/**
 * Should this provider be taken out of rotation?
 *
 * The old test only matched the word "quota", so a 401 (bad key) or a 500 was
 * retried on every single search — and each retry costs its full timeout before
 * the next provider is tried. That is how one failed search became a minute of
 * waiting.
 */
function looksExhausted(error) {
  return /quota|credit|limit|exceed|too many|429|401|402|403|5\d\d|rate.?limit|payment|subscription|plan|unauthori[sz]ed|invalid.*key/i.test(
    String(error || ""),
  );
}

/** Per-attempt and whole-chain ceilings, overridable for tests. */
const searchBudget = (env) => ({
  attemptMs: Math.max(200, Number(env?.SEARCH_ATTEMPT_MS) || 6000),
  totalMs: Math.max(400, Number(env?.SEARCH_TOTAL_MS) || 15000),
});

/** Stop waiting on a slow provider even if its fetch ignores the timeout. */
const withTimeout = (promise, ms) =>
  Promise.race([
    promise,
    new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
      // Node keeps a timer alive; the Worker does not care, but the test does.
      if (typeof timer === "object" && typeof timer.unref === "function") timer.unref();
    }),
  ]);

const IMAGE_STOPWORDS = new Set(["the", "and", "for", "with", "from", "that", "this", "mr", "mrs", "ms", "dr", "singapore", "prime", "minister", "president", "current", "official"]);

/** Rank by entity match, recency and portrait quality before the engine picks a
 * hero. Brave's first image is often a predecessor or a cropped event photo. */
export function rankImageResults(items, { focus = "", current = false } = {}) {
  const terms = String(focus || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const focusTerms = [...new Set(terms.filter((term) => term.length > 2 && !IMAGE_STOPWORDS.has(term)))];
  const year = new Date().getFullYear();
  return (Array.isArray(items) ? items : []).map((item, index) => {
    const title = String(item?.title || "").replace(/\s+/g, " ").trim();
    const page = String(item?.url || "").trim();
    const image = String(item?.properties?.url || item?.thumbnail?.src || "").trim();
    const width = Number(item?.properties?.width || item?.thumbnail?.width || 0);
    const height = Number(item?.properties?.height || item?.thumbnail?.height || 0);
    const lower = `${title} ${page}`.toLowerCase();
    const former = /\b(former|previous|predecessor|ex[- ]|old)\b/i.test(title);
    let score = item?.properties?.url ? 1 : 0;
    for (const term of focusTerms) if (lower.includes(term)) score += 8;
    if (/\b(headshot|portrait|official photo|profile photo|head and shoulders)\b/i.test(title)) score += 6;
    if (/\b(government|parliament|official|\.gov\.)\b/i.test(`${title} ${page}`)) score += 3;
    if (current && former) score -= 10;
    const shownYear = Number((title.match(/\b(19|20)\d{2}\b/) || [])[0]);
    if (current && shownYear && shownYear < year - 1) score -= 5;
    if (width > 0 && height > 0) {
      if (width < 400 || height < 400) score -= 8;
      const ratio = width / height;
      if (ratio >= 0.55 && ratio <= 0.9) score += 5;
      else if (ratio > 1.35) score -= 3;
    }
    return { item, index, score, title, page, image, width, height };
  }).filter((entry) => /^https?:/i.test(entry.image) && !(current && /\b(former|previous|predecessor|ex[- ]|old)\b/i.test(entry.title)))
    .sort((a, b) => b.score - a.score || a.index - b.index);
}

/**
 * Real photographs, not generated ones: an image search costs one subrequest
 * and returns links, so it never touches the image-generation allowance.
 */
async function runImageSearch(env, args) {
  const query = String(args?.query || "").trim().slice(0, 200);
  if (!query) throw new Error("An image search query is required.");
  const count = clamp(args?.count, 1, 8, 6);
  const text = await callMetaTool(env, "COMPOSIO_MULTI_EXECUTE_TOOL", {
    tools: [{ tool_slug: BRAVE_IMAGES, arguments: { query, count, safesearch: "strict" } }],
    sync_response_to_workbench: false,
  });
  let payload = null;
  try {
    const parsed = JSON.parse(text);
    const entry = parsed?.data?.results?.[0]?.response ?? null;
    payload = entry?.data ?? entry?.data_preview ?? null;
  } catch {
    payload = null;
  }
  const items = Array.isArray(payload?.results) ? payload.results : [];
  const ranked = rankImageResults(items, { focus: args?.focus || query, current: args?.current === true });
  const lines = ranked.slice(0, count).map((entry, index) =>
    `${index + 1}. ${entry.title || query}\nimage: ${entry.image}${entry.page ? `\npage: ${entry.page}` : ""}`,
  );
  if (lines.length === 0) return "No images found for that query.";
  return `Images (${lines.length}):\n\n${lines.join("\n\n")}`;
}

/**
 * Coordinates for a map block. Nominatim is free and keyless; one lookup per
 * place, with the user agent their policy asks for.
 */
/**
 * Look a place up with Nominatim (free, keyless, one request per place). The
 * map itself is drawn by the client; the Worker only resolves the name.
 */
async function geocodePlace(place) {
  const url =
    `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&addressdetails=0` +
    `&q=${encodeURIComponent(place)}`;
  const response = await fetch(url, {
    headers: { "user-agent": "DeepSeeker/1.0 (personal assistant)" },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`The place lookup returned ${response.status}.`);
  const results = await response.json().catch(() => null);
  const first = Array.isArray(results) ? results[0] : null;
  if (!first) return null;
  const lat = Number(first.lat);
  const lon = Number(first.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const name = String(first.display_name || place).split(",").slice(0, 3).join(",").trim();
  return { lat, lon, name };
}

async function runShowMap(env, args) {
  const place = String(args?.place || "").trim().slice(0, 200);
  if (!place) throw new Error("A place name is required.");
  const found = await geocodePlace(place);
  if (!found) return `No coordinates found for "${place}", so no map is shown.`;
  // The marker is what the Worker turns into the rendered block; the model
  // does not need to know the syntax.
  return `MAPBLOCK:${found.lat.toFixed(5)}, ${found.lon.toFixed(5)}, ${found.name.slice(0, 60)}\nMap for ${found.name}. It is added below the answer automatically; do not write coordinates or markup.`;
}

async function runWebSearch(env, args, provider, trace) {
  const query = String(args?.query || "").trim().slice(0, 300);
  // The model normally marks a news search itself. If it does not, the wording
  // still decides: "news"/"headlines"/"breaking" is the lane the paid index
  // exists for, and an explicit news=false is respected.
  const news = args?.news === true || (args?.news !== false && looksLikeNewsQuery(query));
  const freshness = String(args?.freshness || "");
  if (!query) throw new Error("A search query is required.");
  const objective = String(args?.objective || "").trim().slice(0, 300);
  const spec = { query, news, freshness, count: args?.count, objective };
  // Exa is the default when its key is set: it returns page text AND images,
  // which is what the answer needs for a place or a product. The others stay
  // in the chain as fallbacks.
  // News is the one lane where a paid index earns its price: dated chunks with
  // a trust rating. It goes first only for a news search, only when the key is
  // set and the switch is on; the free engines remain behind it as fallbacks.
  const webzReady =
    news &&
    typeof env?.WEBZ_API_KEY === "string" &&
    env.WEBZ_API_KEY.trim() !== "" &&
    env?.WEBZ_ENABLED !== "0" &&
    env?.WEBZ_ENABLED !== "false" &&
    Date.now() >= webzCappedUntil;
  const first = ["webz", "tavily", "serper", "alterlab", "parallel", "firecrawl", "exa", "exa-mcp", "duckduckgo"].includes(provider)
    ? provider
    : webzReady
      ? "webz"
      : typeof env?.EXA_API_KEY === "string"
        ? "exa"
        : "brave";
  // Five providers, cheapest and best first. The last two are the free
  // fallbacks for the day Brave and Tavily run out; each is used only when its
  // key is set, so an unconfigured one costs nothing.
  // duckduckgo is last and keyless: the chain must still answer when every
  // key is missing, out of allowance or cooling down.
  const keyless = new Set(["exa-mcp", "duckduckgo"]);
  const order = [
    first,
    "webz",
    "brave",
    "tavily",
    "serper",
    "parallel",
    "firecrawl",
    "exa",
    "alterlab",
    "exa-mcp",
    "duckduckgo",
  ].filter(
    (name, index, all) =>
      all.indexOf(name) === index &&
      (keyless.has(name) || name !== "serper" || typeof env?.SERPER_API_KEY === "string") &&
      (name !== "parallel" || typeof env?.PARALLEL_API_KEY === "string") &&
      (name !== "firecrawl" || typeof env?.FIRECRAWL_API_KEY === "string") &&
      (name !== "exa" || typeof env?.EXA_API_KEY === "string") &&
      (name !== "webz" || webzReady),
  );
  // Four attempts per query keep four queries, six four-tier page reads, the
  // query-expansion call and the gather model inside the 42-subrequest ceiling.
  // The normal order already reaches a keyless provider within four when keys
  // are absent, while configured providers retain their priority.
  const now = Date.now();
  // Skip whichever provider recently said it was out of allowance; if every one
  // of them is cooling down, try them all rather than answer with nothing.
  const fresh = order.filter((name) => (searchCooldown[name] || 0) <= now);
  const attempts = (fresh.length > 0 ? fresh : order).slice(0, 4);

  const errors = [];
  const { attemptMs, totalMs } = searchBudget(env);
  const deadline = Date.now() + totalMs;
  for (const name of attempts) {
    const left = deadline - Date.now();
    // The answer must not wait on a doomed chain: below this there is no time
    // left for a useful attempt, so stop and answer with what we have.
    if (left < Math.min(1500, attemptMs)) break;
    // A provider that throws (no key, DNS, 500) must not end the chain: the
    // whole point of five providers is that one being down is survivable.
    let result;
    const attemptStart = Date.now();
    try {
      const budgetMs = Math.min(attemptMs, left);
      result = await withTimeout(attemptSearch(env, spec, name, budgetMs), budgetMs);
    } catch (error) {
      result = { formatted: "", error: error instanceof Error ? error.message : String(error) };
    }
    if (result.formatted) {
      searchCooldown[name] = 0;
      trace?.({
        kind: "search",
        engine: name,
        query,
        chars: result.formatted.length,
        ms: Date.now() - attemptStart,
      });
      return trim(result.formatted);
    }
    if (looksExhausted(result.error)) searchCooldown[name] = now + SEARCH_COOLDOWN_MS;
    trace?.({
      kind: "search",
      engine: name,
      query,
      failed: true,
      ms: Date.now() - attemptStart,
      error: result.error || "no results",
    });
    errors.push(`${name}: ${result.error || "no results"}`);
  }

  const detail = errors.join("; ");
  if (/no connected account|not connected|unauthori[sz]ed|missing.*connection/i.test(detail)) {
    throw new Error("No search provider is connected. Add a Brave or Tavily account in Composio, or set SERPER_API_KEY, PARALLEL_API_KEY or FIRECRAWL_API_KEY.");
  }
  return detail ? `Every search provider failed: ${detail}` : "No results were returned for that query.";
}

function headers(env, sessionId, extra = {}) {
  const result = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "x-consumer-api-key": apiKey(env),
    ...extra,
  };
  if (sessionId) result["mcp-session-id"] = sessionId;
  return result;
}

function checked(message) {
  if (!message) throw new Error("Composio returned no response.");
  if (message.error) {
    const text = message.error.message || message.error.code || "Composio returned an error.";
    const error = new Error(String(text));
    error.rpc = message.error;
    throw error;
  }
  return message.result ?? {};
}

async function readMessage(response, id) {
  const type = (response.headers.get("content-type") || "").toLowerCase();
  if (!type.includes("text/event-stream")) {
    return checked(await response.json().catch(() => null));
  }
  const text = await response.text();
  let fallback = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === "[DONE]") continue;
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    if (parsed?.id === id) return checked(parsed);
    if (!fallback && (parsed?.result || parsed?.error)) fallback = parsed;
  }
  return checked(fallback);
}

async function request(env, payload, sessionId) {
  const response = await fetch(MCP_URL, {
    method: "POST",
    headers: headers(env, sessionId),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(CALL_TIMEOUT),
  });
  const nextSession = response.headers.get("mcp-session-id") || sessionId || "";
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    const error = new Error(`Composio MCP ${response.status}: ${text.slice(0, 240)}`);
    error.status = response.status;
    throw error;
  }
  return { result: await readMessage(response, payload.id), sessionId: nextSession };
}

async function notify(env, payload, sessionId) {
  await fetch(MCP_URL, {
    method: "POST",
    headers: headers(env, sessionId),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(CALL_TIMEOUT),
  });
}

async function connect(env, force = false) {
  if (!force && session && session.expiresAt > Date.now()) return session;
  const init = await request(
    env,
    {
      jsonrpc: "2.0",
      id: "init",
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "deepseeker", version: "1.0.0" },
      },
    },
    "",
  );
  const sessionId = init.sessionId || "";
  // Composio's endpoint may be stateless; only send the header when it gave one.
  if (sessionId) {
    await notify(env, { jsonrpc: "2.0", method: "notifications/initialized" }, sessionId);
  }
  const list = await request(env, { jsonrpc: "2.0", id: "tools", method: "tools/list" }, sessionId);
  const tools = Array.isArray(list.result?.tools) ? list.result.tools.map((tool) => tool.name) : [];
  session = { id: sessionId, tools, expiresAt: Date.now() + SESSION_TTL };
  return session;
}

async function callMetaTool(env, name, args) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const current = await connect(env, attempt > 0);
    try {
      const out = await request(
        env,
        {
          jsonrpc: "2.0",
          id: `call-${Date.now().toString(36)}`,
          method: "tools/call",
          params: { name, arguments: args },
        },
        current.id,
      );
      const content = Array.isArray(out.result?.content) ? out.result.content : [];
      const text = content
        .filter((part) => part && part.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("\n")
        .trim();
      if (out.result?.isError) throw new Error(text || `${name} failed.`);
      return text;
    } catch (error) {
      // An expired MCP session answers 400/404, and Composio throttles with
      // 429/5xx. Both are worth one retry; anything else is a real failure.
      const status = error.status;
      const retryable = status === 400 || status === 404 || status === 429 || status >= 500;
      if (attempt === 0 && retryable) {
        session = null;
        continue;
      }
      console.log(`tool ${name} failed`, status || "", error instanceof Error ? error.message : String(error));
      throw error;
    }
  }
  throw new Error("Composio did not answer.");
}

function trim(text) {
  if (text.length <= MAX_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_RESULT_CHARS)}\n… (truncated)`;
}

/** Maps one model tool call onto the Composio router. */
const RUNNERS = {
  gmail_search: {
    slug: "GMAIL_FETCH_EMAILS",
    build: (args) => {
      const body = {
        query: String(args.query || "").slice(0, 300),
        max_results: clamp(args.max_results, 1, 20, 10),
        include_payload: true,
      };
      const token = String(args.page_token || "").trim().slice(0, 400);
      if (token) body.page_token = token;
      return body;
    },
  },
  gmail_read: {
    slug: "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID",
    build: (args) => ({ message_id: String(args.message_id || ""), format: "full" }),
  },
  calendar_list_events: {
    slug: "GOOGLECALENDAR_EVENTS_LIST",
    build: (args) => ({
      calendarId: args.calendar_id ? String(args.calendar_id) : "primary",
      timeMin: String(args.time_min || ""),
      timeMax: String(args.time_max || ""),
      singleEvents: true,
      orderBy: "startTime",
      maxResults: clamp(args.max_results, 1, 50, 25),
      fields: "items(id,status,summary,start,end,location,attendees,transparency),nextPageToken",
    }),
  },
  calendar_free_slots: {
    slug: "GOOGLECALENDAR_FIND_FREE_SLOTS",
    build: (args) => ({
      items: ["primary"],
      time_min: String(args.time_min || ""),
      time_max: String(args.time_max || ""),
      timezone: String(args.timezone || "Asia/Singapore"),
    }),
  },
};

/**
 * Gmail search comes back as the full Composio payload: every message with
 * labels, attachment lists and the whole MIME body. Trimmed at 9 KB that is
 * truncated JSON, which the model cannot read — so it re-reads each message
 * one call at a time and a reconciliation takes two minutes. This flattens it
 * to the fields that matter, body included, in one compact block.
 */
/** Renders Gmail messages as compact blocks the model can read directly. */
/**
 * The Gmail query a question implies.
 *
 * The router is a cheap model and often returns gmail_search with no query at
 * all, which asks Gmail for the whole mailbox: ten arbitrary messages, and no
 * answer to "do I have any unread". "Unread" and "today" are the two things an
 * inbox question almost always means, so they become the default when the
 * model did not say.
 */
export function gmailQueryFor(question, given) {
  const asked = String(question || "").toLowerCase();
  const query = String(given || "").trim();
  const parts = query ? [query] : [];
  const has = (clause) => parts.join(" ").toLowerCase().includes(clause);
  if (/\bunread\b|not\s+(?:been\s+)?read|needs? (?:a )?reply/.test(asked) && !has("is:unread")) {
    parts.unshift("is:unread");
  }
  if (/\b(today|this morning|so far today)\b/.test(asked) && !has("newer_than:") && !has("after:")) {
    parts.push("newer_than:1d");
  }
  // No query and no clue: recent mail, not the entire archive from 2007.
  if (parts.length === 0) parts.push("newer_than:30d");
  return parts.join(" ").slice(0, 300);
}

export function formatGmailMessages(messages, total, query = "") {
  const blocks = [];
  let used = 0;
  // Ask for 30 messages and you should get 30, not the twelve whose bodies
  // happened to fit. Shorten each body to fit the budget instead of dropping
  // messages: the subject and sender are what a list needs.
  const bodyLimit = Math.max(200, Math.min(1200, Math.floor(14000 / Math.max(1, messages.length)) - 180));
  for (const message of messages) {
    const body = String(
      message.messageText || message.snippet || message.preview?.body || message.body || "",
    )
      // Marketing preheaders are padded with zero-width characters; they eat
      // the whole body budget and say nothing.
      .replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    // Read state is in the labels, not in a field of its own. Without it the
    // model saw a list of messages and told the user it could not tell which
    // were unread, which is the one thing an inbox question usually asks.
    const labels = [
      ...(Array.isArray(message.labelIds) ? message.labelIds : []),
      ...(Array.isArray(message.label_ids) ? message.label_ids : []),
    ].map((label) => String(label).toUpperCase());
    const unread =
      typeof message.isUnread === "boolean" ? message.isUnread : labels.includes("UNREAD");
    const block = [
      `id: ${message.messageId || message.id || "?"}`,
      `date: ${message.messageTimestamp || message.internalDate || message.date || "?"}`,
      `from: ${message.sender || message.from || "?"}`,
      `subject: ${message.subject || "(no subject)"}`,
      ...(labels.length > 0 || typeof message.isUnread === "boolean"
      ? [`unread: ${unread ? "yes" : "no"}`]
      : []),
      `body: ${body.slice(0, bodyLimit)}`,
    ].join("\n");
    if (used + block.length > 14000) break;
    blocks.push(block);
    used += block.length;
  }
  // No "of 201": the number the API returns is the mailbox estimate, not the
  // number matching the query, so an is:unread search looked like 201 unread
  // messages. The count shown is the count that was actually read; the next
  // page token says whether more exist.
  const shown = ` (showing ${blocks.length})`;
  // The query is part of the answer: "is:unread" means every row IS unread,
  // which is how the count can be stated without a flag on each message.
  const scope = query ? `Gmail query: ${query}\n` : "";
  return `${scope}Gmail messages${shown}:\n\n${blocks.join("\n\n")}`;
}

/**
 * Composio inlines only three results and parks the rest in a sandbox file
 * ("Complete response was large … saved to /mnt/files/mex/deal.json"). Before
 * this, asking for ten messages silently produced three, so the model rebuilt
 * its answer from whatever slice happened to resurface.
 */
async function readRemoteMessages(env, filePath, want) {
  const code = [
    "import json",
    `d = json.load(open(${JSON.stringify(filePath)}))`,
    "def find(node):",
    "    if isinstance(node, dict):",
    "        m = node.get('messages')",
    "        if isinstance(m, list) and m and isinstance(m[0], dict) and ('messageId' in m[0] or 'subject' in m[0]):",
    "            return m",
    "        for value in node.values():",
    "            found = find(value)",
    "            if found:",
    "                return found",
    "    elif isinstance(node, list):",
    "        for value in node:",
    "            found = find(value)",
    "            if found:",
    "                return found",
    "    return None",
    "rows = find(d) or []",
    "keep = ['messageId', 'messageTimestamp', 'sender', 'subject', 'messageText', 'preview', 'labelIds', 'label_ids', 'labelNames', 'isUnread']",
    "out = []",
    `for row in rows[:${Math.max(1, Math.min(20, want))}]:`,
    "    item = {k: row.get(k) for k in keep if row.get(k) is not None}",
    "    if isinstance(item.get('messageText'), str):",
    "        item['messageText'] = item['messageText'][:1200]",
    "    out.append(item)",
    "print(json.dumps(out))",
  ].join("\n");

  const text = await callMetaTool(env, "COMPOSIO_REMOTE_WORKBENCH", { code_to_execute: code });
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const result = parsed?.data ?? parsed;
  const stdout = typeof result?.stdout === "string" ? result.stdout.trim() : "";
  if (!stdout) return null;
  try {
    const rows = JSON.parse(stdout);
    return Array.isArray(rows) && rows.length ? rows : null;
  } catch {
    return null;
  }
}

/** One Gmail page: messages, the token for the next page, and the total. */
async function fetchGmailPage(env, query, count, pageToken) {
  const args = { query, max_results: count };
  if (pageToken) args.page_token = pageToken;
  const text = await callMetaTool(env, "COMPOSIO_MULTI_EXECUTE_TOOL", {
    tools: [{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: RUNNERS.gmail_search.build(args) }],
    sync_response_to_workbench: false,
  });
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { messages: [], nextToken: "", total: 0, raw: text };
  }
  const entry = parsed?.data?.results?.[0]?.response;
  const payload = entry?.data ?? entry?.data_preview ?? null;
  let messages = Array.isArray(payload?.messages) ? payload.messages : [];
  const total = Number(payload?.resultSizeEstimate) || messages.length;
  const filePath = parsed?.data?.remote_file_info?.file_path;

  if (filePath && messages.length < Math.min(count, total)) {
    const full = await readRemoteMessages(env, filePath, count).catch(() => null);
    if (full) messages = full;
  }
  return { messages, nextToken: String(payload?.nextPageToken || "").trim(), total, raw: text };
}

/**
 * A Gmail search that returns the number of messages the caller asked for.
 * Gmail caps one page at 20, so a larger request pages internally: one tool
 * call, one model round, instead of burning the turn's search budget on what
 * is really a single question.
 */
async function runGmailSearch(env, args) {
  const want = clamp(args.max_results, 1, 40, 10);
  const query = String(args.query || "").slice(0, 300);
  let token = String(args.page_token || "").trim().slice(0, 400);
  const collected = [];
  const seen = new Set();
  let total = 0;
  let raw = "";

  for (let page = 0; page < 3 && collected.length < want; page += 1) {
    const got = await fetchGmailPage(env, query, Math.min(20, want - collected.length), token);
    raw = got.raw || raw;
    total = Math.max(total, got.total);
    for (const message of got.messages) {
      const id = String(message.messageId || message.id || "");
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      collected.push(message);
      if (collected.length >= want) break;
    }
    token = got.nextToken;
    if (!token) break;
  }

  if (!collected.length) return trim(raw || "(no Gmail results)");
  const rendered = formatGmailMessages(collected, Math.max(total, collected.length), query);
  return token
    ? `${rendered}\n\nnext_page_token: ${token}\nMore results exist. Call gmail_search with this token to continue; do not repeat the query.`
    : `${rendered}\n\nnext_page_token: none — this is the last page.`;
}

async function dispatchTool(env, name, args, options = {}) {
  // Test harness seam: a Worker env value is always a string, so this branch is
  // unreachable in production. It lets the turn's *loop* be tested without
  // scripting five third-party APIs.
  if (typeof env?.TOOL_OVERRIDE === "function") {
    return env.TOOL_OVERRIDE(name, args || {}, options);
  }
  if (name === "save_memory") {
    if (typeof options.saveMemory !== "function") throw new Error("Memory is not available on this Worker.");
    return options.saveMemory(args || {});
  }
  if (name === "recall_memory") {
    if (typeof options.recallMemory !== "function") throw new Error("Memory is not available on this Worker.");
    return options.recallMemory(args || {});
  }
  if (name === "web_search") return runWebSearch(env, args || {}, options.webProvider);
  if (name === "image_search") return runImageSearch(env, args || {});
  if (name === "show_map") return runShowMap(env, args || {});
  if (name === "transit_route") return runTransitRoute(env, args || {});
  if (name === "research") {
    // The mode belongs to the turn, not to the model's guessing: a deep turn
    // asks more broadly for every research call, including ones the model
    // makes itself.
    const args2 = { ...(args || {}) };
    if (options.deep === true) args2.deep = true;
    return runResearch(env, args2, options.webProvider, options);
  }
  if (name === "market") return runMarket(env, args || {});
  if (name === "wolfram") return runWolfram(env, args || {});
  if (name === "github_search") return runGithubSearch(env, args || {});
  if (name === "sg_bus_arrivals") return runBusArrivals(env, args || {});
  if (name === "cloudflare") return runCloudflare(env, args || {});
  if (name === "flight") return runFlight(env, args || {});
  if (name === "watch") return runWatch(env, args || {}, options);
  if (name === "sg_data") return runSgData(env, args || {});
  if (name === "mapbox_route") return runMapboxRoute(env, args || {});
  if (name === "read_url") return runReadUrl(env, args?.url, args?.focus);
  if (name === "run_python") return runPython(env, args);
  if (name === "create_file") {
    if (options.unreadableAttachment === true) {
      return "Refused: an attached file in this conversation could not be read, so no file can be produced from it. Do not invent its contents. Tell the user the file could not be read and ask for its text or an unprotected .docx.";
    }
    return runCreateFile(env, args);
  }
  if (name === "edit_pdf") return runEditPdf(env, args || {});
  if (name === "create_document") {
    // A document filled from an attachment nobody could read is a fabrication,
    // not a summary. Refuse it and say why, so the model asks for the content.
    if (options.unreadableAttachment === true) {
      return "Refused: an attached file in this conversation could not be read, so there is nothing to fill a document from. Do not invent its contents. Tell the user the file could not be read and ask them to paste the text or send an unprotected .docx.";
    }
    return runCreateDocument(env, args);
  }
  if (name === "generate_image") return runGenerateImage(env, args);
  if (name === "edit_image") return runEditImage(env, args);
  if (name === "gmail_search") return runGmailSearch(env, args || {});
  const runner = RUNNERS[name];
  if (!runner) throw new Error(`Unknown tool ${name}.`);
  const text = await callMetaTool(env, "COMPOSIO_MULTI_EXECUTE_TOOL", {
    tools: [{ tool_slug: runner.slug, arguments: runner.build(args || {}) }],
    sync_response_to_workbench: false,
  });
  const body = text || "(no output)";
  // A router-level failure arrives as a successful call with an error payload.
  if (/no connected account|not connected|unauthori[sz]ed|missing.*connection/i.test(body.slice(0, 400))) {
    throw new Error(
      "Google is not connected in Composio. Open app.composio.dev and connect Gmail and Google Calendar.",
    );
  }
  return trim(body);
}

/**
 * Every tool call goes through here, so every tool call is measured.
 *
 * The wrapper exists for one reason: the turn's trace must record what the tool
 * was asked, whether it worked, how long it took and how much evidence came
 * back — without every tool learning about tracing. The dispatcher below stays
 * a plain switch.
 */
export async function executeTool(env, name, args, options = {}) {
  const trace = typeof options.onTrace === "function" ? options.onTrace : null;
  const started = Date.now();
  try {
    const result = await dispatchTool(env, name, args, options);
    trace?.({
      kind: "tool",
      name,
      args: args || {},
      ok: true,
      ms: Date.now() - started,
      bytes: String(result ?? "").length,
    });
    return result;
  } catch (error) {
    trace?.({
      kind: "tool",
      name,
      args: args || {},
      ok: false,
      ms: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}


/** Used by `/v1/tools?probe=1` to prove the key and the session work. */
export async function probeTools(env) {
  const current = await connect(env, true);
  return { tools: current.tools };
}
