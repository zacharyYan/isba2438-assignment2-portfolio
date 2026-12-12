#!/usr/bin/env node
// HTTP acceptance tests for the Prisma-backed /api/resources endpoints.
// Runs against an explicitly specified local test URL (a running Docker stack
// or any reachable deployment) and cleans up every record it creates.
//
// Usage:
//   RESOURCES_TEST_URL=http://127.0.0.1:3103 node scripts/test-resources-api.mjs
//   node scripts/test-resources-api.mjs http://127.0.0.1:3103
import { setTimeout as delay } from "node:timers/promises";

const target = process.argv[2] ?? process.env.RESOURCES_TEST_URL;
if (!target) {
  console.error(
    "Usage: RESOURCES_TEST_URL=<base-url> npm run test:resources-api\n" +
      "       node scripts/test-resources-api.mjs <base-url>\n" +
      "Start the stack first, e.g.: APP_PORT=3103 docker compose up --build -d",
  );
  process.exit(1);
}
const BASE = target.replace(/\/$/, "");

let failures = 0;
function check(name, condition, detail) {
  if (condition) {
    console.log(`PASS ${name}`);
  } else {
    failures++;
    console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
  }
}

async function api(method, path, body) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { status: response.status, data };
}

const UNIQUE = `api-acceptance-${Date.now()}-${process.pid}`;
const createdIds = [];

async function createResource(payload) {
  const { status, data } = await api("POST", "/api/resources", payload);
  if (status === 201 && data?.resource?.id) {
    createdIds.push(data.resource.id);
  }
  return { status, data };
}

async function deleteQuietly(id) {
  try {
    await api("DELETE", `/api/resources/${encodeURIComponent(id)}`);
  } catch {
    // best-effort cleanup; a failure here is already visible in test output
  }
}

