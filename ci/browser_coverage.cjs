// Build an instrumented copy of our own source. Never modify the distributed panel.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { build } = require("esbuild");
const { createCoverageMap } = require("istanbul-lib-coverage");
const { createInstrumenter } = require("istanbul-lib-instrument");
const { createContext } = require("istanbul-lib-report");
const reports = require("istanbul-reports");

async function run(staging) {
  const coverage = createCoverageMap();
  const sources = new Map();
  fs.mkdirSync(path.join(staging, "frontend"));
  fs.copyFileSync("frontend/package.json", path.join(staging, "frontend", "package.json"));
  fs.copyFileSync("frontend/units.json", path.join(staging, "frontend", "units.json"));
  for (const file of fs.readdirSync("frontend").filter((name) => name.endsWith(".js"))) {
    const filename = path.resolve("frontend", file);
    const instrument = createInstrumenter({ esModules: true, compact: false });
    sources.set(filename, instrument.instrumentSync(fs.readFileSync(filename, "utf8"), filename));
    fs.writeFileSync(path.join(staging, "frontend", file), sources.get(filename));
    coverage.addFileCoverage(instrument.lastFileCoverage());
  }
  await build({
    entryPoints: ["frontend/panel.js"],
    outfile: path.join(staging, "web-data-assistant-panel.js"),
    bundle: true,
    target: "es2022",
    supported: { "template-literal": false },
    plugins: [
      {
        name: "coverage",
        setup(build) {
          build.onLoad({ filter: /\.js$/ }, ({ path }) =>
            sources.has(path) ? { contents: sources.get(path) } : undefined,
          );
        },
      },
    ],
  });
  const entry = "web-data-assistant-panel-entry.js";
  fs.copyFileSync(
    path.join("custom_components/web_data_assistant/frontend", entry),
    path.join(staging, entry),
  );
  const runTests = (args) => {
    const result = spawnSync(process.execPath, args, {
      env: { ...process.env, WDA_INSTRUMENTED: staging },
      stdio: "inherit",
    });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exitCode = result.status ?? 1;
  };

  // Keep the relative module imports used by node:test. Both runners exercise
  // the same instrumented source files with the same original filenames.
  const tests = path.join(staging, "tests_frontend");
  fs.cpSync("tests_frontend", tests, { recursive: true });
  fs.mkdirSync(path.join(staging, "tests"));
  fs.copyFileSync("tests/reading_cases.json", path.join(staging, "tests/reading_cases.json"));
  // --require also runs in node:test's coordinator, which has no instrumented
  // modules. Load the hook only in the private copy of each actual test file.
  fs.copyFileSync("ci/node_coverage.cjs", path.join(staging, "node_coverage.cjs"));
  const files = fs.readdirSync(tests).filter((file) => file.endsWith(".test.mjs"));
  for (const file of files) {
    fs.appendFileSync(path.join(tests, file), '\nimport "../node_coverage.cjs";\n');
  }
  runTests(["--test", ...files.map((file) => path.join(tests, file))]);
  const nodeReports = fs.readdirSync(staging).filter((file) => /^node-\d+\.json$/.test(file));
  if (!files.length || nodeReports.length !== files.length) {
    throw new Error(
      `Received ${nodeReports.length} coverage reports for ${files.length} Node test files`,
    );
  }
  runTests([
    require.resolve("@playwright/test/cli"),
    "test",
    "--reporter=list",
    ...process.argv.slice(2),
  ]);
  for (const file of fs.readdirSync(staging).filter((file) => file.endsWith(".json"))) {
    coverage.merge(JSON.parse(fs.readFileSync(path.join(staging, file), "utf8")));
  }
  const context = createContext({ dir: "coverage/browser", coverageMap: coverage });
  for (const type of ["text", "html", "json", "json-summary"]) reports.create(type).execute(context);
}

const staging = fs.mkdtempSync(path.join(os.tmpdir(), "wda-coverage-"));
run(staging).finally(() => fs.rmSync(staging, { recursive: true, force: true }));
