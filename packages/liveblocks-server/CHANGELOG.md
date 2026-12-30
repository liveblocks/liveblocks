## vNEXT (not yet released)

## v2.0.0

- The `liveblocks` CLI now depends on the exact `@liveblocks/server` version it
  was released with. Both packages are always released together, under the same
  version number.
- Upgrade to `@liveblocks/core` 3.25.3.

## v1.10.0

- **Breaking:** Remove `snapshotToPlainLson_eager` and
  `snapshotToLossyJson_eager`, and rename `snapshotToPlainLson_lazy` →
  `snapshotToPlainLson` and `snapshotToLossyJson_lazy` → `snapshotToLossyJson`.
  Serialization now always streams, which uses much less memory on large
  documents.
- Add `Storage.isEmpty()`.
- `Room` now enforces room permissions on WebSocket connections. This used to be
  deliberately left to implementors, but no longer is.

## v1.9.0

- Add `--persist` / `--no-persist` to `liveblocks dev`, making storage an
  explicit choice. `liveblocks dev --cmd` still defaults to using a throwaway
  directory (`--no-persist` is implied by default), but you can pass `--persist`
  to keep data between runs, which is useful when `--cmd` runs your app rather
  than your tests.
- Running `liveblocks dev --cmd ...` will now set the following env variables in
  the environment: `LIVEBLOCKS_BASE_URL`, `LIVEBLOCKS_PUBLIC_KEY`,
  `LIVEBLOCKS_SECRET_KEY`, and any `NEXT_PUBLIC_`, `VITE_`, and `PUBLIC_`
  prefixed variants for client-side code.
- Remove `--ci` from `liveblocks dev`. It bundled a storage choice with a check
  choice; use `--no-persist --no-check` instead.

## v1.8.0

- Add full support for LiveFile

## v1.7.0

- Add `--skip-install` (`-s`) flag to `liveblocks upgrade` to update
  `package.json` and the lockfile without installing dependencies.

## v1.6.2

- Fix route parity

## v1.6.1

- Fix a `LiveList` divergence after reconnects: when a client re-sends a pending
  `push` op whose node the server had already stored (the original ack got lost
  in the disconnect)

## v1.6.0

- Update internal storage format of dev server. Note that your local dev rooms
  are not automatically migrated and will appear as empty rooms after the
  upgrade.

## v1.5.0

- Add `--random-port` (`-P`) flag to `liveblocks dev`: bind a random free port
  instead of an explicit port number. With `--cmd` (`-c`), the chosen port is
  exposed to the command via `LIVEBLOCKS_DEV_SERVER_PORT`. Ideal for CI (no port
  collisions ever).
- Fix `LiveList.push()` so concurrent pushes from multiple clients no longer
  settle out of order.

## v1.4.1

- Fix: `client.getOrCreateRoom()` no longer errors when the room already exists,
  matching production behavior.
- Fix: Yjs document updates made via `PUT /v2/rooms/<roomId>/ydoc` now get
  broadcast to connected WebSocket clients, matching production behavior.

## v1.4.0

- Add support for `client.mutateStorage()` (from `@liveblocks/node`)

## v1.3.0

- Add feeds support (`feeds:write` permission)
- Add verbose logging toggle
- Fix permission validation to accept all valid permission combinations
- Support passing extra arguments to `--cmd` (`-c`), appended to the command or
  replacing `{}` if present

## v1.2.0

- Add live socket inspector view
- Add maintenance mode toggle (to reject new WebSocket connections)

## v1.1.0

### Added

- ID token authentication support
- Read-only rooms support
- Room permissions and room metadata
- Room filtering support

### Changed

- Room Node.js methods and REST APIs are now fully supported

See https://liveblocks.io/docs/tools/dev-server for the updated feature matrix.

## v1.0.17

Initial release. Dev server supports:

- Storage (all CRDTs)
- Presence
- Broadcast
- Text editors (Tiptap, BlockNote, Lexical)
- Public key authentication
- Access token authentication
- Room Node.js methods and REST APIs (partial)

See https://liveblocks.io/docs/tools/dev-server for all details.
