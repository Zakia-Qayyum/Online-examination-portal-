# Requirement check – ExamDesk vs. professor's requirements

Requirement: *use MPI, OpenMP, CUDA and MPJ Express in the project (other tools allowed).*

| Requirement | Original project | After this update |
|---|---|---|
| MPI | Not present | `parallel/exam_mpi.c` (Bcast, Scatterv, Reduce, Gatherv; hybrid with OpenMP) |
| OpenMP | Not present | `parallel/exam_openmp.c` (parallel for + reductions) |
| CUDA | Not present | `parallel/exam_cuda.cu` (grading kernel, constant + shared memory, atomics) |
| MPJ Express | Not present | `parallel/ExamMPJ.java` (Java message passing) |
| Other tools | Node.js, SQLite, Cloudflare Worker | + Node.js bridge (`child_process`), Makefile, benchmark script, JS reference checker |

Original project verdict: **0 of 4 requirements met** (it was a pure JavaScript web app with no parallel code).

Changed files: `exam/api.mjs` (two new teacher-only endpoints), `exam/local.mjs` (connects the engines),
`exam/verify.mjs` (new tests), `public/portal.js` (one new panel), `package.json` (2 scripts), `README.md`, `.gitignore`.
Colours, fonts, layout and `app/globals.css` are untouched.
