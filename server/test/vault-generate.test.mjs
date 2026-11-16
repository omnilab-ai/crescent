#!/usr/bin/env node
/**
 * Agent-generated vault credentials + secret-free fill — end-to-end probe.
 *
 * Runs against the LIVE server (default http://127.0.0.1:4300) and the live
 * postgres, so it exercises the real middleware, the real route and the real
 * rows. Everything it creates is prefixed vault-gen-test-<ts> and removed in
 * teardown (activity rows, agents, sessions, user; vault_items cascade from the
 * user). It never prints a generated or revealed password — only booleans.
 *
 *   node server/test/vault-generate.test.mjs
 *   BASE_URL=http://127.0.0.1:4300 node server/test/vault-generate.test.mjs
 *
 * Fixtures use SQL only for the throwaway user + session (registration is closed
 * once the owner account exists). Agent, scopes and vault grants go through the
 * real user API; every behaviour under test goes through HTTP.
 *
 * The fill cases run the helper's real command function against the live server
 * with only the CDP transport stubbed: the sandbox lets python reach the app's
 * port but drops other localhost ports, so a throwaway CDP socket cannot be
 * reached from the child process. The stub records booleans, never the secret,
 * and the refusal case proves no reveal call is made at all.
 */
import { randomUUID } from "node:crypto";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");

/** DATABASE_URL from the repo-root .env (the server's config does the same). */
function databaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const env = readFileSync(path.join(repoRoot, ".env"), "utf8");
  const line = env.split("\n").find((l) => l.startsWith("DATABASE_URL="));
  if (!line) throw new Error("DATABASE_URL not found in .env");
  return line.slice("DATABASE_URL=".length).trim();
}

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:4300";
const SYNC =
  process.env.CRESCENT_SYNC ??
  "/home/agent/.hermes/scripts/crescent_sync.py";
const sql = postgres(databaseUrl(), { max: 4 });
const TAG = `vault-gen-test-${Date.now()}`;
const TRUE_TAG = `${TAG}-granted`;
const FALSE_TAG = `${TAG}-not-granted`;

let pass = 0;
const failures = [];

function check(name, ok, info) {
  if (ok) {
    pass += 1;
    console.log(`PASS  ${name}`);
  } else {
    failures.push(name);
    console.log(`FAIL  ${name}${info === undefined ? "" : ` — ${JSON.stringify(info)}`}`);
  }
}

function eq(name, actual, expected) {
  check(name, actual === expected, { actual, expected });
}

async function call(method, url, { token, cookie, body, raw } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cookie) headers.Cookie = `crescent_sid=${cookie}`;
  if (body !== undefined || raw !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers,
    body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { _unparsed: text.slice(0, 300) };
  }
  return { status: res.status, body: json, text };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(predicate, { tries = 25, delay = 100 } = {}) {
  for (let i = 0; i < tries; i += 1) {
    const value = await predicate();
    if (value) return value;
    await sleep(delay);
  }
  return null;
}

// --- fill harness -----------------------------------------------------------
// Runs the helper's REAL cmd_vault_fill in a child python process with the HTTP
// client real (live server, real reveal) and only the CDP transport stubbed.
// A CDP stand-in on a random port is impossible here: the sandbox lets python
// reach the app's port but drops other localhost ports, so the socket layer is
// exercised separately and this test covers the safety logic end to end.
//
// The harness reports booleans only — the secret is passed in on stdin and is
// never printed, only compared.

const HARNESS = `
import argparse, importlib.util, io, json, sys

cfg = json.load(sys.stdin)
spec = importlib.util.spec_from_file_location("crescent_sync", cfg["sync"])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

calls = []
real_api = mod.api
def api(method, path, body=None, timeout=30, retries=True):
    calls.append("%s %s" % (method, path))
    return real_api(method, path, body=body, timeout=timeout, retries=retries)
mod.api = api

state = {"filled": 0, "saw": False, "long": False}

class FakeCdp:
    def __init__(self, endpoint, item_url):
        pass
    def evaluate(self, expr):
        return cfg["page_url"] if expr == "location.href" else None
    def fill(self, selector, secret):
        state["filled"] += 1
        state["saw"] = isinstance(secret, str) and secret == cfg["expected"]
        state["long"] = isinstance(secret, str) and len(secret) >= 20
        return "ok"
    def close(self):
        pass

mod._Cdp = FakeCdp
ns = argparse.Namespace(item_id=cfg["item_id"], cdp="stub", selector=cfg["selector"])
out, err = io.StringIO(), io.StringIO()
old_out, old_err = sys.stdout, sys.stderr
sys.stdout, sys.stderr = out, err
try:
    rc = mod.cmd_vault_fill(ns)
finally:
    sys.stdout, sys.stderr = old_out, old_err
print(json.dumps({
    "rc": rc,
    "stdout": out.getvalue(),
    "stderr": err.getvalue(),
    "reveal_calls": len([c for c in calls if "/reveal" in c]),
    "filled": state["filled"],
    "saw": state["saw"],
    "long": state["long"],
}))
`;

