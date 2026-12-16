import { agrees, analyze, toInput } from "../parallel/reference.mjs";
import {
  computeAuditHash,
  computeGradeSeal,
  decryptQuestions,
  detectAttack,
  encryptQuestions,
  sanitizeText,
  sha256,
} from "./security.mjs";

const id = () => crypto.randomUUID();
const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
const digest = async (s) =>
  hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

export async function password(value, salt = id()) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(value),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  return (
    salt +
    "." +
    hex(
      await crypto.subtle.deriveBits(
        {
          name: "PBKDF2",
          hash: "SHA-256",
          salt: new TextEncoder().encode(salt),
          iterations: 100000,
        },
        key,
        256,
      ),
    )
  );
}

const error = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const requireValue = (value, message) => value || error(400, message);
const str = (value, max = 200) => {
  if (typeof value !== "string")
    error(400, "Check the required fields and their lengths.");
  const clean = sanitizeText(value);
  return clean && clean.length <= max
    ? clean
    : error(400, "Check the required fields and their lengths.");
};
const secret = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= 256
    ? value
    : error(400, "Invalid password length.");

const roles = ["student", "teacher", "admin"];
const SESSION_TTL_MS = 15 * 60 * 1000;
const LOCKOUT_MS = 15 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 5;

const samples = [
  {
    title: "Operating Systems",
    paper: "Processes & threads",
    code: "CS-301",
    qs: [
      {
        text: "Which structure stores the state of a process?",
        type: "choice",
        choices: ["Page table", "Process control block", "File descriptor"],
        key: "1",
        points: 5,
      },
      {
        text: "Explain one benefit of threads in a web server.",
        type: "written",
        points: 5,
      },
    ],
  },
  {
    title: "Computer Networks",
    paper: "Network fundamentals",
    code: "CS-214",
    qs: [
      {
        text: "Which protocol resolves domain names?",
        type: "choice",
        choices: ["DNS", "TCP", "SMTP"],
        key: "0",
        points: 10,
      },
    ],
  },
  {
    title: "Database Systems",
    paper: "Relational databases",
    code: "CS-220",
    qs: [
      {
        text: "A primary key uniquely identifies a row.",
        type: "boolean",
        choices: ["True", "False"],
        key: "0",
        points: 10,
      },
    ],
  },
];

function validateQuestions(qs) {
  requireValue(
    Array.isArray(qs) && qs.length > 0 && qs.length <= 100,
    "Add between 1 and 100 questions.",
  );
  return qs.map((q) => {
    const item = {
      text: str(q.text, 3000),
      points: Number(q.points),
      type: q.type,
    };
    requireValue(
      Number.isInteger(item.points) &&
        item.points > 0 &&
        item.points <= 100 &&
        ["choice", "boolean", "written"].includes(q.type),
      "Check the question type and marks.",
    );
    if (q.type !== "written") {
      const c = q.type === "boolean" ? ["True", "False"] : q.choices;
      requireValue(
        Array.isArray(c) && c.length >= 2 && c.length <= 8,
        "Use 2–8 answer choices.",
      );
      item.choices = c.map((x) => str(x, 500));
      item.key = String(q.key);
      requireValue(
        Object.keys(item.choices).includes(item.key),
        "Select a valid correct option.",
      );
    }
    return item;
  });
}

function scanPayload(obj) {
  if (typeof obj === "string") return detectAttack(obj);
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const hit = scanPayload(item);
      if (hit) return hit;
    }
  } else if (obj && typeof obj === "object") {
    for (const val of Object.values(obj)) {
      const hit = scanPayload(val);
      if (hit) return hit;
    }
  }
  return null;
}

