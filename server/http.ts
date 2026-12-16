import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import type { Store } from "./store.ts";
import type { AgentAdapter } from "./model.ts";
import { hash } from "./model.ts";
import type { Health, Role } from "../shared.ts";

export function launchPage(port: number, token: string) {
  const target = "http://127.0.0.1:" + port + "/#" + token;
  return (
    '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><script>location.replace(' +
    JSON.stringify(target) +
    ")</script>"
  );
}

export function viewer(
  store: Store,
  adapters: Map<string, AgentAdapter>,
  health: Health,
  dist: string,
  { server = createServer(), config = "" }: { server?: Server; config?: string } = {},
) {
  const token = randomBytes(32).toString("hex");
  const cookie = "trace_" + token.slice(0, 12) + "=" + randomBytes(32).toString("hex");
  const clients = new Set<ServerResponse>();
  server.on("request", async (req, res) => {
    const address = server.address();
    const host = "127.0.0.1:" + (address && typeof address !== "string" ? address.port : 0);
    const send = (data: unknown, code = 200) => {
      res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(data));
    };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    const origin = "http://" + host;
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin))
      return send(null, 403);
    try {
      const url = new URL(req.url || "/", origin);
      const path = url.pathname;
      // A second launcher can verify the private page without sending it to the listener.
      const probe = req.headers["x-trace-probe"];
      if (
        path === "/" &&
        req.method === "HEAD" &&
        typeof probe === "string" &&
        address &&
        typeof address !== "string"
      ) {
        const page = launchPage(address.port, token);
        res.setHeader("X-Trace-Viewer", hash(probe, page));
        res.setHeader("X-Trace-Config", hash(probe, page, config));
        return res.end();
      }
      if (
        path === "/api/login" &&
        req.method === "POST" &&
        req.headers.origin === origin &&
        req.headers.authorization === "Bearer " + token
      ) {
        res.setHeader("Set-Cookie", cookie + "; HttpOnly; SameSite=Strict; Path=/api");
        return send(true);
      }
      if (req.method !== "GET") return send(null, 405);
      if (path === "/" || /^\/assets\/[\w.-]+\.(css|js)$/.test(path)) {
        const file = await readFile(join(dist, path === "/" ? "index.html" : path));
        res.writeHead(200, {
          "Content-Type":
            path === "/"
              ? "text/html; charset=utf-8"
              : path.endsWith(".css")
                ? "text/css"
                : "text/javascript",
        });
        return res.end(file);
      }
      if (!req.headers.cookie?.split(/;\s*/).includes(cookie)) return send(null, 401);
      const cursor = Number(url.searchParams.get("cursor") ?? 0);
      if (!Number.isSafeInteger(cursor) || cursor < 0) return send(null, 400);
      if (path === "/api/health") return send(health);
      if (path === "/api/events") {
        res.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
        res.write("event: ready\ndata: {}\n\n");
        clients.add(res);
        res.on("close", () => clients.delete(res));
        return;
      }
      if (path === "/api/sessions") {
        const scope =
          url.searchParams.get("scope") ??
          (url.searchParams.get("hideBackground") === "1" ? "user" : "all");
        if (scope !== "user" && scope !== "background" && scope !== "all") return send(null, 400);
        return send(store.list((url.searchParams.get("q") || "").trim().slice(0, 128), cursor, scope));
      }
      const found = path.match(
        /^\/api\/(sessions|turns|spans)\/([a-f0-9]{32})(?:\/(turns|tree|payload\/[a-z_]+))?$/,
      );
      if (!found) return send(null, 404);
      const [, kind, id, action] = found;
      let value: unknown;
      if (kind === "sessions") {
        if (!action) value = store.session(id);
        if (action === "turns") value = store.turns(id, cursor);
      } else if (kind === "turns" && action === "tree") value = store.tree(id);
      else if (kind === "spans") {
        if (!action) value = store.span(id);
        else if (action.startsWith("payload/")) {
          const abort = new AbortController();
          res.on("close", () => abort.abort());
          value = await store.payload(
            id,
            action.slice(8) as Role,
            adapters,
            abort.signal,
            url.searchParams.get("revision") || undefined,
          );
        }
      }
      if (value === undefined) return send(null, 404);
      send(value);
    } catch {
      if (!res.headersSent) send({ error: "查询失败" }, 500);
      else res.end();
    }
  });
  function notify(session: string, revision: string) {
    const update = "data: " + JSON.stringify({ session, revision }) + "\n\n";
    for (const res of clients) res.write(update);
  }
  return {
    server,
    token,
    notify,
    close: () => {
      for (const res of clients) res.end();
      server.close();
      server.closeAllConnections();
    },
  };
}
