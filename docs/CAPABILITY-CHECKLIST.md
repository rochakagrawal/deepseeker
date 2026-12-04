# DeepSeeker capability checklist

The capability registry lists routes, tools, and permissions. This checklist records the outcomes a person should be able to get, the verification available today, and the gaps to cover before describing a capability as equivalent. The scope is the research and visual assistant described here. The public [ChatGPT capabilities overview](https://help.openai.com/en/articles/9260256-chatgpt-capabilities-overview) is a reference for expected behaviors.

## Research and answers

| Capability | What a release should demonstrate | DeepSeeker evidence and gaps |
| --- | --- | --- |
| Quick explanations | Answer a simple stable question directly and follow a one-sentence instruction. Measure time until the first visible text. | Production CPU and ice examples completed without research. Provider latency varied across the examples. Keep a quick case in every release check. |
| Multi-part public research | Resolve the right entity, cover each requested item, and use citations supported by retrieved passages. State the specific unresolved item when evidence is missing. | Production SQLite/PostgreSQL comparison and mocked missing-source, writer repair, and citation tests. Needs a broader set of frozen source packets and evaluations of answer usefulness. |
| Follow-ups | Carry forward the subject and relevant details. Refresh facts when the user asks what changed. | Explicit freshness regression and persisted-turn tests. Needs more real examples of ambiguous references and changes in topic. |
| Answer order and format | Follow a requested format, including where a recommendation goes. | The live comparison answered the factual questions but put its recommendation first. Keep this as an open instruction-following case. |
| Interruptions | Keep what was written, mark a partial answer, and avoid duplicating it when the client reconnects. | Stepped turns and partial-answer replay tests. |

## Photos and visuals

| Capability | What a release should demonstrate | DeepSeeker evidence and gaps |
| --- | --- | --- |
| Uploaded photo understanding | Identify visible features and ask for the most useful view if a mounting point or other physical feature is uncertain. | Writer handoff and uncertainty fixtures. The doorbell trace was retrieved, but the original photos are still needed for a faithful replay and accuracy grading. |
| Reference image retrieval | Find the correct entity, show a useful image when requested, and keep irrelevant galleries out of text answers. | Film poster and photo routing tests, plus a live film synopsis replay. |
| Diagram rendering | Render a requested chart or diagram from structured output. Test labels, order, and factual correctness. | Existing chart, flow, architecture, and Mermaid renderers. An automatic photo-derived schematic needs its own acceptance case. |
| Photo annotation | Preserve the uploaded photo, select the correct attachment, and draw circles, arrows, or labels over confirmed locations. | Annotation pipeline fixtures test attachment selection, coordinate validation, and the final output. Exact placement on real photos still needs visual grading. |
| Image creation and editing | Route explicit generation and edit requests to the enabled provider and verify the returned image addresses the request. | Existing route and tool fixtures. These checks are separate from SVG annotation. |

## Files, data, and connected tools

| Capability | What a release should demonstrate | DeepSeeker evidence and gaps |
| --- | --- | --- |
| Files and document output | Read a supported attachment, report unreadable pages, and produce a usable requested file. | Office and PDF fixtures, attachment-state tests, and document writer tests. Needs live checks with scanned, rotated, and image-heavy files. |
| Tables, charts, and calculations | Reproduce reference numbers and render legible labels and units. | Claims, chart, and calculation fixtures. Needs representative spreadsheet-to-answer checks with reference totals. |
| Connected tools and permissions | Perform only authorized lookups and actions. Provide a useful answer if a tool is unavailable. | Policy and tool-availability tests. Needs end-to-end fixtures per enabled connector. |
| Memory and preferences | Recall a saved preference and apply it to a suitable follow-up without overwriting newer direction. | Memory and context paths exist. Needs a repeatable scenario across separate turns and client surfaces. |

## Release practice

- Run the repository checks, then exercise a quick answer, a multi-part research answer, and one representative photo turn on the actual release.
- Judge task completion, source support, instruction-following, time to first visible text, and recovery. Presence of a route, a tool call, or a card alone is insufficient.
- Add real failures as anonymized fixtures when the necessary inputs are available. For the doorbell case, retain the original views in sequence, record the confirmed mounting holes, and check that the system requests the detached plate before giving drilling advice.
- Compare writers on the same prompts and frozen evidence before treating a preference as a model-quality result.

## Comparison with ChatGPT

This compares observable workflows as of 2 December 2026. ChatGPT feature availability varies by plan and surface. DeepSeeker's engine can support a capability while a particular provider, client, or release still needs verification.

| Capability | ChatGPT workflow | DeepSeeker today | Remaining work |
| --- | --- | --- | --- |
| Direct answers and explanations | Answer short questions directly and adapt depth to intent. | Direct and staged paths exist. Quick live prompts completed without research. | Check first-text latency and requested length across several runs and writers. |
| Writing, editing, and formatting | Draft, revise, summarize, translate, and follow requested formats. | Selectable writer, presentation plans, and answer revision. | Check ordering, formatting, and edits that must preserve untouched content. |
| Web search and citations | Answer current questions with cited sources. | Search, page reads, grounding checks, and inline citations where verified. | Grade citation coverage and freshness on a fixed set of dated questions. |
| Deep research | Gather across several sources and synthesize a cited deliverable. | Bounded multi-step research with a pre-writer coverage check and one targeted gap lookup. | Compare factual completeness and handling of conflicts on frozen evidence. |
| Conversation continuity | Resolve references to earlier turns and carry instructions forward. | Recent context, summaries, and some evidence digests. | Add reference, correction, and explicit topic-switch cases. |
| Memory | Maintain selected preferences across sessions. | Profile and memory tools exist. | Verify preference updates, deletion, and scope across client surfaces. |
| Photo understanding | Interpret uploaded photos, charts, diagrams, and screenshots. | Vision input plus a text description for a text-only writer. | Verify real images with varied angles, labels, and ambiguity. |
| Photo follow-ups | Continue reasoning about photos across turns. | Explicit references such as “previous photo” reuse the latest user photo batch in the same chat. New attachments take precedence. | Test multiple batches and ambiguous references on the live Mac and web clients. |
| Photo markup | Show a location on the supplied image when the task calls for it. | Circles, arrows, and labels are rendered over the original photo when the writer can see pixels. | Grade placement on real originals, including the doorbell sequence. |
| Image retrieval | Retrieve visual references where useful. | Search-backed pictures and a single film poster for supported synopsis requests. | Verify that ambiguous names resolve to the correct subject. |
| Image creation and transformation | Generate or edit images from instructions. | Optional provider-routed generate and edit tools. | Run fidelity checks on edits of user images before claiming equivalent results. |
| Diagrams and charts | Visualize a process, comparison, or dataset. | Structured cards and Mermaid rendering. | Add an acceptance case for a schematic derived from an uploaded photo. |
| File input and output | Read supported files and create editable deliverables. | PDF and Office extraction, plus PDF, DOCX, and PPTX generation. | Verify scanned page recovery, multi-file attribution, and editable exports. |
| Data analysis | Analyze uploaded datasets, run calculations, and produce charts. | Calculation and Python tools, file ingestion, and chart rendering. | Add a spreadsheet-to-answer fixture with known totals, chart labels, and a reproducible output. |
| Voice | Converse hands-free with speech input and output. | Speech-to-text and read-aloud paths. | Continuous voice conversation and live camera or screen sharing are separate features. |
| Connected apps | Work with authorized external sources and actions. | Selected tools for Gmail, Calendar, GitHub, and other services. | Verify permission boundaries per connector. A broad app directory would be separate work. |
| Projects | Group chats, shared files, and instructions for a sustained task. | Chat history and profiles. | Shared project files and project-scoped instructions need a dedicated design and isolation tests. |
| Collaborative editing workspace | Edit documents or code alongside the assistant. | Chat, generated files, and file previews. | A shared editable workspace requires a separate editor and revision model. |
| Scheduled tasks | Run supported reminders or recurring work. | Specialized watches such as flight alerts. | General schedules need authorization, persistence, and reliable delivery. |
| Custom assistants | Configure a task-specific assistant and select its tools and knowledge. | Profiles and configurable models and tools. | Reusable assistant definitions, their knowledge, and distribution are separate features. |
| Resume and recovery | Continue or recover a turn after an interruption. | Durable turn state, replay, and partial-answer status. | Verify reload, reconnect, cancellation, and retry on the supported clients. |

### Next release gates

1. **Research and quick answers.** Run `node bench/run.mjs quick` to verify the known direct answer and no tool calls. Add frozen multi-part research examples to grade claims, source coverage, and requested answer order. The runner now checks completion and compares the final streamed text with the saved reply.
2. **Photos and document analysis.** Use an anonymized photo sequence and a spreadsheet with known totals. Score where marks actually land and whether each answer follows the supplied evidence. Start with the original doorbell photos when available.
3. **New product surfaces.** Scope projects, an editable workspace, general schedules, continuous voice, and custom assistant sharing as separate deliverables. Their storage, permissions, and client behavior need their own acceptance tests.

### Temporary chat design

Use an explicit temporary session with its transcript held in client memory and excluded from history, local backups, and sync. The server must enforce the mode independently, including skipping saved preferences, history retrieval, memory tools, title generation, conversation writes, and transcript-bearing logs. Reuse the streaming protocol, but start with live-stream-only execution and no background resume. Require the temporary flag on every request and reject a persisted conversation ID in temporary mode.

Start with text and supplied text excerpts. Uploads, generated downloads, and tools that write to an external service have separate persistence lifecycles. Enable them only after those lifecycles are covered by the feature's retention rules. Explain that provider handling is governed by the provider, and distinguish the app's retention behavior from it.

Release tests must show that a temporary chat retains context while open, never appears in either client's history, leaves no transcript in conversation or turn records after close, cannot create or retrieve memories, and cannot accidentally attach itself to an existing saved chat.
