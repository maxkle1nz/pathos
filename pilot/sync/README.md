# PATHOS sync pilot (isolated)

Smallest replicable transport for PATHOS events, stage resume and proof bytes between Windows and macOS.
Pilot only: nothing here is wired into the CLI, hooks, installer or CI. Delete `pilot/` to remove it.

## Pieces

- `hub.mjs`: single-writer hub. SQLite (WAL, `synchronous=FULL`) plus hash-named proof files. Binds only to `127.0.0.1` or `::1`.
  Validates every revision with the CLI's own `normalize`/`add` (parents, buckets, checkpoint proof links).
- `node.mjs`: device side. One JSON op on stdin, one JSON result on stdout. Uses a pilot-only `PATHOS_MEMORY_HOME` inside
  its root and refuses the default store.
- `common.mjs`: canonical JSON digest, HMAC request/response signatures and a seeded fault wrapper (pilot link only).
- `link.mjs`: loopback TCP relay per device. Killing it partitions only that device's pilot link.
- `acceptance.mjs`: runs scenarios S0 to S9 from the askGOD verdict and writes `cases/*.json` and `summary.json`.

## Rules implemented

- Outbox = local events without a hub receipt (SQL query). Writes by any CLI copy, including the unmodified base CLI, are pushed.
- Revision identity = UUID plus canonical digest over `{wire, portable event, proof {sha256,size}, inputs}`. Same UUID with the
  same digest returns the original receipt. Same UUID with another digest is rejected with 409.
- Proof bytes are uploaded in 64 KiB chunks at the hub's recorded offset. They are finalized only after a SHA-256 check,
  fsync and rename. A record that names proof bytes is never receipted or visible to pulls before the bytes are durable.
- A gap-free per-project counter is assigned under the hub's write lock. Each pull page and its cursor are applied in one
  SQLite transaction.
- Resume is scoped to one mission and stage. It reports `asOf {cursor, highWater, unpushed, lastSync}` and returns
  `next` only when the last sync completed, nothing is unpushed or unpulled, proof bytes match their hash, inputs are
  current, the head equals the assignment (if given) and the device is not revoked. Otherwise it reports
  `knowledge: "local"`, the reasons and a recovery action. A local view can never rule out unseen conflicts.
- Device grants: HMAC key in a 0600 file in the device root, a nonce and a timestamp window. Responses are signed too.
  Revocation is committed under the same lock as pushes. It appears as a marker in the project log, and a revoked device stops retrying.
- Approved decisions need the coordinator grant. Worker resolutions are kept and attributed by the hub. Resume treats a
  multi-parent head as actionable only when a coordinator wrote it. Agents sharing one OS user cannot be isolated: this is cooperative.
- Sync needs explicit per-project consent at `init`. `preview` shows the exact outbound envelopes. Consent replaces the per-export
  `--reviewed` step, and the hub re-validates every field with the CLI rules.

## Run locally (one host, separate processes and stores)

    node pilot/sync/acceptance.mjs --out <evidence-dir>

This is **not** a two-machine result. Every device is a separate process with its own store, all on one host.

## Run on GENESIS + the real Mac (single command for the executor)

Prerequisites (already verified in `link-preflight.md`): SSH from GENESIS to the Mac with a known host key, and Node 24.16.0 on both hosts.
A reverse tunnel bound to the Mac's 127.0.0.1 is allowed. Run from this checkout on GENESIS with the pinned runtime:

    D:/Projects/pathos-sync-pilot-20261206/runtime-win/node-v24.16.0-win-x64/node.exe pilot/sync/acceptance.mjs \
      --out D:/Projects/pathos-sync-pilot-20261206/runs-mac \
      --remote <ssh-alias> --remote-node /opt/homebrew/opt/node@24/bin/node \
      --tunnel-port 49361 [--ssh-args "-i <scoped-key> -o IdentitiesOnly=yes"]

Effects: copies `bin`, `skill/{bin,test,references}`, `pilot/sync` and the base-CLI copy to `~/pathos-sync-pilot-20261206/<run>` on the Mac.
It opens one `ssh -N -R 127.0.0.1:<tunnel-port>:127.0.0.1:<link-B>` and runs devices B, C and D on the Mac. Devices A and O
(coordinator) run on GENESIS. The partitions kill only the GENESIS-side relay of that tunnel. `summary.json` records the
OS, architecture and Node version of every device host. Optional external hash check: `Get-FileHash -Algorithm SHA256` on
GENESIS and `shasum -a 256` on the Mac for `devices/*/blobs/<sha256>`.

## Not covered by the pilot (deployment items)

- PostgreSQL cursor race (sequence outside the per-project lock). A single-writer SQLite hub cannot produce it, so a dedicated interleaving test is needed.
- Object-store consistency, garbage collection vs backup retention and offline grace period, and point-in-time backup at scale.
- TLS, key rotation, Keychain/DPAPI-backed device keys, power-loss durability, sleep/wake and real network partitions beyond killing the pilot relay.
- Hook scoping in `memory-hook.mjs` (pilot resume is scoped; hooks are unchanged), server-side owner-only search.
- Apply performance (every write loads all events), erasure/tombstones, agent isolation as a security boundary.
