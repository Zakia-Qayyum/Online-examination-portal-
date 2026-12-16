# ExamDesk

A university examination portal for students, teachers, and exam administrators. All times are stored as UTC timestamps and displayed in the browser's local time zone.

## Run on your computer

Install Node.js 24 or later. From the extracted project directory run:

    node exam/local.mjs

Open http://localhost:3000 and select **Student**, **Teacher**, or **Admin** under **Explore the demo**. No packages are required for this standalone server. Demo role switching shares a private sample campus for the current session. Signing out and entering the demo again creates a fresh sample campus.

For real portal accounts, create the first administrator locally. On macOS or Linux:

    read -rp 'Admin email: ' ADMIN_EMAIL
    read -rsp 'Admin password (12+ characters): ' ADMIN_PASSWORD
    export ADMIN_EMAIL ADMIN_PASSWORD
    node exam/local.mjs init-admin
    unset ADMIN_PASSWORD ADMIN_EMAIL

Start the server again and sign in with that account. The admin creates users, assigns teachers to sections, and enrolls students. A teacher can schedule exams, add or reuse questions, grade submissions and publish marks. A student can open an assigned exam, resume a saved attempt, submit and see the published total.

## University login

The university integration assumes a single Microsoft Entra tenant. Campus IT must register a web application, enable delegated Microsoft Graph User.Read, and register the exact HTTPS portal origin plus /api/callback as its redirect URI. Set ENTRA_TENANT to the university tenant GUID, ENTRA_CLIENT_ID to its application ID and ENTRA_SECRET to its client secret in the runtime environment. For the standalone server behind an HTTPS reverse proxy, also set PORTAL_ORIGIN to the exact external origin. Create the user's portal record with the matching Entra directory object ID. Adding both a password and an object ID enables both login methods for the same record.

## Data and hosting

The standalone server listens on loopback, stores records in examdesk.sqlite and accepts EXAM_DB and PORT overrides. Back up that database using SQLite's backup facility. DISABLE_DEMO=1 removes sample account access. For a campus deployment, use HTTPS, configure login rate limiting at the gateway and restrict administrative and backup access. Institutions should verify backup restoration and run their own network and peak authentication tests before live exams.

The hosted build uses Vinext and a Cloudflare Worker with a D1 binding named DB. Database migrations are in drizzle. On a fresh hosted database, the database administrator can provision the first university-linked administrator with a parameterized INSERT into people using a unique id, campus 'main', name, email, role 'admin', a null password hash, and the verified tenant directory object ID. Keep tenant secrets in runtime settings. Additional users are created in Administration.

## Exam timing and grading

Opening time and closing time define one window for the whole section. The server rejects changes after closing. At expiry, the last committed answers are final even if the student disconnects. The submission timestamp is recorded as the closing time when the attempt is next viewed or reviewed. Each exam and student pair has one attempt. Revision checks prevent an older tab from overwriting newer answers. Written answers require teacher grading. Publishing unlocks only the total marks for students. Exam content is fixed after scheduling.

## Verification

    node exam/verify.mjs

The test runs the shared backend behind a local HTTP server with an isolated in-memory SQLite database. It checks role and section boundaries, stale autosaves, deadline enforcement, grading and result publication. It sends concurrent open, save and submit requests from 200 distinct authenticated student sessions. Login bursts, sustained production traffic, campus Wi-Fi and real university SSO require environment-specific verification.

## Parallel and distributed computing

ExamDesk includes OpenMP, MPI, CUDA and MPJ Express grading engines (Parallel analytics in the teacher's review window). See `PARALLEL.md` for what each does, how to build and run them, and `REQUIREMENTS_CHECK.md` for the requirement audit.