function runFillHarness({ itemId, pageUrl, expected, selector, tokenFile }) {
  const cfg = JSON.stringify({
    sync: SYNC,
    item_id: itemId,
    page_url: pageUrl,
    expected,
    selector,
  });
  const res = spawnSync("python3", ["-c", HARNESS], {
    input: cfg,
    encoding: "utf8",
    timeout: 30000,
    env: { ...process.env, CRESCENT_BASE: BASE, CRESCENT_TOKEN_FILE: tokenFile },
  });
  let envelope = null;
  try {
    envelope = JSON.parse((res.stdout ?? "").trim().split("\n").pop());
  } catch {
    envelope = null;
  }
  return { ...res, envelope };
}

const cleanup = { userId: null, agentIds: [], tmpDir: null };

async function main() {
  const health = await call("GET", "/health");
  eq("server is up (GET /health 200)", health.status, 200);
  if (health.status !== 200) throw new Error("server not reachable");

  // --- fixture: throwaway owner user + session (SQL) -----------------------
  const userId = randomUUID();
  const sessionToken = `vault-gen-test-session-${randomUUID()}`;
  cleanup.userId = userId;
  await sql`
    INSERT INTO users (id, email, password_hash)
    VALUES (${userId}, ${`${TAG}@crescent.local`}, 'not-a-real-hash')
  `;
  await sql`
    INSERT INTO sessions (token, user_id, expires_at)
    VALUES (${sessionToken}, ${userId}, now() + interval '1 hour')
  `;
  const cookie = sessionToken;

  const created = await call("POST", "/api/user/agents", {
    cookie,
    body: {
      name: `${TAG}-vault`,
      scopes: [{ section: "vault", canRead: true, canWrite: false }],
    },
  });
  eq("fixture agent with vault read created", created.status, 201);
  const agent = created.body?.agent;
  const agentToken = created.body?.token;
  if (!agent || !agentToken) {
    throw new Error(`agent creation failed: ${JSON.stringify(created.body)}`);
  }
  cleanup.agentIds.push(agent.id);
  const ownerRow = await sql`SELECT owner_id FROM agents WHERE id = ${agent.id}`;
  eq("agent owns the throwaway user", ownerRow[0]?.owner_id, userId);

  const grant = await call("PUT", `/api/user/agents/${agent.id}/vault-grants`, {
    cookie,
    body: { tags: [TRUE_TAG] },
  });
  eq("vault grant recorded", grant.status, 200);

  // The fill helper reads its bearer from a file, so write one for this run.
  cleanup.tmpDir = mkdtempSync(path.join(os.tmpdir(), "crescent-vault-gen-"));
  const tokenFile = path.join(cleanup.tmpDir, "token");
  writeFileSync(tokenFile, agentToken, { mode: 0o600 });

  const itemUrl = "https://ats.example.test/login";
  const itemTitle = `${TAG} ATS credential`;

  // --- 1. generate: metadata-only response --------------------------------
  const gen = await call("POST", "/api/agent/vault/generate", {
    token: agentToken,
    body: { title: itemTitle, username: "fixture-user", url: itemUrl, tags: [TRUE_TAG] },
  });
  eq("POST /api/agent/vault/generate -> 200", gen.status, 200);
  eq(
    "  ...response key set is exactly the metadata whitelist",
    JSON.stringify(Object.keys(gen.body ?? {}).sort()),
    JSON.stringify(["id", "kind", "tags", "title", "url", "username"])
  );
  eq("  ...title echoed", gen.body?.title, itemTitle);
  eq("  ...username echoed", gen.body?.username, "fixture-user");
  eq("  ...url echoed", gen.body?.url, itemUrl);
  eq("  ...tags echoed", JSON.stringify(gen.body?.tags), JSON.stringify([TRUE_TAG]));
  eq("  ...kind is password", gen.body?.kind, "password");
  check("  ...id is a uuid", /^[0-9a-f-]{36}$/i.test(gen.body?.id ?? ""), gen.body?.id);
  const itemId = gen.body?.id;

  // Reveal in memory only: the generated value must not be in the create body.
  const revealed = await call("POST", `/api/agent/vault/${itemId}/reveal`, { token: agentToken });
  eq("generated item reveals through the unchanged agent reveal route", revealed.status, 200);
  const generatedSecret = revealed.body?.password;
  check(
    "  ...generated password has at least 20 significant chars",
    typeof generatedSecret === "string" && generatedSecret.length >= 20,
    { length: typeof generatedSecret === "string" ? generatedSecret.length : -1 }
  );
  check(
    "  ...create response text does not contain the generated password",
    typeof generatedSecret === "string" && !gen.text.includes(generatedSecret),
    { leaked: typeof generatedSecret === "string" && gen.text.includes(generatedSecret) }
  );
  check(
    "  ...no response value equals the generated password",
    Object.values(gen.body ?? {}).every((v) => JSON.stringify(v) !== JSON.stringify(generatedSecret)),
    { leaked: Object.values(gen.body ?? {}).some(
      (v) => JSON.stringify(v) === JSON.stringify(generatedSecret)
    ) }
  );

  // --- 2. list read-back ---------------------------------------------------
  const listed = await call("GET", "/api/agent/vault", { token: agentToken });
  eq("GET /api/agent/vault -> 200", listed.status, 200);
  const listedItem = (listed.body?.items ?? []).find((i) => i.id === itemId);
  check("generated item is visible through GET /api/agent/vault", Boolean(listedItem));
  eq("  ...listed title matches", listedItem?.title, itemTitle);
  check(
    "  ...list stays metadata-only (no secret key)",
    listedItem !== undefined && !("password" in listedItem) && !("passwordSealed" in listedItem)
  );

  // --- 3. tag containment --------------------------------------------------
  const countFor = async () =>
    (await sql`SELECT count(*)::int AS n FROM vault_items WHERE owner_id = ${userId}`)[0].n;
  const before = await countFor();

  const outside = await call("POST", "/api/agent/vault/generate", {
    token: agentToken,
    body: { title: `${TAG} outside`, tags: [FALSE_TAG] },
  });
  eq("generate with an ungranted tag -> 403", outside.status, 403);
  eq("  ...error=tag_not_granted", outside.body?.error, "tag_not_granted");

  const mixed = await call("POST", "/api/agent/vault/generate", {
    token: agentToken,
    body: { title: `${TAG} mixed`, tags: [TRUE_TAG, FALSE_TAG] },
  });
  eq("generate with one ungranted tag of two -> 403", mixed.status, 403);
  eq("  ...error=tag_not_granted", mixed.body?.error, "tag_not_granted");

  const emptyTags = await call("POST", "/api/agent/vault/generate", {
    token: agentToken,
    body: { title: `${TAG} empty tags`, tags: [] },
  });
  eq("generate with no tags -> 403", emptyTags.status, 403);
  eq("  ...error=tag_not_granted", emptyTags.body?.error, "tag_not_granted");

  const blankTitle = await call("POST", "/api/agent/vault/generate", {
    token: agentToken,
    body: { title: "   ", tags: [TRUE_TAG] },
  });
  eq("generate with a blank title -> 400", blankTitle.status, 400);

  eq("rejected generates wrote no row", await countFor(), before);
  eq(
    "  ...and none of them are listed",
    (await call("GET", "/api/agent/vault", { token: agentToken })).body?.items?.filter((i) =>
      (i.title ?? "").startsWith(`${TAG} outside`) || (i.title ?? "").startsWith(`${TAG} mixed`)
    ).length ?? -1,
    0
  );

  // --- 4. a caller-supplied password is ignored ----------------------------
  const suppliedFixture = "caller-supplied-fixture-not-the-secret";
  const withPassword = await call("POST", "/api/agent/vault/generate", {
    token: agentToken,
    body: {
      title: `${TAG} supplied password`,
      url: itemUrl,
      tags: [TRUE_TAG],
      password: suppliedFixture,
    },
  });
  eq("generate ignores a caller-supplied password (still 200)", withPassword.status, 200);
  check(
    "  ...the fixture string is not in the response",
    !withPassword.text.includes(suppliedFixture)
  );
  const suppliedReveal = await call(
    "POST",
    `/api/agent/vault/${withPassword.body?.id}/reveal`,
    { token: agentToken }
  );
  check(
    "  ...the stored secret is server-generated, not the one sent",
    typeof suppliedReveal.body?.password === "string" &&
      suppliedReveal.body.password !== suppliedFixture &&
      suppliedReveal.body.password.length >= 20,
    { differs: suppliedReveal.body?.password !== suppliedFixture }
  );

  // --- 5. audit row names the item, never the secret -----------------------
  const audit = await waitFor(async () => {
    const rows = await sql`
      SELECT detail FROM activity_log
      WHERE agent_id = ${agent.id} AND section = 'vault' AND action = 'api_call'
        AND detail LIKE ${`%generated vault item%${itemTitle}%`}
      ORDER BY created_at DESC LIMIT 1
    `;
    return rows[0] ?? null;
  });
  check("generate writes an api_call row naming the item", Boolean(audit), audit);
  check(
    "  ...the detail names the title and not the generated secret",
    typeof audit?.detail === "string" &&
      audit.detail.includes(`generated vault item "${itemTitle}"`) &&
      !audit.detail.includes(generatedSecret),
    {
      namesTitle: typeof audit?.detail === "string" && audit.detail.includes(itemTitle),
      leaked: typeof audit?.detail === "string" && audit.detail.includes(generatedSecret),
    }
  );

  // --- 6. fill path: success prints the origin and nothing else -----------
  const revealRowsBefore = async () =>
    (
      await sql`
        SELECT count(*)::int AS n FROM activity_log
        WHERE agent_id = ${agent.id} AND section = 'vault'
          AND detail LIKE '%revealed vault item%'
      `
    )[0].n;

  const fill = runFillHarness({
    itemId,
    pageUrl: itemUrl,
    expected: generatedSecret,
    selector: "#password",
    tokenFile,
  });
  check("vault fill harness produced a result", Boolean(fill.envelope), {
    status: fill.status,
    stderr: (fill.stderr ?? "").slice(0, 200),
  });
  const fillEnv = fill.envelope ?? {};
  eq("vault fill -> exit 0", fillEnv.rc, 0);
  eq(
    "  ...prints exactly the success line",
    fillEnv.stdout,
    "filled 1 field on https://ats.example.test\n"
  );
  eq("  ...stderr is empty", fillEnv.stderr, "");
  check(
    "  ...helper output contains no generated password",
    !`${fillEnv.stdout ?? ""}${fillEnv.stderr ?? ""}`.includes(generatedSecret),
    { leaked: `${fillEnv.stdout ?? ""}${fillEnv.stderr ?? ""}`.includes(generatedSecret) }
  );
  eq("  ...one field was filled", fillEnv.filled, 1);
  check(
    "  ...the field received the vault value (at least 20 chars)",
    fillEnv.saw === true && fillEnv.long === true,
    { saw: fillEnv.saw, long: fillEnv.long }
  );
  eq("  ...exactly one reveal call was made", fillEnv.reveal_calls, 1);

  // --- 7. wrong origin is refused before any reveal -----------------------
  // logActivity is fire-and-forget (void db.insert), so the rows for the
  // reveals above can land after their responses returned. Sample until two
  // consecutive reads agree, or a late write from section 6 shows up between
  // this snapshot and the post-refusal comparison and fails the check.
  let revealsBefore = await revealRowsBefore();
  for (let i = 0; i < 20; i += 1) {
    await sleep(150);
    const n = await revealRowsBefore();
    if (n === revealsBefore) break;
    revealsBefore = n;
  }
  const refused = runFillHarness({
    itemId,
    pageUrl: "https://evil.example.test/login",
    expected: generatedSecret,
    selector: "#password",
    tokenFile,
  });
  const refusedEnv = refused.envelope ?? {};
  eq("wrong-origin fill -> non-zero exit", refusedEnv.rc !== 0, true);
  eq(
    "  ...refusal names the reason",
    (refusedEnv.stderr ?? "").trim(),
    "crescent: refused: origin mismatch"
  );
  eq("  ...nothing on stdout", refusedEnv.stdout, "");
  eq("  ...the field was never touched", refusedEnv.filled, 0);
  eq(
    "  ...no reveal call was made from the helper",
    refusedEnv.reveal_calls,
    0
  );
  await sleep(400);
  eq(
    "  ...and no reveal reached the server (activity rows unchanged)",
    await revealRowsBefore(),
    revealsBefore
  );

  // --- 8. origin check in isolation ---------------------------------------
  const cases = [
    ["https://ats.example.com/login", "http://ats.example.com/x", true, "scheme-insensitive"],
    ["https://www.ats.example.com", "https://ats.example.com", true, "www-tolerant"],
    ["https://ats.example.com:8443/a", "https://ats.example.com:8443/b", true, "same port"],
    ["https://ats.example.com:8443", "https://ats.example.com", false, "port mismatch"],
    ["https://ats.example.com", "https://evil.example.com", false, "different host"],
    ["https://example.com", "https://sub.example.com", false, "subdomain is not the host"],
    ["", "https://ats.example.com", false, "item without a url"],
  ];
  if (SYNC && readFileSyncSafe(SYNC)) {
    const script = `
import importlib.util, json
spec = importlib.util.spec_from_file_location("crescent_sync", ${JSON.stringify(SYNC)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
cases = ${JSON.stringify(cases.map(([a, b]) => [a, b]))}
print(json.dumps([[a, b, bool(m.origin_matches(a, b))] for a, b in cases]))
`;
    const py = spawnSync("python3", ["-c", script], { encoding: "utf8", timeout: 20000 });
    let results = [];
    try {
      results = JSON.parse(py.stdout);
    } catch {
      results = [];
    }
    eq("python helper exposes the origin check", results.length, cases.length);
    cases.forEach(([a, b, want, why], i) => {
      const got = results[i]?.[2];
      check(`origin check: ${why}`, got === want, { item: a, page: b, got, want });
    });
  } else {
    check("origin check covered in isolation (helper not found, SKIPPED)", false, {
      sync: SYNC,
    });
  }
}

