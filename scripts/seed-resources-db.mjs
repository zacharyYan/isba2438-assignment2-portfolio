#!/usr/bin/env node
// Explicit, repeatable seed for the Prisma-backed resources domain. Upserts the
// committed demo samples (categories, tags, join rows) with fixed IDs inside one
// transaction, and never overwrites rows that already exist, so re-running is
// safe at any time.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const seedFile = path.join(projectRoot, "src", "data", "resource-seed.json");

const statusToDb = {
  "to-read": "TO_READ",
  reading: "READING",
  completed: "COMPLETED",
};

function fail(message) {
  console.error(`seed:resources-db: ${message}`);
  process.exit(1);
}

function isValidSeedUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function validateEntry(entry, index) {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    fail(`entry ${index} is not an object`);
  }
  if (typeof entry.id !== "string" || entry.id.length === 0) {
    fail(`entry ${index} has no id`);
  }
  if (typeof entry.title !== "string" || entry.title.trim().length === 0) {
    fail(`entry ${index} has an empty title`);
  }
  if (typeof entry.url !== "string" || !isValidSeedUrl(entry.url)) {
    fail(`entry ${index} has an invalid url`);
  }
  if (typeof entry.category !== "string" || entry.category.trim().length === 0) {
    fail(`entry ${index} has an empty category`);
  }
  if (
    entry.tags !== undefined &&
    (!Array.isArray(entry.tags) ||
      entry.tags.some((tag) => typeof tag !== "string" || tag.trim().length === 0))
  ) {
    fail(`entry ${index} has an invalid tags array`);
  }
  if (typeof entry.notes !== "string") {
    fail(`entry ${index} has non-string notes`);
  }
  if (!(entry.readingStatus in statusToDb)) {
    fail(`entry ${index} has an invalid readingStatus`);
  }
  if (
    typeof entry.createdAt !== "string" ||
    Number.isNaN(Date.parse(entry.createdAt))
  ) {
    fail(`entry ${index} has an invalid createdAt`);
  }
}

async function main() {
  const prisma = new PrismaClient();
  try {
    const parsed = JSON.parse(await readFile(seedFile, "utf8"));
    if (!Array.isArray(parsed)) fail("seed file is not an array");
    const seenIds = new Set();
    for (const [index, entry] of parsed.entries()) {
      validateEntry(entry, index);
      if (seenIds.has(entry.id)) fail(`entry ${index} has a duplicate id`);
      seenIds.add(entry.id);
    }
    let createdResources = 0;
    await prisma.$transaction(async (tx) => {
      for (const entry of parsed) {
        const category = await tx.category.upsert({
          where: { name: entry.category },
          update: {},
          create: { name: entry.category },
        });
        const existing = await tx.resource.findUnique({
          where: { id: entry.id },
          select: { id: true },
        });
        await tx.resource.upsert({
          where: { id: entry.id },
          update: {},
          create: {
            id: entry.id,
            title: entry.title,
            url: entry.url,
            notes: entry.notes,
            readingStatus: statusToDb[entry.readingStatus],
            categoryId: category.id,
            createdAt: new Date(entry.createdAt),
          },
        });
        if (!existing) createdResources += 1;
        for (const name of entry.tags ?? []) {
          const tag = await tx.tag.upsert({
            where: { name },
            update: {},
            create: { name },
          });
          await tx.resourceTag.upsert({
            where: {
              resourceId_tagId: { resourceId: entry.id, tagId: tag.id },
            },
            update: {},
            create: { resourceId: entry.id, tagId: tag.id },
          });
        }
      }
    });
    console.log(
      `seed:resources-db: transaction committed, ${createdResources} new resource(s), ${parsed.length - createdResources} already present`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error("seed:resources-db failed:", error);
  process.exit(1);
});
