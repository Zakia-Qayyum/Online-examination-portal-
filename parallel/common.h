/*
 * ExamDesk parallel grading engines - shared definitions.
 *
 * Input file (plain text, written by the portal backend):
 *     S Q                      number of submissions, number of questions
 *     points key               one line per question; key = -1 for written questions
 *     a0 a1 ... a(Q-1)         one line per submission; answer index, or -1 when blank
 *
 * Every engine (OpenMP, MPI, CUDA, MPJ Express) reads this file, grades all
 * submissions in parallel and prints ONE JSON line, so the Node.js bridge can
 * treat them identically.
 */
#ifndef EXAMDESK_COMMON_H
#define EXAMDESK_COMMON_H

#include <limits.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

#define BINS 10 /* histogram bins, each 10% of the objective total */

#ifdef __CUDACC__
#define HD __host__ __device__
#else
#define HD
#endif

typedef struct {
  int S, Q;
  int *points, *key, *ans; /* ans is row-major: ans[s * Q + q] */
} Exam;

/* Mark of one submission (objective questions only). Shared by CPU and GPU code. */
HD static inline int grade_row(const int *points, const int *key, const int *row, int Q) {
  int score = 0;
  for (int q = 0; q < Q; q++)
    if (key[q] >= 0 && row[q] == key[q]) score += points[q];
  return score;
}

HD static inline int bin_of(int score, int total) {
  if (total <= 0) return 0;
  int b = (int)(((long long)score * BINS) / total);
  return b >= BINS ? BINS - 1 : b;
}

static inline int objective_total(const int *points, const int *key, int Q) {
  int t = 0;
  for (int q = 0; q < Q; q++)
    if (key[q] >= 0) t += points[q];
  return t;
}

/* Split S items over `size` workers; the first S % size workers get one extra. */
static inline void partition(int S, int size, int *counts, int *displs) {
  int base = S / size, extra = S % size, at = 0;
  for (int r = 0; r < size; r++) {
    counts[r] = base + (r < extra ? 1 : 0);
    displs[r] = at;
    at += counts[r];
  }
}

static inline int load_exam(const char *path, Exam *e) {
  FILE *f = fopen(path, "r");
  if (!f) return 0;
  if (fscanf(f, "%d %d", &e->S, &e->Q) != 2 || e->S < 0 || e->Q < 0) {
    fclose(f);
    return 0;
  }
  e->points = (int *)malloc(sizeof(int) * (e->Q + 1));
  e->key = (int *)malloc(sizeof(int) * (e->Q + 1));
  e->ans = (int *)malloc(sizeof(int) * ((size_t)e->S * e->Q + 1));
  int ok = e->points && e->key && e->ans;
  for (int q = 0; ok && q < e->Q; q++)
    ok = fscanf(f, "%d %d", &e->points[q], &e->key[q]) == 2;
  for (size_t i = 0; ok && i < (size_t)e->S * e->Q; i++)
    ok = fscanf(f, "%d", &e->ans[i]) == 1;
  fclose(f);
  return ok;
}

static inline void free_exam(Exam *e) {
  free(e->points);
  free(e->key);
  free(e->ans);
}

/* Print the result as one JSON line (same layout for every engine). */
static inline void print_json(const char *engine, int workers, int S, int total,
                              const int *scores, double sum, double sumsq, int mn, int mx,
                              const int *hist, double elapsed_ms, const char *detail) {
  double mean = S ? sum / S : 0.0;
  double var = S ? sumsq / S - mean * mean : 0.0;
  if (var < 0) var = 0;
  if (!S) mn = mx = 0;
  printf("{\"engine\":\"%s\",\"workers\":%d,\"students\":%d,\"objectiveTotal\":%d,\"scores\":[",
         engine, workers, S, total);
  for (int i = 0; i < S; i++) printf(i ? ",%d" : "%d", scores[i]);
  printf("],\"mean\":%.4f,\"min\":%d,\"max\":%d,\"stddev\":%.4f,\"histogram\":[", mean, mn, mx,
         sqrt(var));
  for (int b = 0; b < BINS; b++) printf(b ? ",%d" : "%d", hist[b]);
  printf("],\"elapsedMs\":%.3f,\"detail\":\"%s\"}\n", elapsed_ms, detail);
  fflush(stdout);
}

#endif
