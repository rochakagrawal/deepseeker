/**
 * One capability registry.
 *
 * Capabilities used to be described in four places (TOOLKIT, ACTION_TOOLS,
 * policy CAPABILITIES, plan presentation). This module is the single source:
 * a capability names its tools, its settings group, its presentation and
 * whether it is a do-tool that survives a "no lookup" verdict.
 */

export const CAPABILITIES = {
  flight: { group: "web", tools: ["flight", "research", "read_url", "web_search"], presentation: "flight" },
  transit_route: { group: "web", tools: ["transit_route", "show_map"], presentation: "route" },
  mapbox_route: { group: "web", tools: ["mapbox_route", "show_map"], presentation: "route" },
  show_map: { group: "web", tools: ["show_map", "image_search"], presentation: "map" },
  research: { group: "web", tools: ["research", "read_url", "web_search", "image_search"], presentation: "text" },
  market: { group: "web", tools: ["market", "wolfram"], presentation: "text" },
  wolfram: { group: "web", tools: ["wolfram"], presentation: "text" },
  gmail_search: { group: "gmail", tools: ["gmail_search", "gmail_read"], presentation: "text" },
  calendar_list_events: { group: "calendar", tools: ["calendar_list_events", "calendar_free_slots"], presentation: "text" },
  github_search: { group: "code", tools: ["github_search", "read_url"], presentation: "text" },
  sg_bus_arrivals: { group: "web", tools: ["sg_bus_arrivals"], presentation: "text" },
  sg_data: { group: "web", tools: ["sg_data"], presentation: "text" },
  cloudflare: { group: "code", tools: ["cloudflare"], presentation: "text" },
  document: { group: "code", tools: ["create_document", "edit_pdf", "create_file", "research", "read_url", "web_search"], presentation: "document" },
  image: { group: "image", tools: ["generate_image", "edit_image"], presentation: "image" },
  watch: { group: "web", tools: ["watch"], presentation: "text" },
  none: { group: "", tools: [], presentation: "text" },
};

/** Tools that DO something, so they survive a "no lookup needed" verdict. */
export const ACTION_TOOLS = new Set([
  "create_document",
  "create_file",
  "generate_image",
  "edit_image",
  "run_python",
  "save_memory",
  "show_map",
]);

/** The router's toolkit: the tools a decided capability may use. */
export const TOOLKIT = Object.fromEntries(
  Object.entries(CAPABILITIES).map(([id, capability]) => [id, capability.tools]),
);

/** Capability that a routed tool name belongs to, for audits. */
export const capabilityForTool = (tool) =>
  Object.entries(CAPABILITIES).find(([, capability]) => capability.tools.includes(tool))?.[0] || "none";
