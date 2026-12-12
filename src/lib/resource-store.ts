import {
  Prisma,
  PrismaClient,
  ReadingStatus,
} from "@prisma/client";
import type {
  ResourceReadingStatus,
  ResourceRecord,
} from "./resource-validation";

export class ResourceNotFoundError extends Error {
  constructor(id: string) {
    super(`resource not found: ${id}`);
    this.name = "ResourceNotFoundError";
  }
}

export class DuplicateResourceIdError extends Error {
  constructor(id: string) {
    super(`duplicate resource id: ${id}`);
    this.name = "DuplicateResourceIdError";
  }
}

export type ResourceInput = {
  title: string;
  url: string;
  category: string;
  notes: string;
  readingStatus: ResourceReadingStatus;
  tags?: string[];
};

const resourceInclude = {
  category: true,
  tags: {
    include: { tag: true },
  },
} satisfies Prisma.ResourceInclude;

type ResourceWithRelations = Prisma.ResourceGetPayload<{
  include: typeof resourceInclude;
}>;

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

function getPrisma(): PrismaClient {
  if (!globalForPrisma.prisma) {
    globalForPrisma.prisma = new PrismaClient();
  }
  return globalForPrisma.prisma;
}

const statusToDb: Record<ResourceReadingStatus, ReadingStatus> = {
  "to-read": "TO_READ",
  reading: "READING",
  completed: "COMPLETED",
};

function statusToApi(status: ReadingStatus): ResourceReadingStatus {
  if (status === "READING") return "reading";
  if (status === "COMPLETED") return "completed";
  return "to-read";
}

function toRecord(row: ResourceWithRelations): ResourceRecord {
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    category: row.category.name,
    notes: row.notes,
    readingStatus: statusToApi(row.readingStatus),
    tags: row.tags
      .map((entry) => entry.tag.name)
      .sort((a, b) => a.localeCompare(b)),
    createdAt: row.createdAt.toISOString(),
  };
}

function normalizeTags(tags: string[]): string[] {
  return Array.from(
    new Set(
      tags
        .map((tag) => tag.trim())
        .filter((tag) => tag.length > 0),
    ),
  );
}

const MAX_UNIQUE_RETRIES = 3;

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

function isRecordMissing(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2025"
  );
}

export async function listResources(): Promise<ResourceRecord[]> {
  const rows = await getPrisma().resource.findMany({
    include: resourceInclude,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return rows.map(toRecord);
}

export async function getResourceById(
  id: string,
): Promise<ResourceRecord | undefined> {
  const row = await getPrisma().resource.findUnique({
    where: { id },
    include: resourceInclude,
  });
  return row ? toRecord(row) : undefined;
}

export async function createResource(
  input: ResourceInput,
): Promise<ResourceRecord> {
  const tags = normalizeTags(input.tags ?? []);
  for (let attempt = 1; attempt <= MAX_UNIQUE_RETRIES; attempt++) {
    try {
      const row = await getPrisma().resource.create({
        data: {
          title: input.title,
          url: input.url,
          notes: input.notes,
          readingStatus: statusToDb[input.readingStatus],
          category: {
            connectOrCreate: {
              where: { name: input.category },
              create: { name: input.category },
            },
          },
          tags: {
            create: tags.map((name) => ({
              tag: {
                connectOrCreate: {
                  where: { name },
                  create: { name },
                },
              },
            })),
          },
        },
        include: resourceInclude,
      });
      return toRecord(row);
    } catch (error) {
      if (isUniqueViolation(error) && attempt < MAX_UNIQUE_RETRIES) {
        continue;
      }
      throw error;
    }
  }
  throw new Error("resource create retries exhausted");
}

export async function updateResource(
  id: string,
  input: ResourceInput,
): Promise<ResourceRecord> {
  const replaceTags = input.tags !== undefined;
  const tags = normalizeTags(input.tags ?? []);
  for (let attempt = 1; attempt <= MAX_UNIQUE_RETRIES; attempt++) {
    try {
      const row = await getPrisma().$transaction(async (tx) => {
        await tx.resource.update({
          where: { id },
          data: {
            title: input.title,
            url: input.url,
            notes: input.notes,
            readingStatus: statusToDb[input.readingStatus],
            category: {
              connectOrCreate: {
                where: { name: input.category },
                create: { name: input.category },
              },
            },
          },
        });
        if (replaceTags) {
          await tx.resourceTag.deleteMany({ where: { resourceId: id } });
          for (const name of tags) {
            const tag = await tx.tag.upsert({
              where: { name },
              update: {},
              create: { name },
            });
            await tx.resourceTag.create({
              data: { resourceId: id, tagId: tag.id },
            });
          }
        }
        return tx.resource.findUnique({
          where: { id },
          include: resourceInclude,
        });
      });
      if (!row) {
        throw new ResourceNotFoundError(id);
      }
      return toRecord(row);
    } catch (error) {
      if (isRecordMissing(error)) {
        throw new ResourceNotFoundError(id);
      }
      if (isUniqueViolation(error) && attempt < MAX_UNIQUE_RETRIES) {
        continue;
      }
      throw error;
    }
  }
  throw new Error("resource update retries exhausted");
}

export async function deleteResource(id: string): Promise<ResourceRecord> {
  try {
    const row = await getPrisma().resource.delete({
      where: { id },
      include: resourceInclude,
    });
    return toRecord(row);
  } catch (error) {
    if (isRecordMissing(error)) {
      throw new ResourceNotFoundError(id);
    }
    throw error;
  }
}
