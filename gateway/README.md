# Windows Local Gateway

Node.js 22.13+ runtime. The Gateway uses Node's built-in SQLite driver and OpenSSL 3 for certificate generation. Set `tls.opensslPath` when OpenSSL is not on PATH. No public domain, public CA, Docker, Caddy or external certificate service is required.

## Build and first run

From the repository root, install the pinned TypeScript compiler and build the shared domain core:

```powershell
npm ci --ignore-scripts --no-audit --no-fund
npm run build:core
```

Then:

1. Copy `gateway/config.example.json` to `gateway/config.json` in a private deployment directory.
2. Set `tls.opensslPath` if OpenSSL 3 is not available as `openssl` on PATH.
3. Run `npm --prefix gateway start -- --config config.json`.
4. On first start, the Gateway creates a persistent root CA, a short-lived server certificate, a protected SQLite database, a 256-bit encryption key and a one-time administrator setup token file. The path to the setup token file is printed to the console.
5. Export the public CA and iOS profile with `npm --prefix gateway run ca:export -- --config config.json --out ../gateway-export`. Verify the printed SHA-256 fingerprint over a trusted channel before installing the profile.
6. On iOS, install the profile, then open Settings → General → About → Certificate Trust Settings and explicitly enable full trust for the local CA. Profile installation alone does not enable full trust.

The root CA is persistent for 10 years. Server leaves are valid for 397 days and are renewed automatically when within the configured renewal window. Renewal preserves the root fingerprint. If root certificate/key material is incomplete, corrupt or expired, startup fails closed; it never silently replaces the root CA. Recovery or rotation must be an explicit administrator action.

## Administrator security and persistence

- First-run setup requires the protected `data/setup-token.txt` file and a password of at least 12 characters. The token is removed after setup; if the token file is missing or no longer matches its database hash, the Gateway fails closed instead of issuing a replacement.
- Passwords are stored as salted scrypt hashes. Login attempts are throttled after five failures per client in a 15-minute window.
- Sessions use an HttpOnly, Secure, SameSite=Strict cookie, expire after eight hours and persist across Gateway restarts. State-changing requests require an exact same-origin check and a rotating CSRF token.
- InvenTree, AI and LCSC API credentials (both LCSC key and secret) are encrypted with AES-256-GCM using a separate 256-bit key in the protected data directory. Back up `secret.key` together with the SQLite database; if the key is missing or corrupt, startup fails closed and does not generate a replacement for an existing database. Admin GET endpoints return only configured flags and redacted metadata; credentials are never read back.
- The SQLite database uses WAL and FULL synchronous durability. Operation journals are scoped by inventory instance, enforce operation-ID uniqueness and single-pending-operation admission, and use revision compare-and-set. A sent operation remains sent across restart and must be reconciled; the Gateway never blindly replays it.
- On Windows, the data directory ACL is restricted to the current account and SYSTEM. On POSIX, the directory is mode 0700 and private files are mode 0600. The CA private key, encryption key and setup token are never served over HTTP.

## Current deployment boundary

The Gateway supports explicit private-LAN installation, local HTTPS, first-run setup, authentication, redacted upstream configuration, read-only Inventory routes and draft-only AI routes. Production PWA hosting and authoritative stock execution/recovery remain #168/#169. Do not advertise production deployment acceptance before those issues are complete. The private-LAN HTTP policy below requires explicit opt-in per configured upstream.

## Upstream transport policy (#171)

HTTPS is the default and always validates the upstream certificate and hostname. The Gateway's local CA secures the browser-to-Gateway hop only; it does not secure an HTTP upstream or automatically become an upstream trust root.

An authenticated administrator can explicitly save `allowInsecureHttpOnPrivateNetwork: true` together with the exact provider configuration on the existing CSRF-protected admin connection PUT endpoint. Omission defaults to false on every replacement; consent is not shared between Inventory and AI. HTTP is unencrypted and may expose credentials and business data to other parties on the LAN. Use only a trusted operator-controlled private/loopback network. Never opt in for a public, link-local, metadata or unspecified destination. The authenticated connection status reports the configured transport mode, consent flag and risk; it is not a successful connectivity test.

