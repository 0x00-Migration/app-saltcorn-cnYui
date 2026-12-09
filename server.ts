import { launch } from "./src/launch.js";
import { createServer, request } from "node:http";
import { createConnection } from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, createReadStream, openSync, readFileSync } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { randomBytes, createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const configuredData = process.env.ACDE_APP_DATA;
const configuredSockets = process.env.ACDE_APP_SOCKETS;
if (!configuredData || !configuredSockets)
  throw Error("Saltcorn requires Dopame application data and private sockets");
// On the Nix-based desktop each window has a private home. Only its
// profile storage mount is shared across windows and survives closing the app.
const standardLoader = "/lib64/ld-linux-x86-64.so.2";
const nixLoader = existsSync(standardLoader) ? undefined :
  readFileSync("/proc/self/maps", "utf8").match(/(\/nix\/store\/[^\s]+\/lib\/ld-linux-x86-64\.so\.2)(?:\s|$)/m)?.[1];
const profile = join(dirname(dirname(configuredData)), "storage", "app-saltcorn");
const shared = Boolean(nixLoader && existsSync(profile));
const data = shared ? join(profile, "backend") : configuredData;
const sharedRun = join(data, "run");
const sockets =
  shared || (configuredSockets.startsWith("/run/") && join(sharedRun, ".s.PGSQL.5432").length < 100)
    ? sharedRun
    : configuredSockets;
const zoneinfoFallback = !existsSync("/usr/share/zoneinfo") && existsSync("/etc/zoneinfo");

process.umask(0o077);
const upstreamSocket = join(sockets, "saltcorn.sock");
let proxySocket = upstreamSocket;
const children = new Set();
let stopping = false;
let status = "Preparing Saltcorn";
let ready = false;
let failure = false;

function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  setTimeout(() => process.exit(code), 1500).unref();
}
process.on("SIGTERM", () => stop(0));
process.on("SIGINT", () => stop(0));

function run(command, args, options = {}, service = false) {
  const child = spawn(command, args, { stdio: "inherit", ...options });
  children.add(child);
  const done = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.once("close", (code, signal) => {
      children.delete(child);
      if (!stopping && (code !== 0 || service))
        reject(Error(command + " exited: " + (signal || code)));
      else resolve();
    });
  });
  if (service)
    done.catch((error) => {
      console.error(error);
      stop(1);
    });
  return done;
}

