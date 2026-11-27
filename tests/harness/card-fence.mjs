const { toMdAst } = await import("../../webapp/src/services/markdown/parse.ts");

const leaked =
  'Text before.\n\n```place {"name":"Leaning Tower of Pisa","facts":["a","b"],"stat":"x"}```\n\n## Why it leans\nMore.';

const types = (ast) => ast.children.map((node) => node.type).join(",");
const ast = toMdAst(leaked, { sources: undefined, disableLink: false });
const code = ast.children.find((node) => node.type === "code");
console.log("types=" + types(ast));
console.log("lang=" + (code ? code.lang : "none"));
console.log("name=" + (code ? JSON.parse(code.value).name : "none"));

const inline = toMdAst("Use `npm run build` here.", { sources: undefined, disableLink: false });
console.log("inline=" + types(inline));
