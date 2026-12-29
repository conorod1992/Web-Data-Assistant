import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkedHeaders,
  dayLink,
  httpAddress,
  parseCurl,
  rawHeaders,
  request,
} from "../frontend/request.js";

const url = "https://example.test/data";

test("literal cURL quoting, line continuation, flags and headers", () => {
  assert.deepEqual(
    parseCurl(
      "curl.exe --url=" +
        url +
        " -L --silent --compressed \\\r\n" +
        ' -A"Test Client" -H"X-Note: a\\"b\\$c\\q" --header=\'X-Amount: $4\' --json=\'{"v":1}\'',
    ),
    {
      url,
      method: "POST",
      headers: [
        ["User-Agent", "Test Client"],
        ["X-Note", 'a"b$c\\q'],
        ["X-Amount", "$4"],
      ],
      body_format: "json",
      payload: '{"v":1}',
      verify_ssl: true,
    },
  );
  assert.equal(parseCurl("curl " + url + " -H X-Note:one\\ two").headers[0][1], "one two");
  assert.equal(parseCurl("curl --url " + url).method, "GET");
  assert.equal(parseCurl("curl " + url + " --data-raw @literal").payload, "@literal");
});

test("cURL keeps explicit media types and differentiates forms from JSON", () => {
  for (const [args, format] of [
    ["-dkey=value", "form"],
    ["-XPOST -d'{}'", "auto"],
    ["--data-binary '[]' -H'content-type: application/vnd.api+json'", "json"],
    ["-H'Content-Type: application/json' --data '{}'", "json"],
    ["-dabc -H'Content-Type: application/x-www-form-urlencoded'", "form"],
    ["-dabc --header 'content-type: text/plain'", "custom"],
  ])
    assert.equal(parseCurl("curl " + url + " " + args).body_format, format, args);
});

test("ambiguous or executable cURL syntax never becomes a request", () => {
  const cmd = "curl " + url + " ";
  for (const [input, reason] of [
    ["", /Start with curl/],
    ["wget " + url, /Start with curl/],
    [cmd + "\\", /Incomplete escape/],
    [cmd + "'", /Close the quoted/],
    [cmd + '-H "Key: $TOKEN"', /Substitutions/],
    [cmd + "; echo", /literal/],
    [cmd + "-X", /Missing option/],
    [cmd + "--header oops", /literal headers/],
    [cmd + "-H @file:secret", /literal headers/],
    [cmd + "-d @file", /File references/],
    [cmd + "-d a -d b", /multiple request bodies/],
    [cmd + url, /one address/],
    [cmd + "--insecure", /Unsupported option/],
    [cmd + "-XGET -dabc", /GET without a body/],
    [cmd + "--request=DELETE", /GET without a body/],
    ["curl ftp://example.test", /HTTP or HTTPS/],
  ])
    assert.throws(() => parseCurl(input), reason, input);
});

test("normalize header rows and reject ambiguous transport data", () => {
  assert.deepEqual(
    checkedHeaders([
      ["", ""],
      [" Name ", "value"],
    ]),
    { Name: "value" },
  );
  assert.deepEqual(rawHeaders('{"X":4,"Y":null}'), [
    ["X", "4"],
    ["Y", "null"],
  ]);
  for (const raw of ["null", "[]", "false", "{", '{"X":{}}', '{"a":"1","A":"2"}'])
    assert.throws(() => rawHeaders(raw), /Header/);
  for (const row of [
    ["", "v"],
    ["A", "x\r\nB: y"],
    ["X X", "hi"],
    ["Content-Length", "0"],
    ["Transfer-Encoding", "chunked"],
  ])
    assert.throws(() => checkedHeaders([row]), /header/);
});

test("reject malformed URLs and incomplete or invalid request bodies", () => {
  for (const address of ["https://[bad", "https://{today}/", "file:///test", "//host"])
    assert.equal(httpAddress(address), false);
  const form = {
    source_name: "Site",
    headers: [],
    method: "POST",
    body_format: "json",
    url,
    verify_ssl: true,
  };
  assert.throws(() => request({ ...form, source_name: " " }), /source name/);
  assert.throws(() => request({ ...form, url: "not-an-address" }), /valid HTTP/);
  assert.throws(() => request({ ...form, payload: "{" }), /valid JSON/);
  assert.deepEqual(request({ ...form, body_format: "auto" }), {
    method: "POST",
    url,
    headers: {},
    verify_ssl: true,
  });
  assert.deepEqual(request({ ...form, method: "GET", payload: "leftover" }), {
    method: "GET",
    url,
    headers: {},
    verify_ssl: true,
  });
});

test("dated URLs use the HA time zone across a year boundary", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-01-01T00:30:00Z") });
  const path = url + "/{yyyy}/{mm}/{dd}?date={today}&repeat={today}";
  const render = (time_zone) => dayLink(path, { config: { time_zone } });
  assert.equal(render("America/New_York"), url + "/2025/12/31?date=2025-12-31&repeat=2025-12-31");
  assert.equal(render("Europe/Dublin"), url + "/2026/01/01?date=2026-01-01&repeat=2026-01-01");
});
