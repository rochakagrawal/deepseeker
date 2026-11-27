/**
 * A forced tool choice must name a tool that is actually offered.
 *
 * The globe toggle asks for a web search: the turn then forces
 * `tool_choice: {type:"function", function:{name:"web_search"}}`. The router,
 * deciding independently, may have narrowed the round to a toolkit without
 * web_search — a market lookup, or no tools at all. The provider then rejects
 * the whole request:
 *
 *   invalid_request_error: tool_choice function `web_search` was not found in
 *   the available tools
 *
 * That is a hard failure the user sees instead of an answer, so the choice is
 * checked against what is being offered. Nothing else about the turn changes:
 * if the tool is there it stays forced.
 */
export function safeToolChoice(toolChoice, offeredTools) {
  if (!toolChoice || typeof toolChoice !== "object") return toolChoice || "auto";
  const name = toolChoice.function?.name;
  if (!name) return "auto";
  const names = new Set(
    (offeredTools || [])
      .map((tool) => tool?.function?.name || tool?.name)
      .filter(Boolean),
  );
  return names.has(name) ? toolChoice : "auto";
}
