/*
 * ExamDesk - MPI engine (distributed-memory parallelism).
 *
 * Rank 0 reads the submissions and distributes them with MPI_Scatterv. Every rank
 * grades its own block, then partial statistics are combined with MPI_Reduce and
 * the per-student marks are collected with MPI_Gatherv.
 *
 * If compiled with -fopenmp each rank also uses OpenMP threads for its block
 * (hybrid MPI + OpenMP).
 *
 * Build:  mpicc -O2 -fopenmp -o bin/exam_mpi exam_mpi.c -lm
 * Run:    mpirun -np 4 ./bin/exam_mpi input.txt
 */
#include <mpi.h>
#ifdef _OPENMP
#include <omp.h>
#endif
#include "common.h"

int main(int argc, char **argv) {
  MPI_Init(&argc, &argv);
  int rank, size;
  MPI_Comm_rank(MPI_COMM_WORLD, &rank);
  MPI_Comm_size(MPI_COMM_WORLD, &size);

  Exam e = {0, 0, NULL, NULL, NULL};
  int ok = 1;
  if (rank == 0) ok = argc >= 2 && load_exam(argv[1], &e);
  MPI_Bcast(&ok, 1, MPI_INT, 0, MPI_COMM_WORLD);
  if (!ok) {
    if (rank == 0) fprintf(stderr, "exam_mpi: cannot read input file\n");
    MPI_Finalize();
    return 1;
  }

  /* 1. broadcast the exam definition */
  int dims[2] = {e.S, e.Q};
  MPI_Bcast(dims, 2, MPI_INT, 0, MPI_COMM_WORLD);
  e.S = dims[0];
  e.Q = dims[1];
  if (rank != 0) {
    e.points = (int *)malloc(sizeof(int) * (e.Q + 1));
    e.key = (int *)malloc(sizeof(int) * (e.Q + 1));
  }
  MPI_Bcast(e.points, e.Q, MPI_INT, 0, MPI_COMM_WORLD);
  MPI_Bcast(e.key, e.Q, MPI_INT, 0, MPI_COMM_WORLD);
  int total = objective_total(e.points, e.key, e.Q);

  /* 2. scatter the submissions */
  int *counts = (int *)malloc(sizeof(int) * size), *displs = (int *)malloc(sizeof(int) * size);
  int *scnt = (int *)malloc(sizeof(int) * size), *sdis = (int *)malloc(sizeof(int) * size);
  partition(e.S, size, counts, displs);
  for (int r = 0; r < size; r++) {
    scnt[r] = counts[r] * e.Q;
    sdis[r] = displs[r] * e.Q;
  }
  int mine = counts[rank];
  int *local = (int *)malloc(sizeof(int) * ((size_t)mine * e.Q + 1));
  int *local_scores = (int *)malloc(sizeof(int) * (mine + 1));

  MPI_Barrier(MPI_COMM_WORLD);
  double t0 = MPI_Wtime();
  MPI_Scatterv(e.ans, scnt, sdis, MPI_INT, local, mine * e.Q, MPI_INT, 0, MPI_COMM_WORLD);

  /* 3. grade the local block (optionally with OpenMP threads inside the rank) */
  int lhist[BINS] = {0}, lmn = INT_MAX, lmx = -1;
  double lsum = 0, lsumsq = 0;
#pragma omp parallel for schedule(static) reduction(+ : lsum, lsumsq, lhist[:BINS]) \
    reduction(min : lmn) reduction(max : lmx)
  for (int s = 0; s < mine; s++) {
    int sc = grade_row(e.points, e.key, local + (size_t)s * e.Q, e.Q);
    local_scores[s] = sc;
    lsum += sc;
    lsumsq += (double)sc * sc;
    if (sc < lmn) lmn = sc;
    if (sc > lmx) lmx = sc;
    lhist[bin_of(sc, total)]++;
  }

  /* 4. combine the partial results on rank 0 */
  double gsum = 0, gsumsq = 0;
  int gmn = INT_MAX, gmx = -1, ghist[BINS] = {0};
  int *scores = (int *)malloc(sizeof(int) * (e.S + 1));
  MPI_Reduce(&lsum, &gsum, 1, MPI_DOUBLE, MPI_SUM, 0, MPI_COMM_WORLD);
  MPI_Reduce(&lsumsq, &gsumsq, 1, MPI_DOUBLE, MPI_SUM, 0, MPI_COMM_WORLD);
  MPI_Reduce(&lmn, &gmn, 1, MPI_INT, MPI_MIN, 0, MPI_COMM_WORLD);
  MPI_Reduce(&lmx, &gmx, 1, MPI_INT, MPI_MAX, 0, MPI_COMM_WORLD);
  MPI_Reduce(lhist, ghist, BINS, MPI_INT, MPI_SUM, 0, MPI_COMM_WORLD);
  MPI_Gatherv(local_scores, mine, MPI_INT, scores, counts, displs, MPI_INT, 0, MPI_COMM_WORLD);
  double ms = (MPI_Wtime() - t0) * 1000.0;

  if (rank == 0) {
    int threads = 1;
#ifdef _OPENMP
    threads = omp_get_max_threads();
#endif
    char detail[96];
    snprintf(detail, sizeof detail, "MPI ranks=%d x OpenMP threads=%d; Scatterv/Reduce/Gatherv",
             size, threads);
    print_json("mpi", size, e.S, total, scores, gsum, gsumsq, gmn, gmx, ghist, ms, detail);
  }

  free(scores);
  free(local);
  free(local_scores);
  free(counts);
  free(displs);
  free(scnt);
  free(sdis);
  free(e.points);
  free(e.key);
  if (rank == 0) free(e.ans);
  MPI_Finalize();
  return 0;
}
