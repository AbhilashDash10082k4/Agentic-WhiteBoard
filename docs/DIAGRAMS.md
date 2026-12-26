sequenceDiagram
participant B as Browser
participant P as Next.js Proxy
participant C as Clerk
participant L as Root Layout
participant R as Protected Route
participant D as PostgreSQL

    B->>P: HTTP request
    P->>C: Clerk middleware
    C-->>P: Session processing
    P->>L: Continue request
    L->>B: Render ClerkProvider
    B->>R: Access protected page/API
    R->>C: auth.protect() / currentUser()
    C-->>R: Authenticated identity
    R->>D: Resolve application user
    D-->>R: Internal user record
    R-->>B: Protected response


```
flowchart TD
    A[Next.js Route Handler] --> B[Controller]
    B --> C[Authentication]
    C --> D[Service]
    D --> E[Repository]
    E --> F[(PostgreSQL)]

    D --> G[External Services]
    D --> H[Validation / Normalization]
```