1. How to minimise DB calls and introduce caching?
   My recommended order:
   Phase Improvement Benefit
   1 Remove redundant board lookups and writes- Fewer queries
   1 Atomic OCC update - Prevent lost writes
   1 Correct signature/dirty checking - Fewer unnecessary saves
   2 Cache board metadata - Faster dashboard
   2 Object storage for files and snapshots - Smaller PostgreSQL records
   3 Redis write-behind queue - Absorb high write volume

Where to cache:

- Board metadata: Redis, keyed by board:{boardId}:metadata.
- Board listing: Redis, keyed by user and pagination/filter.
- Static provider/configuration data: in-process or shared cache.
- Canvas state: avoid treating Redis as the only durable copy.
  Invalidate metadata cache after rename, delete or star changes.

Don't cache the full canvas initially. It is mutable, potentially large and requires careful invalidation.

# Phase wise impl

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
  Exit criteria: Demonstrated performance and consistency under the actual target workload

# OCC Prblms

What remains problematic in your code?
Problem 1 — Optional clientVersion
const whereClause =
data.clientVersion !== undefined
? and(
eq(boardData.projectId, data.projectId),
eq(boardData.version, data.clientVersion),
)
: eq(boardData.projectId, data.projectId);

If the client omits the version, your update becomes unconditional.

That bypasses OCC.

Fix: Require a version for every save request. Define an explicit initial version for a board without a canvas record.

Problem 2 — Extra SELECT

After UPDATE returns no row, you execute:
const existing =
await this.findBoardDataByBoardId(data.projectId);

This distinguishes two situations:

- Record exists: version mismatch.
- Record doesn't exist: first-time insertion.
  This is logically valid, but the extra SELECT costs a database round trip.

You can simplify using a well-defined insert-first fallback with ON CONFLICT DO NOTHING, then treat a failed insert as a conflict.

Problem 3 — Conflict recovery

Your frontend currently displays a conflict toast but does not automatically retrieve the newest server state and reconcile it.

That is incomplete.

See #20 for the complete solution

# R2 impl-

Phase 1 — Configure Cloudflare R2

1. Create a Cloudflare account.
2. Create an R2 bucket, for example agentic-whiteboard.
3. Create API credentials with only the required bucket permissions.
4. Configure your environment variables:
   R2_ACCOUNT_ID=
   R2_ACCESS_KEY_ID=
   R2_SECRET_ACCESS_KEY=
   R2_BUCKET_NAME=agentic-whiteboard
   R2_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com

Keep these server-side only.

Your existing project already uses AWS SDK for KMS, but it does not currently list the S3 client dependency.

Install:
bun add @aws-sdk/client-s3
bun add @aws-sdk/s3-request-presigner

R2 implements the S3-compatible API.

References: Cloudflare R2 documentation · Presigned URLs.
Phase 2 — Design your storage keys
Use server-generated keys.
tenants/
tenant_123/
boards/
board_abc/
snapshots/
1.json.gz
2.json.gz
3.json.gz

        assets/
          sha256_image_hash_1
          sha256_image_hash_2

Why tenant-based prefixes?

Because you will eventually support multiple organizations. It also simplifies lifecycle policies, access auditing and cleanup.

Do not use a client-supplied arbitrary object key.
Phase 3 — Move image uploads separately
This is the most important part.

Currently:
Excalidraw image
↓
BinaryFiles
↓
files JSONB
↓
PostgreSQL

New architecture:
User selects image
↓
Frontend requests upload URL
↓
Next.js verifies user + tenant + board
↓
Server generates signed PUT URL
↓
Browser uploads directly to R2
↓
Server verifies upload and records metadata
↓
Canvas stores file reference

Example asset record:
{
id: "asset_123",
tenantId: "tenant_123",
boardId: "board_abc",
storageKey: "tenants/tenant_123/boards/board_abc/assets/hash",
mimeType: "image/png",
byteSize: 245000,
sha256: "hash",
status: "ready"
}