async function main() {
  const baseline = await api("GET", "/api/resources");
  check("GET /api/resources -> 200", baseline.status === 200);
  check(
    "GET list body is success with array",
    baseline.data?.status === "success" && Array.isArray(baseline.data?.resources),
  );
  const baselineCount = Array.isArray(baseline.data?.resources)
    ? baseline.data.resources.length
    : 0;

  const created = await createResource({
    title: `Acceptance resource ${UNIQUE}`,
    url: "https://example.com/acceptance",
    category: `Acceptance ${UNIQUE}`,
    notes: "created by test:resources-api",
    readingStatus: "reading",
    tags: ["alpha", "beta", "alpha", "  alpha  "],
  });
  check("POST valid with tags -> 201", created.status === 201, `status=${created.status}`);
  const record = created.data?.resource;
  check("POST returns an id", typeof record?.id === "string" && record.id.length > 0);
  check(
    "POST keeps category as a flat string",
    typeof record?.category === "string" && record.category === `Acceptance ${UNIQUE}`,
  );
  check(
    "POST keeps readingStatus string",
    record?.readingStatus === "reading",
  );
  check(
    "POST dedupes tags and trims/drops blanks",
    Array.isArray(record?.tags) &&
      record.tags.length === 2 &&
      record.tags.includes("alpha") &&
      record.tags.includes("beta"),
    JSON.stringify(record?.tags),
  );
  check(
    "POST returns ISO createdAt",
    typeof record?.createdAt === "string" && !Number.isNaN(Date.parse(record.createdAt)),
  );

  const noTags = await createResource({
    title: `Acceptance no-tags ${UNIQUE}`,
    url: "https://example.com/no-tags",
    category: `Acceptance ${UNIQUE}`,
    notes: "",
    readingStatus: "to-read",
  });
  check("POST valid without tags -> 201", noTags.status === 201, `status=${noTags.status}`);
  check(
    "POST without tags yields empty tags array",
    Array.isArray(noTags.data?.resource?.tags) && noTags.data.resource.tags.length === 0,
  );

  const cases = [
    {
      name: "empty title -> 400 titleEmpty",
      body: { title: "   ", url: "https://example.com/x", category: "C", readingStatus: "reading" },
      expect: { status: 400, key: "titleEmpty", field: "title" },
    },
    {
      name: "ftp url -> 400 urlFormat",
      body: { title: "T", url: "ftp://example.com/x", category: "C", readingStatus: "reading" },
      expect: { status: 400, key: "urlFormat", field: "url" },
    },
    {
      name: "space-containing url -> 400 urlFormat",
      body: { title: "T", url: "https://example.com/a b", category: "C", readingStatus: "reading" },
      expect: { status: 400, key: "urlFormat", field: "url" },
    },
    {
      name: "empty category -> 400 categoryEmpty",
      body: { title: "T", url: "https://example.com/x", category: "", readingStatus: "reading" },
      expect: { status: 400, key: "categoryEmpty", field: "category" },
    },
    {
      name: "invalid readingStatus -> 400 readingStatusInvalid",
      body: { title: "T", url: "https://example.com/x", category: "C", readingStatus: "done" },
      expect: { status: 400, key: "readingStatusInvalid", field: "readingStatus" },
    },
    {
      name: "blank tag element -> 400 tagsInvalid",
      body: { title: "T", url: "https://example.com/x", category: "C", readingStatus: "reading", tags: ["ok", "   "] },
      expect: { status: 400, key: "tagsInvalid", field: "tags" },
    },
    {
      name: "non-string tag -> 400 tagsInvalid",
      body: { title: "T", url: "https://example.com/x", category: "C", readingStatus: "reading", tags: [1] },
      expect: { status: 400, key: "tagsInvalid", field: "tags" },
    },
    {
      name: "tags not an array -> 400 invalid-types",
      body: { title: "T", url: "https://example.com/x", category: "C", readingStatus: "reading", tags: "alpha" },
      expect: { status: 400, reason: "invalid-types" },
    },
    {
      name: "unexpected field -> 400 unexpected-field",
      body: { title: "T", url: "https://example.com/x", category: "C", readingStatus: "reading", extra: 1 },
      expect: { status: 400, reason: "unexpected-field" },
    },
  ];
  for (const item of cases) {
    const { status, data } = await api("POST", "/api/resources", item.body);
    check(`${item.name} (status)`, status === item.expect.status, `status=${status}`);
    if (item.expect.key) {
      check(
        `${item.name} (error key)`,
        data?.status === "validation-error" && data?.errors?.[item.expect.field] === item.expect.key,
        JSON.stringify(data),
      );
    }
    if (item.expect.reason) {
      check(
        `${item.name} (reason)`,
        data?.status === "invalid-request" && data?.reason === item.expect.reason,
        JSON.stringify(data),
      );
    }
  }

  const rawInvalid = await fetch(`${BASE}/api/resources`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not-json",
  });
  const rawInvalidBody = await rawInvalid.json().catch(() => null);
  check("POST invalid JSON -> 400 invalid-request", rawInvalid.status === 400);
  check(
    "POST invalid JSON reason is invalid-json",
    rawInvalidBody?.status === "invalid-request" && rawInvalidBody?.reason === "invalid-json",
  );

  const unknown = `no-such-id-${UNIQUE}`;
  const getUnknown = await api("GET", `/api/resources/${unknown}`);
  check("GET unknown id -> 404", getUnknown.status === 404);
  const putUnknown = await api("PUT", `/api/resources/${unknown}`, {
    title: "T", url: "https://example.com/x", category: "C", readingStatus: "reading", tags: [],
  });
  check("PUT unknown id -> 404", putUnknown.status === 404);
  const delUnknown = await api("DELETE", `/api/resources/${unknown}`);
  check("DELETE unknown id -> 404", delUnknown.status === 404);

  if (record?.id) {
    const oldClientPut = await api("PUT", `/api/resources/${record.id}`, {
      title: `Acceptance resource ${UNIQUE} (edited)`,
      url: "https://example.com/acceptance",
      category: `Acceptance ${UNIQUE}`,
      notes: "old-client PUT without tags",
      readingStatus: "completed",
    });
    check("legacy PUT without tags -> 200", oldClientPut.status === 200, `status=${oldClientPut.status}`);
    check(
      "legacy PUT preserves existing tags",
      Array.isArray(oldClientPut.data?.resource?.tags) &&
        oldClientPut.data.resource.tags.length === 2 &&
        oldClientPut.data.resource.tags.includes("alpha") &&
        oldClientPut.data.resource.tags.includes("beta"),
      JSON.stringify(oldClientPut.data?.resource?.tags),
    );

    const replacePut = await api("PUT", `/api/resources/${record.id}`, {
      title: `Acceptance resource ${UNIQUE} (edited)`,
      url: "https://example.com/acceptance",
      category: `Acceptance ${UNIQUE}`,
      notes: "old-client PUT without tags",
      readingStatus: "completed",
      tags: ["gamma"],
    });
    check("PUT with tags array -> 200", replacePut.status === 200, `status=${replacePut.status}`);
    check(
      "PUT replaces tags with new set",
      Array.isArray(replacePut.data?.resource?.tags) &&
        replacePut.data.resource.tags.length === 1 &&
        replacePut.data.resource.tags[0] === "gamma",
      JSON.stringify(replacePut.data?.resource?.tags),
    );

    const clearPut = await api("PUT", `/api/resources/${record.id}`, {
      title: `Acceptance resource ${UNIQUE} (edited)`,
      url: "https://example.com/acceptance",
      category: `Acceptance ${UNIQUE}`,
      notes: "old-client PUT without tags",
      readingStatus: "completed",
      tags: [],
    });
    check("PUT with explicit [] -> 200", clearPut.status === 200, `status=${clearPut.status}`);
    check(
      "PUT with explicit [] clears tags",
      Array.isArray(clearPut.data?.resource?.tags) && clearPut.data.resource.tags.length === 0,
    );

    const getById = await api("GET", `/api/resources/${record.id}`);
    check(
      "GET by id matches PUT result",
      getById.status === 200 && getById.data?.resource?.id === record.id,
    );

    const del = await api("DELETE", `/api/resources/${record.id}`);
    check("DELETE created -> 200", del.status === 200);
    const afterDelete = await api("GET", `/api/resources/${record.id}`);
    check("GET deleted -> 404", afterDelete.status === 404);
    const delIndex = createdIds.indexOf(record.id);
    if (delIndex !== -1) createdIds.splice(delIndex, 1);
  }
  if (noTags.data?.resource?.id) {
    await deleteQuietly(noTags.data.resource.id);
    const idx = createdIds.indexOf(noTags.data.resource.id);
    if (idx !== -1) createdIds.splice(idx, 1);
  }

  const SHARED = `shared-cat-${UNIQUE}`;
  const parallel = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      createResource({
        title: `Concurrency ${UNIQUE} #${i}`,
        url: `https://example.com/concurrency-${i}`,
        category: SHARED,
        notes: "",
        readingStatus: "to-read",
        tags: [`shared-${UNIQUE}`],
      }),
    ),
  );
  check(
    "8 parallel POSTs with shared new category+tag all -> 201",
    parallel.every((item) => item.status === 201),
    parallel.map((item) => item.status).join(","),
  );
  check(
    "parallel POSTs all report the shared category",
    parallel.every((item) => item.data?.resource?.category === SHARED),
  );
  check(
    "parallel POSTs all report the shared tag",
    parallel.every(
      (item) =>
        Array.isArray(item.data?.resource?.tags) &&
        item.data.resource.tags.length === 1 &&
        item.data.resource.tags[0] === `shared-${UNIQUE}`,
    ),
  );

  await Promise.all(createdIds.map((id) => deleteQuietly(id)));
  await delay(200);
  const final = await api("GET", "/api/resources");
  check(
    "cleanup restores baseline count",
    final.status === 200 && final.data?.resources?.length === baselineCount,
    `baseline=${baselineCount} final=${final.data?.resources?.length}`,
  );

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall resources API acceptance tests passed");
}

main()
  .catch((error) => {
    console.error("test:resources-api crashed:", error);
    process.exit(1);
  })
  .finally(async () => {
    await Promise.all(createdIds.map((id) => deleteQuietly(id)));
  });