function socketAvailable(path) {
  return new Promise((resolve) => {
    const socket = createConnection(path);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

async function waitForSocket(path) {
  for (let i = 0; i < 180 && !stopping; i++) {
    if (await socketAvailable(path)) return;
    await delay(500);
  }
  throw Error("Service did not start: " + path);
}

async function unpack() {
  const base = dirname(fileURLToPath(import.meta.url));
  const assets = join(base, "runtime");
  const digest = (
    await readFile(join(assets, "runtime.sha256"), "utf8")
  ).trim();
  if (!/^[0-9a-f]{64}$/.test(digest)) throw Error("Invalid runtime checksum");
  // A NixOS upgrade can replace the store path of the system loader.
  const loaderKey =
    (nixLoader ? "-" + createHash("sha256").update(nixLoader).digest("hex").slice(0, 12) : "") +
    (zoneinfoFallback ? "-etz" : "");
  const root = join(data, "runtime-" + digest + loaderKey);
  if (existsSync(root)) return root;
  const archive = join(assets, "runtime.tar.gz");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  if (hash.digest("hex") !== digest) throw Error("Damaged runtime package");
  const temp = await mkdtemp(join(data, ".install-"));
  try {
    await run("tar", ["-xzf", archive, "-C", temp, "--no-same-owner"]);
    if (nixLoader) {
      const patcher = join(temp, "patchelf");
      await copyFile(join(assets, "patchelf"), patcher);
      await chmod(patcher, 0o700);
      const pgBin = "postgres/usr/lib/postgresql/16/bin/";
      const programs = [pgBin + "postgres", pgBin + "initdb", pgBin + "pg_isready", "saltcorn/bin/node"];
      for (const program of programs)
        await run(patcher, ["--set-interpreter", nixLoader, join(temp, program)]);
    }
    if (zoneinfoFallback) {
      const pgExe = join(temp, "postgres/usr/lib/postgresql/16/bin/postgres");
      const bin = await readFile(pgExe);
      const needle = Buffer.from("/usr/share/zoneinfo\0");
      const repl = Buffer.from("/etc/zoneinfo\0\0\0\0\0\0\0");
      const idx = bin.indexOf(needle);
      if (idx !== -1) {
        repl.copy(bin, idx);
        await writeFile(pgExe, bin);
        await chmod(pgExe, 0o755);
      }
    }
    await rename(temp, root);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  return root;
}

async function boot() {
  await mkdir(data, { recursive: true, mode: 0o700 });
  await mkdir(sockets, { recursive: true, mode: 0o700 });
  // The owner lock is held. An abrupt desktop logout can leave the
  // previous listener's socket inode in the persistent directory.
  if (!(await socketAvailable(upstreamSocket))) await rm(upstreamSocket, { force: true });
  const root = await unpack();
  const pg = join(root, "postgres");
  const pgbin = join(pg, "usr/lib/postgresql/16/bin");
  const env = { ...process.env, HOME: data, LC_ALL: "C", TZ: "UTC" };
  const libraries = (...dirs) => [...dirs, ...(nixLoader ? [dirname(nixLoader)] : [])].join(":");
  const pgEnv = { env: { ...env, LD_LIBRARY_PATH: libraries(join(pg, "lib")) } };
  const pgdata = join(data, "postgres");
  status = "Starting the local database";
  if (!existsSync(join(pgdata, "PG_VERSION"))) {
    const tmp = await mkdtemp(join(data, ".initdb-"));
    try {
      await run(
        join(pgbin, "initdb"),
        [
          "-D",
          tmp,
          "-L",
          join(pg, "usr/share/postgresql/16"),
          "--username=saltcorn",
          "--encoding=UTF8",
          "--locale=C",
          "--auth-local=trust",
          "--auth-host=reject",
        ],
        pgEnv,
      );
      await rename(tmp, pgdata);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }
  run(
    join(pgbin, "postgres"),
    [
      "-D",
      pgdata,
      "-k",
      sockets,
      "-c",
      "listen_addresses=",
      "-c",
      "jit=off",
      "-c",
      "synchronous_commit=off",
      "-c",
      "unix_socket_permissions=0700",
    ],
    pgEnv,
    true,
  );
  await waitForSocket(join(sockets, ".s.PGSQL.5432"));
  for (let i = 0; i < 100; i++) {
    try {
      await run(
        join(pgbin, "pg_isready"),
        ["-q", "-h", sockets, "-U", "saltcorn", "-d", "postgres"],
        pgEnv,
      );
      break;
    } catch (error) {
      if (i === 99) throw error;
      await delay(300);
    }
  }
  const dir = join(root, "saltcorn");
  const secretFile = join(data, ".session-secret");
  if (!existsSync(secretFile))
    await writeFile(secretFile, randomBytes(48).toString("hex"), { flag: "wx", mode: 0o600 });
  const files = join(data, "files");
  await mkdir(files, { recursive: true });
  const appEnv = {
    ...env, NODE_ENV: "production", NODE_PATH: join(dir, "app/node_modules"),
    PATH: join(dir, "bin") + ":" + env.PATH, LD_LIBRARY_PATH: libraries(join(dir, "lib"), join(pg, "lib")),
    PGHOST: sockets, PGDATABASE: "postgres", PGUSER: "saltcorn", PGPORT: "5432",
    SALTCORN_FILE_STORE: files, SALTCORN_DISABLE_UPGRADE: "true", SALTCORN_NWORKERS: "1",
    XDG_CONFIG_HOME: join(data, "config"), XDG_DATA_HOME: join(data, "share"),
    SALTCORN_SESSION_SECRET: (await readFile(secretFile, "utf8")).trim(),
    SALTCORN_FIXED_CONFIGURATION: JSON.stringify({ airgap: true }),
    APP_PORT: "3010", APP_SOCKET: upstreamSocket,
  };
  status = "Starting Saltcorn";
  run(join(dir, "bin/node"), [
    "--require", join(dir, "upstream-listen.cjs"), join(dir, "app/bin/saltcorn"),
    "serve", "--addschema", "--port", appEnv.APP_PORT
  ], { env: appEnv, cwd: data }, true);
  await waitForSocket(upstreamSocket);
}

// Dopame starts one Bun backend per desktop window. Keep a single database
// and Saltcorn server for the profile, with a private HTTP proxy in each window.
async function joinServices() {
  await mkdir(data, { recursive: true, mode: 0o700 });
  const owner = join(data, ".service-socket");
  const lock = openSync(join(data, ".services.lock"), "a", 0o600);
  while (!stopping) {
    const claim = spawnSync("flock", ["-n", "3"], {
      stdio: ["ignore", "ignore", "inherit", lock],
    });
    if (claim.error) throw claim.error;
    if (claim.status === 0) {
      ready = false;
      await rm(owner, { force: true });
      await boot();
      proxySocket = upstreamSocket;
      await writeFile(owner + ".tmp", upstreamSocket);
      await rename(owner + ".tmp", owner);
      ready = true;
      return;
    }
    if (claim.status !== 1) throw Error("Could not lock Saltcorn services");
    let peer;
    try {
      peer = await readFile(owner, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (peer) {
      proxySocket = peer;
      // When the owning window closes, another open window takes its place.
      while (!stopping && (await socketAvailable(peer))) {
        ready = true;
        await delay(1500);
      }
    }
    ready = false;
    status = "Connecting to the local Saltcorn server";
    await delay(350);
  }
}

const server = createServer((req, res) => {
  if (req.url === "/_dopame/ready") {
    res.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify({ ready, failure, status }));
    return;
  }
  const path = (req.url || "/").split("?")[0];
  const windowNavigation = path === "/" || req.headers["sec-fetch-mode"] === "navigate";
  if (req.method === "GET" && req.headers["x-dopame-document"] !== "upstream" &&
      (windowNavigation || (!ready && (req.headers.accept || "").includes("text/html")))) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end('<!doctype html><meta charset="utf-8"><title>Saltcorn</title><p role="status">' + status +
      '</p><script>(' + launch.toString() + ')()</script>');
    return;
  }
  if (!ready) {
    res.writeHead(503, { "retry-after": "1" });
    res.end();
    return;
  }
  const proxy = request(
    {
      socketPath: proxySocket,
      method: req.method,
      path: req.url,
      headers: { ...req.headers, host: "acde.local" },
    },
    (reply) => {
      res.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(res);
    },
  );
  proxy.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  res.on("close", () => proxy.destroy());
  req.pipe(proxy);
});
server.on("upgrade", (req, client, head) => {
  if (!ready) {
    client.destroy();
    return;
  }
  const peer = createConnection(proxySocket, () => {
    const headers = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2)
      headers.push(req.rawHeaders[i] + ": " + req.rawHeaders[i + 1]);
    peer.write(
      req.method +
        " " +
        req.url +
        " HTTP/" +
        req.httpVersion +
        "\r\n" +
        headers.join("\r\n") +
        "\r\n\r\n",
    );
    if (head.length) peer.write(head);
    peer.pipe(client);
    client.pipe(peer);
  });
  client.on("error", () => peer.destroy());
  peer.on("error", () => client.destroy());
  client.on("close", () => peer.destroy());
  peer.on("close", () => client.destroy());
});
server.listen(3000);
joinServices().catch((error) => {
  failure = true;
  status = "Saltcorn could not start. See the application log for details.";
  console.error(error);
  for (const child of children) child.kill("SIGTERM");
});
