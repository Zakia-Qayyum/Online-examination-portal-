# ExamDesk – Parallel & Distributed Computing additions

Course requirement: use **MPI, OpenMP, CUDA and MPJ Express** in the project (other tools allowed).

## What the parallel part does

When a teacher closes an exam, ExamDesk must grade every submission and summarise the results
(per-student objective marks, mean, standard deviation, lowest/highest, 10-bin histogram).
For a large university this is thousands of independent submissions, a natural data-parallel job.
All four technologies implement the **same algorithm and the same input/output format**, so they can
be compared fairly and checked against each other.

| Requirement | File | How it is used |
|---|---|---|
| **OpenMP** | `parallel/exam_openmp.c` | `#pragma omp parallel for` over submissions with reductions (`sum`, `sumsq`, `min`, `max`, histogram array). No locks. |
| **MPI** | `parallel/exam_mpi.c` | Rank 0 reads data, `MPI_Bcast` of the answer key, `MPI_Scatterv` of submissions, local grading, `MPI_Reduce` for statistics, `MPI_Gatherv` for marks. Built with `-fopenmp` it becomes hybrid MPI + OpenMP. |
| **CUDA** | `parallel/exam_cuda.cu` | One GPU thread per submission, answer key in constant memory, per-block shared-memory histogram/sums, one atomic per block. |
| **MPJ Express** | `parallel/ExamMPJ.java` | Java message-passing version of the MPI program (`Scatterv`, `Reduce`, `Gatherv`); runs in `multicore` or `niodev` (cluster) mode. |
| Other tools | `parallel/bridge.mjs`, `parallel/reference.mjs`, `parallel/benchmark.mjs`, `Makefile`, Node.js `child_process` | Bridge between the website and the native engines, single-threaded JS reference for verification/fallback, benchmark script. |

The website (unchanged look and feel) gained one panel: **Marking → Review → Parallel analytics**.
The teacher picks an engine and presses *Run analytics*; the portal exports the submissions, runs the
engine, shows the statistics and confirms they match the reference implementation. Engines that are not
built on the machine are greyed out; the hosted Cloudflare build falls back to the JavaScript reference
(native programs cannot run inside a Worker).

## Build

Linux / macOS / WSL (build only what you have):

    cd parallel
    make openmp                     # gcc -fopenmp
    make mpi                        # mpicc (OpenMPI / MPICH)
    make cuda                       # nvcc + NVIDIA GPU
    export MPJ_HOME=/path/to/mpj-v0_44
    make mpj                        # javac + MPJ Express
    make all                        # every engine whose toolchain exists
    make check                      # run all built engines on parallel/sample.txt

Windows: use MS-MPI + `gcc`/MSVC for the C programs (same commands, binaries end in `.exe` in `parallel/bin`),
and set `MPJ_HOME` for MPJ Express (the bridge uses `mpjrun.bat`).

## Run

    node exam/local.mjs                 # website, open http://localhost:3000
    node parallel/benchmark.mjs 200000 50   # speed/correctness table for all built engines
    node exam/verify.mjs                # backend tests, includes the parallel endpoint

Environment variables: `PARALLEL_WORKERS` (threads/ranks, default min(4, CPUs)), `MPIRUN` (launcher, default
`mpirun`), `MPJ_HOME`, `MPJ_DEVICE` (`multicore` default, or `niodev`), `PARALLEL_TIMEOUT_MS`.

## Input / output format

Input text file: `S Q`, then `points key` for each question (`key = -1` for written questions), then one
line of `Q` answer indices per submission (`-1` = blank). Every engine prints a single JSON line with
`engine, workers, students, objectiveTotal, scores, mean, min, max, stddev, histogram, elapsedMs, detail`.