Server code uses `createUpstreamClient(provider, connection)` in `src/upstream-client.mjs`, with `request(fixedPath, {method, query, signal, body})`. The client returns a bounded Fetch-compatible Response; Inventory currently permits only fixed GET endpoints and AI only the completion POST endpoint. Every request validates all DNS answers and pins one address for the socket; redirects and socket reuse are disabled, errors are sanitized, and TLS verification is never bypassed. Do not expose this as a generic proxy. No business routes or write authorization are added by #171. The read-only Inventory and draft-only AI routes use this transport; #169 must display the explicit consent/risk in the same-origin PWA settings.

LCSC is intentionally not a configurable generic upstream. `src/lcsc-provider.mjs` fixes the destination to `https://ips.lcsc.com/rest/wmsc2agent/`, validates public DNS answers and the TLS peer, refuses redirects, caps response size, and signs only the documented read-only product search/detail requests. Both API key and secret are encrypted in Gateway storage. The admin UI/CLI can configure and test the connection, but cannot select another host, use HTTP, submit orders or write supplier inventory. The app-side safety quota is capped at 180 requests per minute and 900 per day; these are conservative local limits, not claims about LCSC's published quota. CI injects a synthetic provider and never calls LCSC.

## Authenticated business API (read and draft only)

- `GET /api/v1/capabilities`, `/parts`, `/parts/:id`, `/categories`, `/parameters`, `/locations`, `/stock`, `/search`, `/metadata`: bounded normalized DTOs using API 232/570; no write capability. List routes accept `limit` (1–100) and `offset`. `parts/search` accept `q`; stock requires exactly one of `partId` or `locationId`; metadata requires `locationId`.
- `POST /api/v1/photo-intake/recognize`: multipart `photo` (one JPEG/PNG/WebP, max 8 MiB) and optional JSON `codes`. `POST /api/v1/photo-intake/match`: reviewed identity fields only (`name`, `manufacturer`, `mpn`, `supplier`, `sku`, `category`); queries complete association indexes and returns candidates, never a write authorization. `POST /api/v1/enrichment/suggest`: catalog field suggestions only; no independently verified retrieval capability, no generated source links. All POST routes require same-origin session and CSRF. Errors contain sanitized code/message and correlation ID. A network/permission/incomplete query is not evidence that a part is new.
- `PUT/DELETE /api/v1/admin/connections/lcsc` and `POST /api/v1/admin/connections/lcsc/test`: encrypted official LCSC credentials and a read-only signed connection test. `POST /api/v1/suppliers/lcsc/search` accepts `{keyword}`; `GET /api/v1/suppliers/lcsc/products/:C-code` returns normalized product details and external source links. Search/detail require an authenticated Gateway session; state-changing calls require same-origin CSRF. The browser never receives the API secret. Candidate results remain review-only and do not write InvenTree.

## Local connection administration

After first-run setup and starting Gateway, use the packaged PowerShell prompt (no secrets on the command line):
```powershell
.\Configure-Gateway.ps1 -DataDirectory C:\GatewayData -Action set -Provider inventree
.\Configure-Gateway.ps1 -DataDirectory C:\GatewayData -Action set -Provider ai
.\Configure-Gateway.ps1 -DataDirectory C:\GatewayData -Action status
```
The script prompts for the administrator password and upstream credentials using secure input, submits them through the same authenticated HTTPS API as the UI, and displays only redacted status. HTTP requires typing YES after the explicit risk warning; the server still validates the destination. Saving configuration is not a connection test or write authorization. Use -Action test -Provider inventree or ai to test the saved connection (read capability plus location visibility, or AI text completion only); use -Provider lcsc to test the signed read-only LCSC API connection. LCSC is fixed to the official HTTPS host and has no HTTP/private-host override. The Node CLI supports connections status|set|remove|test --config <file> [--provider inventree|ai|lcsc] [--ca <certificate>] with a bounded JSON object on stdin (password and, for set, connection). Do not put secrets in command arguments or shell history.

