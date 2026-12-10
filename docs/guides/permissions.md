# Permissions Guide (`--permission`)

By default, `onde` runs scripts with the same authority as the current user, matching Node.js. When
running untrusted or semi-trusted code (plugins, build scripts, user extensions), pass
`--permission` to switch to **default-deny**: every capability is blocked unless explicitly granted.

> **Design & Full Grammar:** [ADR-0011](../adr/0011-permissions.md) · [permissions-plan.md](../plans/permissions-plan.md)

---

## 1. Command-Line Grants

`--permission` alone denies all nine capabilities. Add `--allow-*` flags for each resource the
script needs:

```sh
onde --permission \
     --allow-fs-read=./data \
     --allow-fs-write=./cache \
     --allow-net-connect=api.example.com:443 \
     --allow-env=PORT \
     plugin.js
```

### Capabilities & Flags

| Capability | CLI Flag | Example | What It Gates |
| --- | --- | --- | --- |
| `fs.read` | `--allow-fs-read=<path>` | `--allow-fs-read=./data` | `fs` reads, JSON/data imports, plugin files, `gui.theme.addCssFile()` |
| `fs.write` | `--allow-fs-write=<path>` | `--allow-fs-write=./out` | `fs` writes, creates, renames, unlinks, SQLite file writes |
| `net.connect` | `--allow-net-connect=<host:port>` | `--allow-net-connect=api.example.com:443` | Outbound TCP/TLS/HTTP/HTTPS connections |
| `net.listen` | `--allow-net-listen=<addr:port>` | `--allow-net-listen=127.0.0.1:8080` | Binding TCP/HTTP/Unix servers |
| `net.resolve` | `--allow-net-resolve=<host>` | `--allow-net-resolve=api.example.com` | DNS lookups (`dns.lookup`, `dns.resolve*`) |
| `child.spawn` | `--allow-child-process=<prog>` | `--allow-child-process=git` | `child_process.spawn` / `execFile` / `fork` |
| `worker.spawn` | `--allow-worker` | `--allow-worker` | `worker_threads.Worker` (workers inherit policy, never widen it) |
| `env.read` | `--allow-env=<VAR>` | `--allow-env=PORT` | Reading `process.env[VAR]` |
| `ffi.load` | `--allow-ffi` | `--allow-ffi` | `onde:ffi` `dlopen()`, native plugins (`@onde/gui-iup`), SQLite extensions |

---

## 2. Policy Files (`--permission-file`)

For reviewed, repeatable policies, store grants in a JSONC file (JSON with `//` and `/* */`
comments). Relative paths resolve against the policy file's own directory:

```jsonc
{
  "fs": {
    "read": ["./data", "/usr/share/zoneinfo"],
    "write": ["./cache"]
  },
  "net": {
    "connect": ["api.example.com:443"],
    "listen": [":8080"],
    "resolve": ["api.example.com"]
  },
  "child_process": { "spawn": ["git"] },
  "worker": { "spawn": true },
  "env": { "read": ["PORT"] },
  "ffi": { "load": true }
}
```

Run with:

```sh
onde --permission --permission-file=./permissions.json plugin.js
```

**Safety rules:**
- `--permission-file` and `--allow-*` flags are **mutually exclusive** (a wrapper cannot widen a
  reviewed policy file by appending extra flags).
- Policy files must be regular files, ≤ 1 MiB, and not group- or world-writable; `onde` refuses to
  start rather than falling back to allow-all.

---

## 3. Handling Denials & Runtime Queries

A denied operation throws an ordinary `Error` with `code: "ERR_ACCESS_DENIED"` naming the
capability, resource, and rule:

```text
Error: fs.read is denied for '/etc/passwd' by ./permissions.json:4
```

Scripts can probe capabilities proactively via `process.permission.has()`:

```js
if (process.permission.has("fs.read", "/data/report.csv")) {
    // safe to read
}
```

---

## 4. Security Boundaries (What `--permission` Does Not Cover)

- **Not an OS kernel sandbox:** Symlinks or concurrent directory renames can still race path checks;
  for truly hostile code, combine `--permission` with an OS container or VM.
- **Spawned subprocesses:** Once `child.spawn` is granted for a program, the spawned child process
  is not confined by `onde`'s policy.
- **Compiled standalone apps (`ondec`):** Runtime policy flags are not yet supported for standalone
  compiled binaries.
- **Native FFI / plugins:** Once `ffi.load` is granted, loaded native C code executes in-process
  outside JS checks. (JS wrappers inside plugins, such as `gui.theme.addCssFile()`, still go through
  `node:fs` and respect `fs.read`.)
