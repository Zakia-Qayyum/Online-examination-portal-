/*
 * ExamDesk - OpenMP engine (shared-memory parallelism).
 *
 * All submissions are graded by a team of threads with `#pragma omp parallel for`.
 * Mean / standard deviation / min / max / histogram are computed with OpenMP
 * reductions, so no locks are needed.
 *
 * Build:  gcc -O2 -fopenmp -o bin/exam_openmp exam_openmp.c -lm
 * Run:    OMP_NUM_THREADS=4 ./bin/exam_openmp input.txt
 */
#include <omp.h>
#include "common.h"

int main(int argc, char **argv) {
  Exam e;
  if (argc < 2 || !load_exam(argv[1], &e)) {
    fprintf(stderr, "exam_openmp: cannot read input file\n");
    return 1;
  }
  int total = objective_total(e.points, e.key, e.Q);
  int *scores = (int *)malloc(sizeof(int) * (e.S + 1));
  int hist[BINS] = {0}, mn = INT_MAX, mx = -1, threads = 1;
  double sum = 0, sumsq = 0;

  double t0 = omp_get_wtime();
#pragma omp parallel
  {
#pragma omp single
    threads = omp_get_num_threads();
  }
#pragma omp parallel for schedule(static) reduction(+ : sum, sumsq, hist[:BINS]) \
    reduction(min : mn) reduction(max : mx)
  for (int s = 0; s < e.S; s++) {
    int sc = grade_row(e.points, e.key, e.ans + (size_t)s * e.Q, e.Q);
    scores[s] = sc;
    sum += sc;
    sumsq += (double)sc * sc;
    if (sc < mn) mn = sc;
    if (sc > mx) mx = sc;
    hist[bin_of(sc, total)]++;
  }
  double ms = (omp_get_wtime() - t0) * 1000.0;

  print_json("openmp", threads, e.S, total, scores, sum, sumsq, mn, mx, hist, ms,
             "parallel for + reductions");
  free(scores);
  free_exam(&e);
  return 0;
}
