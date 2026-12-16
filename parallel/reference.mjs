// Pure JavaScript reference grader. It produces exactly the same numbers as the
// native OpenMP / MPI / CUDA / MPJ Express engines, so it is used to (1) verify
// their output and (2) keep the analytics feature working on the hosted Worker,
// where native programs cannot run.
export const BINS = 10;
const round = (v, d = 4) => Math.round(v * 10 ** d) / 10 ** d;

// Convert exam questions + submitted rows into the text format read by the engines.
export function toInput(questions, rows) {
  const lines = [rows.length + " " + questions.length];
  for (const q of questions)
    lines.push(q.points + " " + (q.type === "written" ? -1 : Number(q.key)));
  for (const r of rows)
    lines.push(
      questions
        .map((q, i) => {
          const v = r.answers[i];
          return q.type !== "written" && /^\d+$/.test(v ?? "") ? Number(v) : -1;
        })
        .join(" "),
    );
  return lines.join("\n") + "\n";
}

export function analyze(questions, rows) {
  const started = performance.now();
  const total = questions.reduce(
    (n, q) => n + (q.type === "written" ? 0 : q.points),
    0,
  );
  const scores = rows.map((r) =>
    questions.reduce(
      (n, q, i) =>
        n + (q.type !== "written" && r.answers[i] === q.key ? q.points : 0),
      0,
    ),
  );
  const S = scores.length,
    sum = scores.reduce((a, b) => a + b, 0),
    sumsq = scores.reduce((a, b) => a + b * b, 0),
    mean = S ? sum / S : 0,
    variance = S ? Math.max(0, sumsq / S - mean * mean) : 0;
  const histogram = new Array(BINS).fill(0);
  for (const s of scores)
    histogram[total > 0 ? Math.min(BINS - 1, Math.floor((s * BINS) / total)) : 0]++;
  return {
    engine: "js",
    workers: 1,
    students: S,
    objectiveTotal: total,
    scores,
    mean: round(mean),
    min: S ? scores.reduce((a, b) => (b < a ? b : a)) : 0,
    max: S ? scores.reduce((a, b) => (b > a ? b : a)) : 0,
    stddev: round(Math.sqrt(variance)),
    histogram,
    elapsedMs: round(performance.now() - started, 3),
    detail: "single-threaded JavaScript reference",
  };
}

// True when a native engine's answer agrees with the reference.
export function agrees(a, b) {
  return (
    a.students === b.students &&
    a.objectiveTotal === b.objectiveTotal &&
    a.min === b.min &&
    a.max === b.max &&
    Math.abs(a.mean - b.mean) < 1e-3 &&
    Math.abs(a.stddev - b.stddev) < 1e-3 &&
    JSON.stringify(a.histogram) === JSON.stringify(b.histogram) &&
    JSON.stringify(a.scores) === JSON.stringify(b.scores)
  );
}
