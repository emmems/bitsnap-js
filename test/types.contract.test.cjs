const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const pkg = require("../package.json");

const root = path.join(__dirname, "..");
const entries = Object.values(pkg.exports).flatMap((entry) => entry.types ?? []);

test("the published types of every entry are valid and say what they should", () => {
  const files = [
    ...entries.map((file) => path.join(root, file)),
    path.join(__dirname, "backend.types.ts"),
    path.join(__dirname, "search.types.ts"),
  ];
  const program = ts.createProgram(files, {
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true,
    // With `true` a broken .d.ts file is silent and its types turn into `any`.
    skipLibCheck: false,
    strict: true,
    target: ts.ScriptTarget.ES2022,
    types: ["node"],
  });
  const problems = ts
    .getPreEmitDiagnostics(program)
    .filter((d) => !d.file?.fileName.includes("/node_modules/"))
    .map((d) => {
      const line = d.file ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : 0;
      const name = d.file ? path.relative(root, d.file.fileName) : "";
      return `${name}:${line} TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
    });
  assert.deepEqual(problems, []);
});
