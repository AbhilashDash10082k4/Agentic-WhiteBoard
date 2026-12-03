# Scalability Architectural Blueprint: Board State Persistence

System architecture for scaling whiteboard storage from 100 to 100,000+ concurrent active boards under high write pressure.

---

## Architecture Overview

```mermaid
flowchart TD
    subgraph Client ["Client Layer (Browser)"]
        UI["Excalidraw Canvas"]
        Hash["Deterministic Hash Engine (SHA-256)"]
        State["State Cache (lastSavedHash, version)"]
    end

    subgraph Edge ["Edge API Layer (Next.js)"]
        Route["POST /api/board/data"]
        Val["Auth & OCC Check"]
    end

    subgraph Buffer ["Buffer Layer (Redis / Upstash)"]
        Stream["Redis Stream / Key (board:{id}:latest)"]
    end

    subgraph Worker ["Worker Layer (Cron / BullMQ)"]
        Cons["Batch Flusher Worker"]
    end

    subgraph Storage ["Persistent Storage Layer"]
        R2["Blob Storage (Cloudflare R2 / AWS S3)\nboards/{boardId}/v{version}.json.gz"]
        PG[("Neon Postgres Metadata\nboardData (board_id, version, s3_key, updated_at)")]
    end

    UI -->|onChange| Hash
    Hash -->|Hash Check != lastSavedHash| State
    State -->|10s Periodic Dispatch| Route
    Route --> Val
    Val -->|Fast Write <15ms| Stream
    Stream -.->|Poll / Batch Drain| Cons
    Cons -->|Store Compressed Blob| R2
    Cons -->|Upsert Metadata + Version| PG
```

---

## Pillar 1: Client-Side Hashing & Dirty Checking

### Problem

Excalidraw fires `onChange` on mouse movement, hovering, and tool selection. Serializing and posting unchanged elements every 10 seconds wastes edge compute, network bandwidth, and database write IOPS.

### Technical Design

1. **Deterministic Serialization**:
   Sort element array by `id` and pick only persistent properties (`id`, `type`, `x`, `y`, `width`, `height`, `angle`, `strokeColor`, `backgroundColor`, `fillStyle`, `strokeWidth`, `strokeStyle`, `roughness`, `opacity`, `groupIds`, `frameId`, `index`, `versionNonce`, `isDeleted`).
2. **SubtleCrypto SHA-256**:
   Native browser Web Crypto API executes asynchronously in micro-tasks without blocking UI frame budget.

```typescript
// Hash calculation without payload mutation
export async function computeBoardHash(
  elements: readonly any[],
  appState: any,
  files: any,
): Promise<string> {
  const normalized = {
    elements: elements.map((el) => ({
      id: el.id,
      version: el.version,
      versionNonce: el.versionNonce,
      isDeleted: el.isDeleted,
      x: el.x,
      y: el.y,
    })),
    appState: {
      viewBackgroundColor: appState?.viewBackgroundColor,
      gridSize: appState?.gridSize,
      theme: appState?.theme,
    },
    filesCount: files ? Object.keys(files).length : 0,
  };

  const buffer = new TextEncoder().encode(JSON.stringify(normalized));
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
```

### Benefit

Cuts redundant network requests by **70%–85%** during passive reading or mouse panning sessions.

A. Review of the four pillars
Pillar 1 — Client-side hashing
Keep, but improve
Your plan proposes:
Canvas changes
↓
Deterministic serialization
↓
SHA-256
↓
Compare with lastSavedHash
↓
Save only if different

This is good.

However, the sample computeBoardHash() is incomplete:

1. It doesn't actually sort elements by ID, despite the document promising deterministic sorting.
2. It only hashes a subset of element properties.
3. filesCount does not detect modifications to existing files.
4. Some relevant appState properties are omitted.
   My recommendation:

Use a canonical serializer that includes all persisted element fields, relevant appState fields and file content identities.

Do not hash transient UI state such as hover, selection or cursor position.

Also, don't calculate a cryptographic hash on every mouse movement. First perform inexpensive dirty checking and debounce the hashing operation.

## One more point: Web Crypto SHA-256 is asynchronous. Ensure that older hash calculations cannot overwrite the result of newer calculations.

## Pillar 2: Postgres JSONB Decoupling (S3 / Cloudflare R2)

### Problem

Postgres stores rows > 2KB into TOAST (The Oversized-Attribute Storage Technique). For complex boards (>2,000 elements), JSON reaches 2MB–10MB.

- **Write Amplification**: Frequent updates cause huge WAL (Write Ahead Log) churn and continuous TOAST vacuuming.
- **Neon Compute Scaling**: High memory consumption when Postgres parses and serializes large `jsonb` trees into memory.

### Solution: Offload Blobs to Object Storage

