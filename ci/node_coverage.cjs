// Preloaded only by the instrumented node:test children.
const { after } = require("node:test");
const { writeFileSync } = require("node:fs");
const path = require("node:path");

after(() => {
  const file = path.join(process.env.WDA_INSTRUMENTED, `node-${process.pid}.json`);
  writeFileSync(file, JSON.stringify(globalThis.__coverage__));
});
