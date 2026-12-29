// Imported only by instrumented copies of the test files.
const { after } = require("node:test");
const { writeFileSync } = require("node:fs");
const path = require("node:path");

after(() => {
  if (!globalThis.__coverage__) throw new Error("No instrumented modules loaded by " + process.argv[1]);
  const file = path.join(process.env.WDA_INSTRUMENTED, `node-${process.pid}.json`);
  writeFileSync(file, JSON.stringify(globalThis.__coverage__));
});