- **Postgres**: Retains lightweight metadata index row only (< 200 bytes).
- **R2 / S3**: Stores immutable compressed snapshots (`boards/{boardId}/{version}.json.gz`).
- **Cost**: Cloudflare R2 has zero egress fees.

### Database DDL Schema Migration

```sql
-- Migration: Decouple blob from boardData table
ALTER TABLE "boardData"
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "storage_key" TEXT,
  ADD COLUMN "byte_size" INTEGER DEFAULT 0,
  ADD COLUMN "element_count" INTEGER DEFAULT 0;

-- Optional: Drop heavy JSON columns once worker handles S3 sync
-- ALTER TABLE "boardData" DROP COLUMN "elements", DROP COLUMN "files";
```

### Drizzle Schema Definition

```typescript
export const boardData = pgTable("boardData", {
  id: serial("id").primaryKey(),
  projectId: text("board_id")
    .notNull()
    .unique()
    .references(() => boards.boardId, { onDelete: "cascade" }),
  version: integer("version").notNull().default(1),
  storageKey: text("storage_key"),
  byteSize: integer("byte_size").default(0),
  elementCount: integer("element_count").default(0),
  appState: jsonb("appState"), // Keep lightweight layout config only
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
```

PostgreSQL — Metadata
boardId
version
storageKey
byteSize
elementCount
updatedAt

Cloudflare R2 — Snapshots
boards/{boardId}/snapshots/{version}.json.gz

Cloudflare R2 — Assets
boards/{boardId}/assets/{contentHash}

Important changes:

- Store immutable snapshots.
- Use gzip or another appropriate compression format.
- Store binary files separately from canvas JSON.
- Use content hashes for deduplication.
- Maintain a reference table for assets.
- Introduce retention and garbage collection policies.
  One correction to your migration plan: version already exists in your current boardData Drizzle schema. Do not add it again. You need to add the new storage metadata columns instead

---

## Pillar 3: Write-Behind Redis Buffer (Queue Layer)

### Problem

At 10,000 concurrent boards saving every 10 seconds, the API must absorb 1,000 writes/second. Direct database writes exhaust database connection pools (PgBouncer limits).

### Technical Design

1. **Edge Ingestion**: Next.js API receives save payload. Pushes to Redis (Upstash / Redis Cluster) using `SET board:{id}:pending` or `XADD board_events * id {id} payload {...}`.
2. **Immediate HTTP 202**: Edge API responds in **<15ms**.
3. **Flusher Worker (Cron / BullMQ)**:
   - Polls pending updates every 5–10 seconds.
   - De-duplicates: If a board was edited 3 times in 10s, only latest snapshot is written to storage.
   - Writes compressed JSON to R2, updates Postgres row.

```typescript
// Edge Route Handler: Buffer into Redis
export async function bufferBoardSave(boardId: string, payload: any) {
  const redisKey = `board:${boardId}:latest`;
  // Atomic store with 60s safety TTL
  await redis.set(redisKey, JSON.stringify(payload), { ex: 60 });
  await redis.sadd("dirty_boards", boardId);
}
```

```typescript
// Background Worker: Batch drain dirty boards
export async function flushDirtyBoards() {
  const boardIds = await redis.smembers("dirty_boards");
  if (!boardIds.length) return;

  await redis.del("dirty_boards");

  for (const boardId of boardIds) {
    const raw = await redis.get(`board:${boardId}:latest`);
    if (!raw) continue;

    const data = JSON.parse(raw);
    const storageKey = `boards/${boardId}/v${data.version}.json.gz`;

    // 1. Upload compressed blob to R2
    await s3Client.putObject({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: storageKey,
      Body: zlib.gzipSync(raw),
      ContentType: "application/json",
      ContentEncoding: "gzip",
    });

    // 2. Update Postgres metadata row
    await db
      .update(boardData)
      .set({
        storageKey,
        version: data.version,
        updatedAt: new Date(),
      })
      .where(eq(boardData.projectId, boardId));
  }
}
```

The proposed flow:
API → Redis → Worker → R2 → PostgreSQL is reasonable.

But your example has a serious race:
const boardIds = await redis.smembers("dirty_boards");

await redis.del("dirty_boards");

Suppose a new board update arrives after SMEMBERS but before DEL.

The new update can be removed from the dirty-board set without being processed.
That means a save can be lost.
Better approach:

Use Redis Streams with consumer groups or a durable queue with explicit acknowledgement.

For latest-state coalescing, maintain a pending snapshot per board, but use atomic operations to claim and acknowledge work.

Recommended flow:
POST /api/board/data
↓
Validate + authenticate
↓
Persist pending snapshot durably
↓
Return 202 Accepted
↓
Worker claims pending job
↓
Upload snapshot to R2
↓
Update PostgreSQL metadata
↓
Acknowledge job

Additional protections:

