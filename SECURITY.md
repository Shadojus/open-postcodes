# Security

## Reporting

Use **Security → Report a vulnerability** on GitHub if the button is shown, otherwise the contact on <https://shadojus.com>. Please do not open a public issue for a vulnerability.

## What this software does and does not do

- No runtime dependencies, no install scripts, no telemetry, no outgoing network requests.
- The library, CLI and MCP server read the bundled data or the SQLite file you name (read-only). They write only where you tell them to: `export-csv --out` and `tools/build-data.mjs --out`. The MCP server has no tool that writes files, runs commands or opens connections.
- The REST server is read-only (`GET`/`HEAD`), has no accounts or secrets, and listens on `127.0.0.1` unless you pass `--host`.

## Running the REST server publicly

Put it behind a reverse proxy with TLS and its own limits, under an account without other rights. Set `trustProxy: true` only if that proxy appends the client address to `X-Forwarded-For`; the server uses the last entry.

## Packages

Nothing is published on npm or PyPI at the moment. Install from this repository only.