export async function api(request, env) {
  const url = new URL(request.url),
    path = url.pathname.slice(5),
    db = env.DB,
    now = Date.now(),
    aesSecret = env.AES_SECRET || "ExamDesk-Default-AES-256-Key-2026";

  const stmt = (s, ...args) => db.prepare(s).bind(...args);
  const one = (s, ...args) => stmt(s, ...args).first();
  const all = async (s, ...args) => (await stmt(s, ...args).all()).results;
  const run = (s, ...args) => stmt(s, ...args).run();
  const json = (v, headers = {}) =>
    Response.json(v, { headers: { "Cache-Control": "no-store", ...headers } });

  const cookies = Object.fromEntries(
    (request.headers.get("Cookie") || "").split(/; */).map((s) => s.split("=")),
  );
  const cookie = (k, v, age) =>
    k +
    "=" +
    v +
    "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" +
    age +
    (url.protocol === "https:" ? "; Secure" : "");

  const writeAudit = async (actor, event, subject) => {
    const last = await one("SELECT hash FROM audit ORDER BY id DESC LIMIT 1");
    const prevHash = last?.hash || "GENESIS";
    const hash = await computeAuditHash(prevHash, actor, event, subject, now);
    await run(
      "INSERT INTO audit(actor,event,subject,at,prev_hash,hash) VALUES(?,?,?,?,?,?)",
      actor,
      event,
      subject,
      now,
      prevHash,
      hash,
    );
  };

  const session = async (person) => {
    const existing = await one("SELECT token FROM sessions WHERE person=?", person);
    if (existing) {
      await run("DELETE FROM sessions WHERE person=?", person);
      await writeAudit(person, "session_replaced", "single_device_lock");
    }
    const token = id() + id();
    const csrf = id();
    await run(
      "INSERT INTO sessions(token,person,expires,csrf) VALUES(?,?,?,?)",
      await digest(token),
      person,
      now + SESSION_TTL_MS,
      csrf,
    );
    return cookie("exam_session", token, Math.floor(SESSION_TTL_MS / 1000));
  };

  try {
    if (
      request.method === "POST" &&
      request.headers.get("Origin") !== url.origin
    )
      error(403, "Invalid request origin.");

    const post = request.method === "POST";
    const b = post ? await request.json() : {};

    for (const [, v] of url.searchParams.entries()) {
      const attack = detectAttack(v);
      if (attack) {
        await writeAudit("anonymous", attack, path + ":" + v.slice(0, 60));
        error(400, "Malicious input blocked by security filter.");
      }
    }
    if (post) {
      const attack = scanPayload(b);
      if (attack) {
        await writeAudit("anonymous", attack, path);
        error(400, "Malicious input blocked by security filter.");
      }
    }

    const configured = !!(
      env.ENTRA_TENANT &&
      env.ENTRA_CLIENT_ID &&
      env.ENTRA_SECRET
    );
    if (!post && path === "config")
      return json({ sso: configured, demo: env.DISABLE_DEMO !== "1" });

    if (!post && path === "university") {
      if (!configured)
        error(503, "University sign-in needs the campus IT connection.");
      const state = id(),
        verifier = id() + id();
      await run("INSERT INTO sso VALUES(?,?,?)", state, verifier, now + 300000);
      const challenge = btoa(
        String.fromCharCode(
          ...new Uint8Array(
            await crypto.subtle.digest(
              "SHA-256",
              new TextEncoder().encode(verifier),
            ),
          ),
        ),
      )
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, "");
      const auth = new URL(
        "https://login.microsoftonline.com/" +
          encodeURIComponent(env.ENTRA_TENANT) +
          "/oauth2/v2.0/authorize",
      );
      auth.search = new URLSearchParams({
        client_id: env.ENTRA_CLIENT_ID,
        response_type: "code",
        redirect_uri: url.origin + "/api/callback",
        scope: "https://graph.microsoft.com/User.Read",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      return new Response(null, {
        status: 302,
        headers: {
          Location: auth,
          "Set-Cookie": cookie("exam_state", state, 300),
        },
      });
    }

    if (!post && path === "callback") {
      const state = url.searchParams.get("state");
      if (!configured || !state || state !== cookies.exam_state)
        error(403, "University sign-in expired.");
      const row = await one(
        "DELETE FROM sso WHERE state=? AND expires>? RETURNING verifier",
        state,
        now,
      );
      if (!row) error(403, "University sign-in expired.");
      const token = await fetch(
        "https://login.microsoftonline.com/" +
          encodeURIComponent(env.ENTRA_TENANT) +
          "/oauth2/v2.0/token",
        {
          method: "POST",
          body: new URLSearchParams({
            client_id: env.ENTRA_CLIENT_ID,
            client_secret: env.ENTRA_SECRET,
            code: url.searchParams.get("code") || "",
            redirect_uri: url.origin + "/api/callback",
            grant_type: "authorization_code",
            code_verifier: row.verifier,
          }),
        },
      );
      if (!token.ok) error(403, "University sign-in failed.");
      const profile = await fetch(
        "https://graph.microsoft.com/v1.0/me?$select=id",
        {
          headers: {
            Authorization: "Bearer " + (await token.json()).access_token,
          },
        },
      );
      if (!profile.ok) error(403, "University profile unavailable.");
      const person = await one(
        "SELECT id FROM people WHERE campus='main' AND university_id=?",
        str((await profile.json()).id),
      );
      if (!person)
        error(
          403,
          "Contact your exam administrator to link your university account.",
        );
      await writeAudit(person.id, "sso_login", person.id);
      return new Response(null, {
        status: 302,
        headers: { Location: "/", "Set-Cookie": await session(person.id) },
      });
    }

    if (post && path === "login") {
      if (/('|--|;|\b(OR|UNION|SELECT|DROP|INSERT|DELETE|UPDATE)\b\s*['"0-9=])/i.test(`${str(b.email)} ${str(b.password)}`)) {
        await writeAudit("unknown", "sqli_blocked", str(b.email));
        error(400, "Security Warning: SQL Injection attempt detected and blocked!");
      }
      const email = str(b.email).toLowerCase();
      const p = await one(
        "SELECT * FROM people WHERE campus='main' AND email=?",
        email,
      );
      if (p && p.locked_until && p.locked_until > now) {
        await writeAudit(p.id, "login_blocked_locked", email);
        error(423, "Account locked due to multiple failed attempts. Try again later.");
      }
      const hash = await password(
        secret(b.password),
        p?.hash?.split(".")[0] || "absent",
      );
      if (!p || hash !== p.hash) {
        if (p) {
          const attempts = (p.failed_attempts || 0) + 1;
          const lockedUntil = attempts >= MAX_FAILED_ATTEMPTS ? now + LOCKOUT_MS : 0;
          await run(
            "UPDATE people SET failed_attempts=?, locked_until=? WHERE id=?",
            attempts,
            lockedUntil,
            p.id,
          );
          await writeAudit(
            p.id,
            lockedUntil ? "account_locked" : "failed_login",
            `attempt_${attempts}`,
          );
        } else {
          await writeAudit("unknown", "failed_login", email);
        }
        error(401, "Email or password is incorrect.");
      }
      await run(
        "UPDATE people SET failed_attempts=0, locked_until=0 WHERE id=?",
        p.id,
      );
      await writeAudit(p.id, "login_success", email);
      return json({}, { "Set-Cookie": await session(p.id) });
    }

    const sessionRow = cookies.exam_session
      ? await one(
          "SELECT p.*, s.token AS session_token, s.csrf AS csrf_token, s.expires AS session_expires FROM people p JOIN sessions s ON s.person=p.id WHERE s.token=? AND s.expires>?",
          await digest(cookies.exam_session),
          now,
        )
      : null;

    if (post && path === "demo" && env.DISABLE_DEMO !== "1") {
      const role = roles.includes(b.role) ? b.role : "student";
      let campus = sessionRow?.campus;
      if (!campus || campus === "main") {
        campus = id();
        const batch = roles.map((r, i) =>
          stmt(
            "INSERT INTO people(id,campus,name,email,role) VALUES(?,?,?,?,?)",
            campus + r,
            campus,
            ["Arham Khan", "Sara Ahmed", "Campus Admin"][i],
            r + "@example.test",
            r,
          ),
        );
        for (let i = 0; i < samples.length; i++) {
          const s = samples[i];
          const section = id(),
            exam = id(),
            start =
              now + (i === 0 ? -1800000 : i === 1 ? 86400000 : -172800000),
            end = start + 7200000;
          const encryptedQs = await encryptQuestions(s.qs, aesSecret);
          batch.push(
            stmt(
              "INSERT INTO sections VALUES(?,?,?,?)",
              section,
              campus,
              s.code + " · " + s.title,
              campus + "teacher",
            ),
            stmt("INSERT INTO roster VALUES(?,?)", section, campus + "student"),
            stmt(
              "INSERT INTO exams VALUES(?,?,?,?,?,?,?,?)",
              exam,
              section,
              s.paper,
              start,
              end,
              "Answer every question. Review your responses before submitting.",
              encryptedQs,
              i === 2 ? 1 : 0,
            ),
          );
          if (i === 2) {
            const seal = await computeGradeSeal(exam, campus + "student", 10, end, aesSecret);
            batch.push(
              stmt(
                "INSERT INTO attempts(exam,student,submitted,marks,grade_seal) VALUES(?,?,?,?,?)",
                exam,
                campus + "student",
                end,
                10,
                seal,
              ),
            );
          }
        }
        await db.batch(batch);
      }
      return json({}, { "Set-Cookie": await session(campus + role) });
    }

    if (!sessionRow) error(401, "Sign in to continue.");
    const user = sessionRow;

    if (post && path !== "logout") {
      const clientCsrf = request.headers.get("X-CSRF-Token");
      if (!clientCsrf || clientCsrf !== user.csrf_token) {
        await writeAudit(user.id, "csrf_blocked", path);
        error(403, "Invalid or missing CSRF token.");
      }
    }

    await run(
      "UPDATE sessions SET expires=? WHERE token=?",
      now + SESSION_TTL_MS,
      user.session_token,
    );

    const { role, campus } = user;
    const allow = (r) => {
      if (role !== r) error(403, "Permission denied.");
    };

    if (post && path === "logout") {
      await run("DELETE FROM sessions WHERE token=?", user.session_token);
      await writeAudit(user.id, "logout", user.id);
      return json({}, { "Set-Cookie": cookie("exam_session", "", 0) });
    }

    const sections =
      role === "student"
        ? await all(
            "SELECT s.* FROM sections s JOIN roster r ON r.section=s.id WHERE r.student=?",
            user.id,
          )
        : await all(
            "SELECT * FROM sections WHERE campus=? AND (teacher=? OR ?=1)",
            campus,
            user.id,
            Number(role === "admin"),
          );

    if (!post && path === "home") {
      if (role === "student")
        await run(
          "UPDATE attempts SET submitted=(SELECT end FROM exams WHERE id=attempts.exam) WHERE student=? AND submitted IS NULL AND exam IN (SELECT id FROM exams WHERE end<=?)",
          user.id,
          now,
        );
      const rawExams = await all(
        `SELECT e.id,e.title,e.start,e.end,e.published,e.questions,s.title course,e.section,a.submitted,a.exam attempted,a.violations,CASE WHEN e.published=1 THEN a.marks END marks FROM exams e JOIN sections s ON e.section=s.id LEFT JOIN attempts a ON a.exam=e.id AND a.student=? WHERE s.campus=? AND (?='admin' OR s.teacher=? OR EXISTS(SELECT 1 FROM roster WHERE section=s.id AND student=?)) ORDER BY e.start`,
        user.id,
        campus,
        role,
        user.id,
        user.id,
      );
      const exams = await Promise.all(
        rawExams.map(async ({ questions, ...rest }) => {
          const decrypted = await decryptQuestions(questions, aesSecret);
          const total = decrypted.reduce((n, q) => n + q.points, 0);
          return { ...rest, total };
        }),
      );
      return json({
        name: user.name,
        role,
        csrf: user.csrf_token,
        demo: campus !== "main",
        sections,
        exams,
        now,
        people:
          role === "admin"
            ? await all(
                "SELECT id,name,email,role,failed_attempts,locked_until FROM people WHERE campus=? ORDER BY name",
                campus,
              )
            : [],
        audit:
          role === "admin"
            ? await all("SELECT * FROM audit ORDER BY id DESC LIMIT 25")
            : [],
        violations:
          role === "admin"
            ? await all(
                "SELECT v.*, p.name AS student_name, e.title AS exam_title FROM violations v LEFT JOIN people p ON p.id=v.student LEFT JOIN exams e ON e.id=v.exam ORDER BY v.id DESC LIMIT 25",
              )
            : [],
      });
    }

    if (!post && path === "verify-integrity") {
      allow("admin");
      const logs = await all("SELECT * FROM audit ORDER BY id ASC");
      let prev = "GENESIS";
      let chainValid = true;
      let brokenAt = null;
      for (const entry of logs) {
        const expected = await computeAuditHash(
          prev,
          entry.actor,
          entry.event,
          entry.subject,
          entry.at,
        );
        if (entry.prev_hash !== prev || entry.hash !== expected) {
          chainValid = false;
          brokenAt = entry.id;
          break;
        }
        prev = entry.hash;
      }
      const gradedAttempts = await all(
        "SELECT * FROM attempts WHERE marks IS NOT NULL",
      );
      let sealsValid = true;
      let tamperedAttempt = null;
      for (const att of gradedAttempts) {
        const expectedSeal = await computeGradeSeal(
          att.exam,
          att.student,
          att.marks,
          att.submitted,
          aesSecret,
        );
        if (att.grade_seal && att.grade_seal !== expectedSeal) {
          sealsValid = false;
          tamperedAttempt = `${att.exam}/${att.student}`;
          break;
        }
      }
      return json({
        chainValid,
        brokenAt,
        totalLogs: logs.length,
        sealsValid,
        tamperedAttempt,
        checkedGrades: gradedAttempts.length,
      });
    }

    if (post && path === "log-violation") {
      allow("student");
      const examId = str(b.exam);
      const vType = str(b.type || "tab_switch", 80);
      const detail = sanitizeText(String(b.detail || "Focus lost during active exam")).slice(0, 300);
      await run(
        "INSERT INTO violations(exam,student,type,detail,at) VALUES(?,?,?,?,?)",
        examId,
        user.id,
        vType,
        detail,
        now,
      );
      await run(
        "UPDATE attempts SET violations=COALESCE(violations,0)+1 WHERE exam=? AND student=?",
        examId,
        user.id,
      );
      await writeAudit(user.id, "cheating_violation", `${examId}:${vType}`);
      const att = await one(
        "SELECT violations FROM attempts WHERE exam=? AND student=?",
        examId,
        user.id,
      );
      return json({ violations: att?.violations || 1 });
    }

    if (post && path === "person") {
      allow("admin");
      const email = str(b.email).toLowerCase(),
        pw = b.password || "";
      requireValue(
        roles.includes(b.role) &&
          email.includes("@") &&
          (pw.length >= 12 || b.university_id) &&
          (!pw || pw.length >= 12),
        "Use a valid email and a 12-character password or university object ID.",
      );
      const newId = id();
      await run(
        "INSERT INTO people(id,campus,name,email,role,hash,university_id) VALUES(?,?,?,?,?,?,?)",
        newId,
        campus,
        str(b.name),
        email,
        b.role,
        pw ? await password(secret(pw)) : null,
        b.university_id ? str(b.university_id) : null,
      );
      await writeAudit(user.id, "created_account", `${email}:${b.role}`);
      return json({});
    }

    if (post && path === "section") {
      allow("admin");
      requireValue(
        await one(
          "SELECT id FROM people WHERE campus=? AND role='teacher' AND id=?",
          campus,
          b.teacher,
        ),
        "Select a teacher.",
      );
      const secId = id();
      await run(
        "INSERT INTO sections VALUES(?,?,?,?)",
        secId,
        campus,
        str(b.title),
        b.teacher,
      );
      await writeAudit(user.id, "created_section", secId);
      return json({});
    }

    if (post && path === "enroll") {
      allow("admin");
      requireValue(
        sections.some((s) => s.id === b.section) &&
          (await one(
            "SELECT id FROM people WHERE campus=? AND role='student' AND id=?",
            campus,
            b.student,
          )),
        "Select a student and section.",
      );
      await run(
        "INSERT OR IGNORE INTO roster VALUES(?,?)",
        b.section,
        b.student,
      );
      await writeAudit(user.id, "enrolled_student", `${b.student}->${b.section}`);
      return json({});
    }

    if (post && path === "schedule") {
      allow("teacher");
      requireValue(
        sections.some((s) => s.id === b.section) &&
          Number.isSafeInteger(b.start) &&
          Number.isSafeInteger(b.end) &&
          b.end > b.start &&
          b.end > now,
        "Choose your section and valid opening and closing times.",
      );
      const exam = id();
      const validated = validateQuestions(b.questions);
      const encryptedQs = await encryptQuestions(validated, aesSecret);
      await run(
        "INSERT INTO exams(id,section,title,start,end,instructions,questions) VALUES(?,?,?,?,?,?,?)",
        exam,
        b.section,
        str(b.title),
        b.start,
        b.end,
        str(b.instructions, 3000),
        encryptedQs,
      );
      await writeAudit(user.id, "scheduled_encrypted", exam);
      return json({});
    }

    if (!post && path === "parallel-status") {
      allow("teacher");
      return json({
        engines: env.PARALLEL ? env.PARALLEL.available() : {},
        native: !!env.PARALLEL,
      });
    }

    const exam = await one(
      "SELECT * FROM exams WHERE id=?",
      post ? b.exam || "" : url.searchParams.get("exam") || "",
    );
    if (!exam || !sections.some((s) => s.id === exam.section))
      error(404, "Exam unavailable.");

    const qs = await decryptQuestions(exam.questions, aesSecret),
      total = qs.reduce((n, q) => n + q.points, 0);
    const score = (answers) =>
      qs.reduce(
        (n, q, i) =>
          n + (q.type !== "written" && answers[i] === q.key ? q.points : 0),
        0,
      );

    if (role === "student") {
      if (!post || !["open", "save", "submit"].includes(path))
        error(403, "Permission denied.");
      if (now < exam.start || now >= exam.end)
        error(409, "The exam window is closed.");
      if (path === "open")
        await run(
          "INSERT OR IGNORE INTO attempts(exam,student) SELECT ?,? WHERE unixepoch('subsec')*1000 < ?",
          exam.id,
          user.id,
          exam.end,
        );
      const a = await one(
        "SELECT * FROM attempts WHERE exam=? AND student=?",
        exam.id,
        user.id,
      );
      if (!a) error(409, "Start the exam first.");
      if (a.submitted) {
        if (path === "submit") return json({ submitted: a.submitted });
        error(409, "This attempt has been submitted.");
      }
      if (path === "open")
        return json({
          title: exam.title,
          instructions: exam.instructions,
          end: exam.end,
          now,
          questions: qs.map(({ key, ...rest }) => rest),
          answers: JSON.parse(a.answers),
          revision: a.revision,
          violations: a.violations || 0,
        });

      const answers = b.answers;
      requireValue(
        answers && typeof answers === "object" && !Array.isArray(answers),
        "Invalid answers.",
      );
      const sanitizedAnswers = {};
      for (const [i, v] of Object.entries(answers)) {
        const q = qs[i];
        requireValue(
          /^\d+$/.test(i) &&
            q &&
            typeof v === "string" &&
            v.length <= 6000 &&
            (q.type === "written" || Object.keys(q.choices).includes(v)),
          "Invalid answer.",
        );
        sanitizedAnswers[i] = q.type === "written" ? sanitizeText(v) : v;
      }
      const finished = path === "submit",
        submitted = finished ? now : null;
      const autoMarks =
        finished && !qs.some((q) => q.type === "written")
          ? score(sanitizedAnswers)
          : null;
      const seal =
        autoMarks !== null
          ? await computeGradeSeal(exam.id, user.id, autoMarks, submitted, aesSecret)
          : null;

      const updated = await one(
        "UPDATE attempts SET answers=?,revision=revision+1,submitted=?,marks=?,grade_seal=? WHERE exam=? AND student=? AND revision=? AND submitted IS NULL AND unixepoch('subsec')*1000 < ? RETURNING revision",
        JSON.stringify(sanitizedAnswers),
        submitted,
        autoMarks,
        seal,
        exam.id,
        user.id,
        b.revision,
        exam.end,
      );
      if (!updated)
        error(
          409,
          "Time expired or another tab changed this attempt. Reopen to load the saved copy.",
        );
      if (finished) await writeAudit(user.id, "submitted_exam", exam.id);
      return json({ revision: updated.revision, submitted });
    }

    allow("teacher");
    if (path === "bank" && !post) return json(qs);

    if (path === "cipher-inspect" && !post) {
      return json({
        encrypted: String(exam.questions).startsWith("ENC:"),
        ciphertextPreview: String(exam.questions).slice(0, 140) + "...",
        decryptedCount: qs.length,
        sampleDecryptedQuestion: qs[0]?.text || "",
      });
    }

    if (now >= exam.end)
      await run(
        "UPDATE attempts SET submitted=? WHERE exam=? AND submitted IS NULL",
        exam.end,
        exam.id,
      );

    if (path === "submissions" && !post) {
      const rows = await all(
        "SELECT a.*,p.name,p.email FROM attempts a JOIN people p ON p.id=a.student WHERE a.exam=? AND a.submitted IS NOT NULL ORDER BY p.name",
        exam.id,
      );
      const violationLogs = await all(
        "SELECT * FROM violations WHERE exam=? ORDER BY at DESC",
        exam.id,
      );
      return json({
        questions: qs,
        rows: rows.map((r) => ({
          ...r,
          answers: JSON.parse(r.answers),
          objective: score(JSON.parse(r.answers)),
        })),
        violations: violationLogs,
        total,
        published: exam.published,
      });
    }

    if (!post && path === "analytics") {
      const engine = url.searchParams.get("engine") || "openmp";
      requireValue(
        ["openmp", "mpi", "cuda", "mpj", "js"].includes(engine),
        "Choose a valid engine.",
      );
      const rows = (
        await all(
          "SELECT answers FROM attempts WHERE exam=? AND submitted IS NOT NULL ORDER BY student",
          exam.id,
        )
      ).map((r) => ({ answers: JSON.parse(r.answers) }));
      const reference = analyze(qs, rows);
      let result = reference,
        note = "";
      if (engine !== "js") {
        try {
          if (!env.PARALLEL)
            throw Error("Native engines run only on the local server.");
          result = await env.PARALLEL.run(engine, toInput(qs, rows));
        } catch (e) {
          note =
            String(e.message || e) + " Showing the JavaScript reference instead.";
        }
      }
      await writeAudit(user.id, "analytics", exam.id + "/" + result.engine);
      const { scores, ...summary } = result;
      return json({
        ...summary,
        requested: engine,
        note,
        verified: result === reference ? null : agrees(result, reference),
      });
    }

    if (post && path === "grade") {
      const a = await one(
        "SELECT * FROM attempts WHERE exam=? AND student=? AND submitted IS NOT NULL",
        exam.id,
        b.student,
      );
      requireValue(a, "Submission unavailable.");
      const written = qs.filter((q) => q.type === "written"),
        grades = b.grades;
      requireValue(
        Array.isArray(grades) &&
          grades.length === written.length &&
          grades.every(
            (v, i) => Number.isFinite(v) && v >= 0 && v <= written[i].points,
          ),
        "Check each written mark.",
      );
      const mark =
        score(JSON.parse(a.answers)) + grades.reduce((n, x) => n + x, 0);
      const seal = await computeGradeSeal(
        exam.id,
        b.student,
        mark,
        a.submitted,
        aesSecret,
      );
      const result = await run(
        "UPDATE attempts SET marks=?, grade_seal=? WHERE exam=? AND student=? AND (SELECT published FROM exams WHERE id=?)=0",
        mark,
        seal,
        exam.id,
        b.student,
        exam.id,
      );
      if (!result.meta.changes) error(409, "Published marks are locked.");
      await writeAudit(user.id, "graded_sealed", exam.id + "/" + b.student);
      return json({});
    }

    if (post && path === "publish") {
      requireValue(now >= exam.end, "Publish after the exam closes.");
      if (!qs.some((q) => q.type === "written")) {
        const rows = await all(
          "SELECT student,answers,submitted FROM attempts WHERE exam=? AND marks IS NULL",
          exam.id,
        );
        for (const r of rows) {
          const m = score(JSON.parse(r.answers));
          const seal = await computeGradeSeal(
            exam.id,
            r.student,
            m,
            r.submitted,
            aesSecret,
          );
          await run(
            "UPDATE attempts SET marks=?, grade_seal=? WHERE exam=? AND student=?",
            m,
            seal,
            exam.id,
            r.student,
          );
        }
      }
      const result = await run(
        "UPDATE exams SET published=1 WHERE id=? AND NOT EXISTS(SELECT 1 FROM attempts WHERE exam=? AND marks IS NULL)",
        exam.id,
        exam.id,
      );
      requireValue(
        result.meta.changes,
        "Grade the remaining written submissions first.",
      );
      await writeAudit(user.id, "published", exam.id);
      return json({});
    }

    error(404, "Page unavailable.");
  } catch (e) {
    const duplicate = String(e).includes("UNIQUE constraint");
    return Response.json(
      {
        error: e.status
          ? e.message
          : duplicate
            ? "That record already exists."
            : "Request could not be completed.",
      },
      {
        status: e.status || (duplicate ? 409 : 500),
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
}
