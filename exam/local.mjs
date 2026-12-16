// Standalone Node 24 runner for the same request handler used by the hosted Worker.
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { api, password } from "./api.mjs";
import { available, runEngine } from "../parallel/bridge.mjs";
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
export function database(file) {
  const sqlite = new DatabaseSync(file);
  sqlite.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
  if (
    !sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='people'",
      )
      .get()
  ) {
    sqlite.exec("BEGIN;" + read("./schema.sql") + "COMMIT;");
  }
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          const s = sqlite.prepare(sql);
          return {
            first: () => s.get(...args),
            all: () => ({ results: s.all(...args) }),
            run: () => ({ meta: s.run(...args) }),
          };
        },
      };
    },
    batch(items) {
      sqlite.exec("BEGIN");
      try {
        const result = items.map((s) => s.run());
        sqlite.exec("COMMIT");
        return result;
      } catch (e) {
        sqlite.exec("ROLLBACK");
        throw e;
      }
    },
  };
  return { db, sqlite };
}
export function server(env) {
  const html =
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ExamDesk | University examination portal</title><link rel="stylesheet" href="/style.css"><main id="root"></main><script src="/portal.js"></script></html>';
  const assets = {
    "/": ["text/html", html],
    "/style.css": ["text/css", read("../app/globals.css")],
    "/portal.js": ["text/javascript", read("../public/portal.js")],
  };
  const secHeaders = {
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
  };
  return createServer(async (req, res) => {
    try {
      const origin =
        env.PORTAL_ORIGIN || "http://localhost:" + res.socket.localPort;
      const u = new URL(req.url, origin);
      if (u.pathname.startsWith("/api/")) {
        let body = "",
          size = 0;
        for await (const part of req) {
          size += part.length;
          if (size > 1024 * 1024) {
            res.writeHead(413).end();
            return;
          }
          body += part;
        }
        const r = await api(
          new Request(u, {
            method: req.method,
            headers: req.headers,
            body: body || undefined,
          }),
          env,
        );
        res.writeHead(r.status, { ...secHeaders, ...Object.fromEntries(r.headers) });
        res.end(await r.text());
        return;
      }
      const asset = assets[u.pathname];
      if (!asset) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { ...secHeaders, "Content-Type": asset[0] + "; charset=utf-8" });
      res.end(asset[1]);
    } catch {
      res.writeHead(500).end("Request failed.");
    }
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { db, sqlite } = database(process.env.EXAM_DB || "examdesk.sqlite");
  if (process.argv[2] === "init-admin") {
    const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
    if (!ADMIN_EMAIL || !ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12)
      throw Error(
        "Set ADMIN_EMAIL and ADMIN_PASSWORD (minimum 12 characters).",
      );
    sqlite
      .prepare("INSERT INTO people(id,campus,name,email,role,hash,university_id) VALUES(?,?,?,?,?,?,?)")
      .run(
        crypto.randomUUID(),
        "main",
        "Campus Admin",
        ADMIN_EMAIL.toLowerCase(),
        "admin",
        await password(ADMIN_PASSWORD),
        null,
      );
    sqlite.close();
  } else {
    // Seed default test accounts on main campus if empty (admin, teacher1, student1, student2)
    const count = sqlite.prepare("SELECT count(*) n FROM people WHERE campus='main'").get().n;
    if (count === 0) {
      const accounts = [
        ["admin-main", "Campus Admin", "admin@university.edu", "admin", "Admin@123"],
        ["teacher1-main", "Dr. Zakia Qayyum", "teacher1@university.edu", "teacher", "Teacher@123"],
        ["student1-main", "Student One", "student1@university.edu", "student", "Student@123"],
        ["student2-main", "Student Two", "student2@university.edu", "student", "Student@123"],
      ];
      for (const [uid, name, email, role, pw] of accounts) {
        sqlite
          .prepare("INSERT INTO people(id,campus,name,email,role,hash,university_id) VALUES(?,?,?,?,?,?,?)")
          .run(uid, "main", name, email, role, await password(pw), null);
      }
      const secId = "sec-main-cs301";
      sqlite.prepare("INSERT INTO sections VALUES(?,?,?,?)").run(secId, "main", "CS-301 · Parallel & Distributed Computing", "teacher1-main");
      sqlite.prepare("INSERT INTO roster VALUES(?,?)").run(secId, "student1-main");
      sqlite.prepare("INSERT INTO roster VALUES(?,?)").run(secId, "student2-main");
    }
    const port = Number(process.env.PORT || 3000);
    server({
      ...process.env,
      DB: db,
      PARALLEL: { available, run: runEngine },
    }).listen(port, "127.0.0.1", () =>
      console.log("ExamDesk is running at http://localhost:" + port),
    );
  }
}