Important Excalidraw integration detail: Excalidraw expects compatible BinaryFileData records for its image rendering. An R2 object key alone is not sufficient. You need a loading adapter that retrieves the object and reconstructs the compatible file data, or a carefully designed custom image-loading integration.

Don't change fileId semantics without testing the entire export, undo and reload lifecycle.
Phase 4 — Move canvas snapshots
Your current database stores:
boardData
├── elements JSONB
├── appState JSONB
├── files JSONB
└── version

New database:
boardData
├── boardId
├── version
├── storageKey
├── byteSize
├── elementCount
└── updatedAt

R2 stores:
{
"elements": [],
"appState": {},
"assetReferences": []
}

The actual snapshot is serialized and compressed.
Save sequence

1. Receive snapshot.
2. Validate ownership and OCC.
3. Serialize the snapshot.
4. Compress it.
5. Upload to R2 under an immutable version key.
6. Update PostgreSQL metadata with the new storage key and version.
7. Return the committed version.
   Critical consistency rule: Upload the blob before switching the database pointer. If the DB update fails, the old snapshot remains valid and the new uploaded object becomes an orphan that can be cleaned later.

Use idempotent object keys and retries.

For stronger consistency, coordinate the version reservation and metadata update transactionally.
Phase 5 — Load canvas
GET /api/board/data
↓
Authenticate + authorize
↓
Read boardData metadata
↓
Get storageKey
↓
Download R2 snapshot
↓
Decompress + parse
↓
Resolve image references
↓
Return initialData
↓
Excalidraw renders canvas

Use short-lived signed GET URLs for private assets.
Phase 6 — Migrate existing JSONB records
Do not immediately drop your JSONB columns.

Use a staged migration:
Stage Action
1 Existing reads continue using PostgreSQL
2 Backfill existing snapshots into R2
3 Verify hashes and element counts
4 New writes use R2
5 Read from R2, fallback to JSONB
6 Monitor for missing objects
7 Drop old JSONB columns only after verification

My recommendation: Implement image asset storage first, then snapshot storage. This lets you isolate the more difficult Excalidraw file hydration problem.

# Attacks

Even if Excalidraw normally generates valid elements, an attacker can directly call your API with a crafted payload.

Examples:
Attack - What could happen
Huge element array- CPU/memory exhaustion
Huge base64 images - Memory and database exhaustion
Duplicate element IDs- Corrupted relationships
Invalid container IDs -Broken bindings
Invalid coordinates (NaN, Infinity)- Rendering/layout bugs
Malformed nested objects =Runtime exceptions
Malicious embed URLs - Unsafe external content or SSRF if server-fetching is involved
Crafted customData - Unexpected downstream behaviour
Unexpected object properties- Prototype-pollution risk if unsafe merging is performed
Oversized text or points arrays- Rendering and processing DoS

# Ordering

First, understand two separate concepts:

1. Rendering order.
2. Structural ordering of bound elements.
   Excalidraw uses the element index to determine z-order.

For example:
Background
↓
Rectangle
↓
Text
↓
Arrow

An element with a higher stacking position is rendered above the elements below it.

Your repairBindings() additionally tries to enforce:
Container shape
↓
Bound text

Why?

Because your implementation expects the bound text to immediately follow its container in the ordering.

This makes it easier to maintain the intended visual relationship and layer operations.
But Excalidraw already provides ordered elements
Correct. Its ordered scene APIs and callbacks provide elements according to scene ordering.
GitHub+1

Therefore, your custom function should not arbitrarily reorder a valid scene.
Important issue in your current implementation
When repair is required, you do:
const keys = generateNKeysBetween(
null,
null,
elementsMap.size
);

And iterate through elementsMap.values().

Map iteration preserves insertion order, not necessarily the intended order represented by the elements' existing fractional indices.

If the input array is not already sorted, this can change the visual stacking order.

Fix: Sort by existing valid index before performing structural repair, while enforcing the container-text adjacency rule.

Also, avoid regenerating all keys when only a binding needs repair.
How to visually inspect these functions?
I recommend building a temporary development-only inspection tool.
Before/after scene inspector

Before repair

After repair

Illustrative examples, not screenshots of your repository.
Implement the following:

