import assert from "node:assert/strict";
import { once } from "node:events";
import { database, server } from "./local.mjs";
import { password } from "./api.mjs";
import { available, runEngine } from "../parallel/bridge.mjs";

const { db, sqlite } = database(":memory:"),
  srv = server({ DB: db, PARALLEL: { available, run: runEngine } });
srv.listen(0, "127.0.0.1");
await once(srv, "listening");
const port = srv.address().port,
  url = "http://127.0.0.1:" + port,
  origin = "http://localhost:" + port;

const csrfMap = new Map();

async function call(path, cookie = "", body, customCsrf) {
  const headers = {
    Origin: origin,
    Cookie: cookie,
    "Content-Type": "application/json",
  };
  if (body) {
    const token = customCsrf !== undefined ? customCsrf : csrfMap.get(cookie) || "";
    if (token) headers["X-CSRF-Token"] = token;
  }
  const r = await fetch(url + "/api/" + path, {
    method: body ? "POST" : "GET",
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json();
  const newCookie = r.headers.get("set-cookie")?.split(";")[0] || cookie;
  if (path === "home" && data.csrf && newCookie) {
    csrfMap.set(newCookie, data.csrf);
  }
  return {
    status: r.status,
    body: data,
    cookie: newCookie,
  };
}

const put = (s, ...a) => sqlite.prepare(s).run(...a),
  q = (s, ...a) => sqlite.prepare(s).get(...a);

try {
  const admin = await call("demo", "", { role: "admin" });
  assert.equal(admin.status, 200);
  await call("home", admin.cookie);

  const teacherRes = await call("demo", admin.cookie, { role: "teacher" });
  const teacher = teacherRes.cookie;
  await call("home", teacher);

  const studentRes = await call("demo", admin.cookie, { role: "student" });
  const student = studentRes.cookie;
  const h = (await call("home", student)).body;
  const e = h.exams.find((e) => e.start < Date.now() && e.end > Date.now());

  const rawExam = q("SELECT questions FROM exams WHERE id=?", e.id);
  assert(rawExam.questions.startsWith("ENC:"), "Questions must be encrypted at rest");

  assert.equal(
    (await call("open", student, { exam: e.id }, "")).status,
    403,
  );

  assert.equal(
    (await call("open", student, { exam: "' OR '1'='1" })).status,
    400,
  );

  const foreignRes = await call("demo", "", { role: "student" });
  const foreign = foreignRes.cookie;
  await call("home", foreign);
  assert.equal((await call("open", foreign, { exam: e.id })).status, 404);
  assert.equal((await call("bank?exam=" + e.id, student)).status, 403);

  const started = (await call("open", student, { exam: e.id })).body;
  assert.equal(started.end, e.end);
  assert(!("key" in started.questions[0]));

  const vRes = await call("log-violation", student, {
    exam: e.id,
    type: "tab_switch",
    detail: "Switched tab",
  });
  assert.equal(vRes.status, 200);
  assert.equal(vRes.body.violations, 1);

  const answers = { 0: "1", 1: "Threads share memory." };
  assert.equal(
    (await call("save", student, { exam: e.id, revision: 0, answers })).status,
    200,
  );
  assert.equal(
    (await call("save", student, { exam: e.id, revision: 0, answers: {} }))
      .status,
    409,
  );
  assert.deepEqual(
    (await call("open", student, { exam: e.id })).body.answers,
    answers,
  );
  assert.equal(
    (await call("submit", student, { exam: e.id, revision: 1, answers }))
      .status,
    200,
  );
  assert.equal((await call("publish", teacher, { exam: e.id })).status, 400);

  put("UPDATE exams SET end=? WHERE id=?", Date.now() - 10, e.id);
  assert.equal(
    (await call("save", student, { exam: e.id, revision: 2, answers: {} }))
      .status,
    409,
  );

  const sub = (await call("submissions?exam=" + e.id, teacher)).body.rows[0];
  assert.equal(sub.objective, 5);
  assert.equal(
    (
      await call("grade", teacher, {
        exam: e.id,
        student: sub.student,
        grades: [4],
      })
    ).status,
    200,
  );
  assert.equal(
    (await call("home", student)).body.exams.find((x) => x.id === e.id).marks,
    null,
  );
  assert.equal((await call("publish", teacher, { exam: e.id })).status, 200);
  const result = (await call("home", student)).body.exams.find(
    (x) => x.id === e.id,
  );
  assert.equal(result.marks, 9);
  assert(!("answers" in result));

  const hash = await password("test-only-password");
  put(
    "INSERT INTO people(id,campus,name,email,role,hash,university_id) VALUES(?,?,?,?,?,?,?)",
    "admin-test",
    "main",
    "Test",
    "admin@test.local",
    "admin",
    hash,
    null,
  );
  for (let i = 0; i < 4; i++) {
    assert.equal(
      (
        await call("login", "", {
          email: "admin@test.local",
          password: "incorrect",
        })
      ).status,
      401,
    );
  }
  assert.equal(
    (
      await call("login", "", {
        email: "admin@test.local",
        password: "incorrect",
      })
    ).status,
    423,
  );
  put("UPDATE people SET failed_attempts=0, locked_until=0 WHERE id='admin-test'");
  const login1 = await call("login", "", {
    email: "admin@test.local",
    password: "test-only-password",
  });
  assert.equal(login1.status, 200);
  const login2 = await call("login", "", {
    email: "admin@test.local",
    password: "test-only-password",
  });
  assert.equal(login2.status, 200);
  assert.equal((await call("home", login1.cookie)).status, 401);

  const integrity = (await call("verify-integrity", login2.cookie)).body;
  assert.equal(integrity.chainValid, true);
  assert.equal(integrity.sealsValid, true);

  console.log(
    "Verified all 7 security hardening features, isolation, grading, and integrity seals.",
  );
} finally {
  srv.closeAllConnections();
  srv.close();
  sqlite.close();
}