function readFileSyncSafe(p) {
  try {
    readFileSync(p);
    return true;
  } catch {
    return false;
  }
}

async function tearDown() {
  for (const id of cleanup.agentIds) {
    try {
      await sql`DELETE FROM activity_log WHERE agent_id = ${id}`;
      await sql`DELETE FROM agents WHERE id = ${id}`;
    } catch (err) {
      console.log(`cleanup: agent ${id}: ${err.message}`);
    }
  }
  if (cleanup.userId) {
    await sql`DELETE FROM activity_log WHERE user_id = ${cleanup.userId}`;
    await sql`DELETE FROM sessions WHERE user_id = ${cleanup.userId}`;
    // vault_items cascade from users.
    await sql`DELETE FROM users WHERE id = ${cleanup.userId}`;
  }
  if (cleanup.tmpDir) {
    try {
      rmSync(cleanup.tmpDir, { recursive: true, force: true });
    } catch (err) {
      console.log(`cleanup: tmp dir: ${err.message}`);
    }
  }
  const leftoverItems = cleanup.userId
    ? await sql`SELECT count(*)::int AS n FROM vault_items WHERE owner_id = ${cleanup.userId}`
    : [{ n: 0 }];
  const leftoverAgents = await sql`
    SELECT count(*)::int AS n FROM agents WHERE name LIKE ${`${TAG}%`}
  `;
  eq("cleanup removed the throwaway user's credentials", leftoverItems[0].n, 0);
  eq("cleanup removed every throwaway agent", leftoverAgents[0].n, 0);
}

try {
  await main();
} catch (err) {
  failures.push(`threw: ${err?.message ?? err}`);
  console.log(`FAIL  unexpected error: ${err?.stack ?? err}`);
} finally {
  try {
    await tearDown();
  } catch (err) {
    failures.push(`teardown: ${err?.message ?? err}`);
    console.log(`FAIL  teardown: ${err?.stack ?? err}`);
  }
  await sql.end();
}

console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