## Same-origin PWA hosting

The Gateway serves the built React PWA from the packaged web/dist directory on the same HTTPS origin as /api/v1. Only GET/HEAD static requests are served; unknown extensionless navigation redirects to the canonical root (preserving relative build assets and the service worker's index hash), API paths never fall back to the SPA, hashed /assets files are immutable-cacheable and the app shell/service worker/manifest are revalidated. Static path resolution rejects traversal and symlink escape. The production CSP limits connect-src to self and permits camera access only from this origin. The Windows package requires a built web/dist and includes it under app/web/dist; GitHub Pages remains demo-only.

## Native operation API (server-authoritative, explicitly gated)

- POST /api/v1/native/prepare accepts one existing native queue item and returns a server-generated immutable preparation. The server resolves dependent queue items, reads the live target/schema and stores the exact preparation in SQLite before returning it. No write occurs during preparation.
- GET /api/v1/native and GET /api/v1/native/:id expose authenticated operation status/history. POST /api/v1/native/:id/execute requires the exact preparation hash plus visibility, exclusivity, identity/physical-reference, source/mapping and write confirmations. POST /api/v1/native/:id/stop only stops work that has never reserved a write. POST /api/v1/native/:id/recover is readback-only and never resends an uncertain mutation.
- Every mutation route requires the administrator session, same-origin Origin and CSRF token. Upstream credentials remain server-owned. The native transport has a fixed method/path allowlist; it does not expose a generic HTTP proxy or client-selected URL.
- Disposable mode requires explicit confirmation and is restricted to loopback targets. Production mode requires HTTPS, the frozen production catalog, reviewed production evidence and a separate activation confirmation. The evidence is stored immutably with the preparation for restart-safe recovery, but is never returned by status/history endpoints. Production writes over HTTP are not supported.
- The server-side workflow reuses the existing receipt, Part creation, enrichment, category/template/association, location, transfer/split and cabinet-layout acceptance logic. SQLite reserves each operation transactionally before network mutation, correlates acknowledgements, preserves uncertain outcomes and prevents replay after restart. A target/schema or connection change blocks execution/recovery rather than silently rebinding the operation.
- CI exercises API 232 and 570 through synthetic loopback InvenTree services only. It does not contact a real InvenTree/AI service, use production credentials or perform production writes.

## Tests

From the repository root, run `npm ci` and `npm run build:core`, then `npm --prefix gateway test`. Tests use synthetic certificates, temporary SQLite databases and synthetic credentials. They never alter Windows, macOS, iOS or Linux trust stores. Windows CI uses the OpenSSL executable bundled with Git for Windows; Linux CI uses the runner OpenSSL.

### Managed PWA build and local acceptance

The Windows installer requires `npm --prefix web run build:gateway`; the ordinary preview build remains a separate demo/legacy entry. Open the installed Gateway HTTPS URL, initialize/sign in as the local administrator, and configure InvenTree and the AI Agent from Settings or the interactive local CLI. Credentials stay in the Gateway; the browser receives redacted configuration, a session cookie and a CSRF token. A connection test is not a write authorization. Native disposable-instance acceptance requires explicit confirmation and a loopback test target. Formal writes still require the frozen catalog and reviewed deployment evidence. The Gateway-owned queue retains prepared/reviewed operations and permits advancement only after verified readback; unknown results must be recovered, not re-sent. Browser integration CI uses generated certificates and synthetic loopback upstreams only. Real equipment, actual API 232, model/recognition quality and production authorization remain local acceptance items.

The public Pages release uses `npm --prefix web run build:pages` and hides upstream configuration and the live workspace. `npm --prefix web run build` remains the internal regression fixture build; it must not be used for a Gateway package or public release.

Queue requests accept at most 4 MiB and 1,000 operations; all individual prepare/execute/context requests other than queue management retain the 64 KiB cap. Larger unsupported queues fail without sending any upstream writes.
