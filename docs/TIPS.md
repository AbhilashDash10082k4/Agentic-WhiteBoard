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
