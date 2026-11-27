const { readCardJson } = await import("../../webapp/src/components/markdown/cardJson.ts");
const cases = {
  plain: '{"title":"x","steps":[{"title":"a"}]}',
  trailing: '{"title":"x","steps":[{"title":"a"},]}',
  wrapped: 'Here is the flow:\n{"title":"x","steps":[{"title":"a"}]}\nDone.',
  bracesInString: '{"title":"a } b","steps":[{"title":"c"}]}',
  broken: '{"title":',
};
for (const [name, value] of Object.entries(cases)) {
  const parsed = readCardJson(value);
  console.log(`${name}=${parsed ? parsed.title ?? "?" : "null"}`);
}
