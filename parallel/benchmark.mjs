// Benchmark: grade many synthetic submissions with every engine that is built and
// compare speed and correctness against the single-threaded JavaScript reference.
//   node parallel/benchmark.mjs [students=200000] [questions=50]
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agrees, analyze, toInput } from "./reference.mjs";
import { ENGINES, available, runFile } from "./bridge.mjs";

const S = Number(process.argv[2]) || 200000,
  Q = Number(process.argv[3]) || 50;
let seed = 12345;
const rnd = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
const questions = Array.from({ length: Q }, (_, i) =>
  i % 10 === 9
    ? { type: "written", points: 5 }
    : { type: "choice", points: 1 + rnd(5), key: String(rnd(4)), choices: ["a", "b", "c", "d"] },
);
const rows = Array.from({ length: S }, () => ({
  answers: Object.fromEntries(questions.map((q, i) => [i, String(rnd(4))])),
}));
const input = toInput(questions, rows);
const ref = analyze(questions, rows);
const tmp = await mkdtemp(join(tmpdir(), "examdesk-bench-")),
  file = join(tmp, "input.txt");
await writeFile(file, input);

console.log(`Grading ${S} submissions x ${Q} questions\n`);
console.log("engine   workers  compute ms  wall ms   speed-up  correct");
const row = (name, workers, ms, wall, ok) =>
  console.log(
    name.padEnd(9) + String(workers).padEnd(9) + ms.toFixed(2).padEnd(12) +
      wall.toFixed(0).padEnd(10) + (ref.elapsedMs / ms).toFixed(1).padEnd(10) + ok,
  );
row("js", 1, ref.elapsedMs, ref.elapsedMs, "reference");
const have = available();
for (const name of ENGINES) {
  if (!have[name]) {
    console.log(name.padEnd(9) + "not built");
    continue;
  }
  const t = performance.now();
  try {
    const r = await runFile(name, file, 120000);
    row(name, r.workers, r.elapsedMs, performance.now() - t, agrees(r, ref) ? "yes" : "NO");
  } catch (e) {
    console.log(name.padEnd(9) + e.message);
  }
}
await rm(tmp, { recursive: true, force: true });
