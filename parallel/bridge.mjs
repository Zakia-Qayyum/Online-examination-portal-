// Node.js bridge that launches the native parallel engines (local server only).
//   openmp -> bin/exam_openmp                         (shared memory, threads)
//   mpi    -> mpirun -np N bin/exam_mpi               (distributed, hybrid MPI+OpenMP)
//   cuda   -> bin/exam_cuda                           (NVIDIA GPU)
//   mpj    -> $MPJ_HOME/bin/mpjrun.sh ... ExamMPJ     (MPJ Express, Java)
// Every engine reads the same input file and prints one JSON line.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const ENGINES = ["openmp", "mpi", "cuda", "mpj"];
const dir = fileURLToPath(new URL("./", import.meta.url)),
  bin = join(dir, "bin"),
  win = process.platform === "win32",
  exe = (name) => join(bin, name + (win ? ".exe" : ""));
const workers = () =>
  Math.max(1, Number(process.env.PARALLEL_WORKERS) || Math.min(4, availableParallelism()));
const mpjrun = () =>
  process.env.MPJ_HOME &&
  join(process.env.MPJ_HOME, "bin", win ? "mpjrun.bat" : "mpjrun.sh");

export function available() {
  return {
    openmp: existsSync(exe("exam_openmp")),
    mpi: existsSync(exe("exam_mpi")),
    cuda: existsSync(exe("exam_cuda")),
    mpj: existsSync(join(bin, "mpj", "ExamMPJ.class")) && !!mpjrun() && existsSync(mpjrun()),
  };
}

function command(engine, file) {
  const n = String(workers());
  if (engine === "openmp") return [exe("exam_openmp"), [file], { OMP_NUM_THREADS: n }];
  if (engine === "mpi")
    return [process.env.MPIRUN || "mpirun", ["-np", n, exe("exam_mpi"), file], {}];
  if (engine === "cuda") return [exe("exam_cuda"), [file], {}];
  return [
    mpjrun(),
    ["-np", n, "-dev", process.env.MPJ_DEVICE || "multicore", "-cp", join(bin, "mpj"), "ExamMPJ", file],
    {},
  ];
}

// Run one engine on an existing input file and return its parsed JSON result.
export function runFile(engine, file, timeout = Number(process.env.PARALLEL_TIMEOUT_MS) || 30000) {
  if (!ENGINES.includes(engine)) return Promise.reject(Error("Unknown engine."));
  if (!available()[engine]) return Promise.reject(Error(engine + " engine is not built."));
  const [cmd, args, extra] = command(engine, file);
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      env: { ...process.env, ...extra },
      shell: win && (engine === "mpj" || engine === "mpi"),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "",
      err = "";
    const timer = setTimeout(() => child.kill(), timeout);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => (clearTimeout(timer), reject(e)));
    child.on("close", (code) => {
      clearTimeout(timer);
      // MPJ Express prints a banner, so use the last line that looks like JSON.
      const line = out.split(/\r?\n/).reverse().find((l) => l.startsWith("{"));
      if (code === 0 && line) {
        try {
          return resolve(JSON.parse(line));
        } catch {}
      }
      reject(Error(engine + " engine failed: " + (err.trim().split("\n")[0] || "exit " + code)));
    });
  });
}

// Run one engine on input text (used by the web portal).
export async function runEngine(engine, input) {
  const tmp = await mkdtemp(join(tmpdir(), "examdesk-"));
  try {
    const file = join(tmp, "input.txt");
    await writeFile(file, input);
    return await runFile(engine, file);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
