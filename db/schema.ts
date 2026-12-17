/**
 * File: schema.ts
 * Description: Drizzle PostgreSQL schema for users (Clerk identity), boards, canvas data, tenant-scoped assets, and GC manifests.
 * Connects to: db/index.ts, lib/auth.ts, repositories/board.repository.ts, repositories/asset-gc.repository.ts
 */

import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgSchema,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const bytea = customType<{ data: Buffer; default: false }>({
  dataType() {
    return "bytea";
  },
});

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  clerkUserId: text("clerk_user_id").unique(),
  name: text("name"),
  email: text("email").notNull().unique(),
  credit: integer("credit").default(10),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const boards = pgTable("boards", {
  id: serial("id").primaryKey(),
  boardId: text("board_id").notNull().unique(),
  name: text("name"),
  userId: integer("user_id").references(() => users.id),
  createdBy: text("created_by"),
  isStarred: boolean("is_starred").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const boardData = pgTable("boardData", {
  id: serial("id").primaryKey(),
  projectId: text("board_id")
    .notNull()
    .unique()
    .references(() => boards.boardId),
  appState: jsonb("appState"),
  files: jsonb("files"),
  elements: jsonb("elements"),
  version: integer("version").notNull().default(1),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Tenant-scoped binary assets deduplicated by (tenant_id, sha256) with soft-delete grace window
export const boardAssets = pgTable(
  "board_assets",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    boardId: text("board_id").references(() => boards.boardId, {
      onDelete: "cascade",
    }),
    fileId: text("file_id").notNull(),
    storageKey: text("storage_key"),
    sha256: text("sha256"),
    byteSize: integer("byte_size").default(0).notNull(),
    mimeType: text("mime_type").notNull(),
    dataUrl: text("data_url").notNull(),
    deletedAt: timestamp("deleted_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("board_assets_tenant_sha256_idx").on(
      table.tenantId,
      table.sha256,
    ),
    index("board_assets_deleted_at_idx").on(table.deletedAt),
  ],
);

// Snapshot manifest history used by periodic mark-and-sweep GC and undo recovery
export const boardSnapshots = pgTable(
  "board_snapshots",
  {
    id: serial("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.boardId, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    storageKey: text("storage_key").notNull(),
    assetFileIds: jsonb("asset_file_ids").$type<string[]>().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("board_snapshots_board_version_idx").on(
      table.boardId,
      table.version,
    ),
  ],
);

// Element-level asset references linking boards/snapshots to tenant-scoped board_assets
export const boardAssetReferences = pgTable(
  "board_asset_references",
  {
    id: serial("id").primaryKey(),
    assetId: integer("asset_id")
      .notNull()
      .references(() => boardAssets.id, { onDelete: "cascade" }),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.boardId, { onDelete: "cascade" }),
    fileId: text("file_id").notNull(),
    elementId: text("element_id").notNull(),
    snapshotVersion: integer("snapshot_version").notNull(),
    isActive: boolean("is_active").default(true).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("board_asset_refs_board_file_el_ver_idx").on(
      table.boardId,
      table.fileId,
      table.elementId,
      table.snapshotVersion,
    ),
    index("board_asset_refs_asset_active_idx").on(
      table.assetId,
      table.isActive,
    ),
  ],
);

export const authSchema = pgSchema("auth");
export const authUsers = authSchema.table("users", {
  id: uuid("id").primaryKey(),
  email: text("email"),
});

export const userCredentials = pgTable(
  "user_credentials",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    label: text("label").notNull(),
    encryptedPayload: bytea("encrypted_payload").notNull(),
    encryptedDek: bytea("encrypted_dek").notNull(),
    nonce: bytea("nonce").notNull(),
    authTag: bytea("auth_tag").notNull(),
    encryptionVersion: integer("encryption_version").notNull().default(1),
    kmsKeyId: text("kms_key_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("user_credentials_user_provider_idx").on(
      table.userId,
      table.provider,
    ),
  ],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Board = typeof boards.$inferSelect;
export type NewBoard = typeof boards.$inferInsert;
export type BoardData = typeof boardData.$inferSelect;
export type NewBoardData = typeof boardData.$inferInsert;
export type BoardAsset = typeof boardAssets.$inferSelect;
export type BoardSnapshot = typeof boardSnapshots.$inferSelect;
export type BoardAssetReference = typeof boardAssetReferences.$inferSelect;
export type UserCredential = typeof userCredentials.$inferSelect;
export type NewUserCredential = typeof userCredentials.$inferInsert;