1. Clone the current elements array.
2. Run repairBindings() on the clone.
3. Compare before and after.
4. Log changes in IDs, indexes, containerIds and boundElements.
5. Display both scenes in two separate Excalidraw instances.
6. Compare visual output.
   Example debugging:
   console.table(
   elements.map(el => ({
   id: el.id,
   type: el.type,
   index: el.index,
   containerId: el.containerId,
   boundElements: el.boundElements
   }))
   );

Test with:

- Valid shape and text.
- Missing text binding.
- Missing container.
- Deleted container.
- Duplicate IDs.
- Missing IDs.
- Invalid indices.
- Nested groups.
  Do not test repairs by mutating the production canvas. Use a cloned fixture or separate test board.

# State machines

There is no universal count because an implicit state machine is not necessarily implemented using an explicit state-machine library.

But I can identify the main stateful workflows in your current implementation.
No. Workflow Current representation
1 Canvas loading mounted, isLoading, loadError
2 Autosave isSavingRef, hasPendingChangesRef, timers
3 Save status saveStatus
4 Chat panel chatMode
5 AI generation isGenerating
6 Element selection selectedElement, selected IDs
7 Active tool activeTool
8 Style defaults defaultsRef, effects, callbacks
9 Viewport viewport
10 Board persistence/OCC currentVersionRef, save responses

These are not all equally complex state machines. For example, viewport is mostly a collection of values rather than a meaningful multi-state workflow.
What is the actual problem?
Your state transitions are distributed across:

- Whiteboard.tsx
- use-canvas-autosave.ts
- use-diagram-generator.ts
- use-element-style-defaults.ts
- FloatingToolBar.tsx
  As the product grows, this can become difficult to debug.
  Recommended architecture
  Use explicit state machines for genuinely complex workflows.

For example, autosave:

stateDiagram-v2
[*] --> Loading
Loading --> Clean: Load success
Loading --> LoadError: Load failed
LoadError --> Loading: Retry
Clean --> Scheduled: Canvas changed
Scheduled --> Saving: Debounce completed
Saving --> SavingPending: New change arrives
Saving --> Clean: Save success, no pending changes
SavingPending --> Saving: Current save completes
Saving --> Conflict: Version mismatch
Saving --> SaveError: Network/server failure
Conflict --> Loading: Fetch latest state
SaveError --> Scheduled: Retry

# Garbage Collection

current merge also retains previous file entries:
{
...filesRef.current,
...sceneFiles,
...extraFiles
}

So an asset can remain in the map even when no active element references it.
Recommended solution: reference tracking
Introduce three tables.

board_assets
Field Purpose
id Asset ID
tenant_id Tenant
storage_key R2 object key
sha256 Content hash
byte_size Size
mime_type File type
deleted_at Soft-delete timestamp

board_asset_references
Field Purpose
asset_id Asset
board_id Board
element_id Element referencing it
snapshot_version Snapshot containing reference

board_snapshots
Field Purpose
board_id Board
version Snapshot version
storage_key Snapshot location
created_at Snapshot creation

How it works
When a snapshot is saved:

1. Extract all file references from the elements.
2. Compare them with the previous snapshot's references.
3. Add newly referenced assets.
4. Mark no-longer-referenced assets as inactive for the current snapshot.
5. Preserve references needed by retained historical snapshots.
6. Schedule old unreferenced assets for garbage collection.

flowchart TD
A[Scheduled GC worker] --> B[Find candidate assets]
B --> C[Check latest board references]
C --> D[Check retained snapshot references]
D --> E{Any references?}
E -->|Yes| F[Keep asset]
E -->|No| G[Mark deletion candidate]
G --> H[Wait grace period]
H --> I[Recheck references]
I --> J{Still unused?}
J -->|Yes| K[Delete R2 object and DB record]
J -->|No| F

Other methods
Method -Pros- Cons
Reference-counting- Fast GC- decisions Must update counts correctly
Periodic mark-and-sweep- More reliable against stale counts- More expensive
Snapshot manifests- Good historical tracking -Additional metadata
Never delete- Simplest -Storage cost increases