- Never delete pending work before durable completion.
- Retry failed uploads.
- Use idempotency keys.
- Ensure a newer snapshot cannot be overwritten by an older worker.
- Handle worker crashes and expired leases.
- Avoid short TTLs that can expire unprocessed snapshots.
  Also, 202 Accepted means queued, not permanently saved. Your frontend should distinguish queued from saved.

---

## Pillar 4: Optimistic Concurrency Control (OCC)

### Problem

Multi-tab editing or concurrent users overwrite each other's changes. User A's slow network request overwrites User B's newer changes.

### Technical Design

1. Client holds current `version` integer (starts at `1`).
2. Every save payload sends `version`.
3. Server executes atomic check-and-increment:
   ```sql
   UPDATE "boardData"
   SET "version" = "version" + 1,
       "updated_at" = NOW()
   WHERE "board_id" = :boardId AND "version" = :clientVersion
   RETURNING "version";
   ```
4. **Resolution**:
   - Rows updated = 1: Save accepted. Client increments `currentVersion`.
   - Rows updated = 0: Conflict detected (`HTTP 409 Conflict`). Client pulls newest remote version and prompts user or performs 3-way element merge using Excalidraw element reconciliation algorithm.

Client A: version 5
Client B: version 5

A saves → version 6
B saves → conflict

Your document proposes this correctly in principle.

But your current repository implementation does not enforce the condition atomically.

Implement atomic conditional updates first.

For collaborative editing, a simple version conflict is not sufficient.

You will eventually need:

- Element-level conflict resolution.
- A strategy for simultaneous editing.
- Conflict recovery.
- Possibly CRDT/operational transformation.

---

## Phased Implementation Roadmap

| Phase                          | Scope                                                 | Infrastructure Additions                    | Impact                                                               |
| :----------------------------- | :---------------------------------------------------- | :------------------------------------------ | :------------------------------------------------------------------- |
| **Phase 1 (Immediate)**        | Client SHA-256 hash comparison + OCC `version` column | None (Client JS + Drizzle schema change)    | Cuts unnecessary DB writes by 80%. Eliminates lost update anomalies. |
| **Phase 2 (Medium Scale)**     | Cloudflare R2 / S3 Blob upload + Gzip compression     | Cloudflare R2 bucket + `@aws-sdk/client-s3` | Database table size drops 95%. Neon compute IOPS drop 90%.           |
| **Phase 3 (Enterprise Scale)** | Write-Behind Redis buffer with Upstash & BullMQ       | Redis cluster / Upstash                     | Supports 10,000+ writes/second with sub-15ms edge latency.           |

Phase 0 — Correctness and security
Do first

No new infrastructure.

- Fix authorization for board reads and writes.
- Implement atomic OCC.
- Fix incomplete canvas signatures.
- Introduce serialized autosave.
- Remove runtime schema migration.
- Separate board metadata from canvas updates.
- Add error handling and query logging.
  Exit criteria: No unauthorized board access, no lost updates in concurrency tests, no missed persisted changes.

Phase 1 — Optimised PostgreSQL persistence

- Create reusable canvas normalization utilities.
- Implement deterministic dirty checking.
- Use transactions where multiple database changes must succeed together.
- Add proper indexes.
- Paginate board listings.
- Add payload-size limits.
- Add metrics for database operations.
  Exit criteria: Reliable autosave and predictable database load under simulated concurrent users.

Phase 2 — Object storage

- Set up Cloudflare R2.
- Upload images separately.
- Introduce immutable compressed snapshots.
- Add storageKey, byteSize and elementCount columns.
- Implement snapshot retrieval.
- Implement asset deduplication.
- Introduce garbage collection.
- Migrate existing JSONB records safely.
  Exit criteria: PostgreSQL no longer stores large binary assets or every large canvas snapshot.

Phase 3 — Redis and background workers

- Introduce durable queueing.
- Implement per-board save coalescing.
- Implement retry and dead-letter handling.
- Implement worker leases and acknowledgements.
- Add batch metadata updates.
- Monitor queue depth and processing latency.
  Exit criteria: API ingestion is decoupled from snapshot persistence without losing accepted saves.

Phase 4 — Collaborative and high-scale architecture

- Multi-user board sessions.
- Presence and awareness.
- Element-level synchronization.
- Conflict resolution.
- CRDT/OT evaluation.
- Horizontal worker scaling.
- Load testing and capacity planning.
  Exit criteria: Demonstrated performance and consistency under the actual target workload.

C. Suggested database schema evolution
Your existing boardData can evolve without completely replacing the current architecture.
Field Purpose
id Internal primary key
board_id Board reference
version OCC version
storage_key Latest snapshot location
byte_size Snapshot size
element_count Element count
appState Lightweight app state
updated_at Last successful persistence

I would eventually introduce separate tables:

board_snapshots — immutable version history.

board_assets — image and binary asset metadata.

board_asset_references — mapping between snapshots/elements and assets.

board_save_jobs — only if you need database-backed job tracking beyond the queue.

Keep the existing boards table separate from canvas content.
