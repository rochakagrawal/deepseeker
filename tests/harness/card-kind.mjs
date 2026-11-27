const { cardKind } = await import("../../webapp/src/components/markdown/cardKind.ts");
console.log("transit=" + cardKind('{"from":"A","to":"B","options":[{"legs":[]}]}'));
console.log("flight=" + cardKind('{"flight":"AI2381","status":"Landed"}'));
console.log("chart=" + cardKind('{"labels":["a","b"],"values":[1,2]}'));
console.log("architecture=" + cardKind('{"title":"x","layers":[{"name":"L","items":[]}]}'));
console.log("plain=" + cardKind('{"hello":"world"}'));
console.log("marker=" + cardKind('TRANSITBLOCK:{"from":"A","to":"B","options":[]}'));
