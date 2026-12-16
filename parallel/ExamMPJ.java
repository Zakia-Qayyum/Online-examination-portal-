/*
 * ExamDesk - MPJ Express engine (message passing for Java).
 *
 * Same algorithm as exam_mpi.c: rank 0 reads the submissions, scatters them with
 * Scatterv, every rank grades its block, partial statistics are combined with
 * Reduce and the marks are collected with Gatherv.
 *
 * Build:  javac -cp "$MPJ_HOME/lib/mpj.jar" -d bin/mpj ExamMPJ.java
 * Run:    $MPJ_HOME/bin/mpjrun.sh -np 4 -dev multicore -cp bin/mpj ExamMPJ input.txt
 *         (use -dev niodev for a real cluster)
 */
import java.io.*;
import java.util.*;
import mpi.*;

public class ExamMPJ {
  static final int BINS = 10;

  static int binOf(int score, int total) {
    if (total <= 0) return 0;
    int b = (int) (((long) score * BINS) / total);
    return b >= BINS ? BINS - 1 : b;
  }

  public static void main(String[] argv) throws Exception {
    String[] args = MPI.Init(argv);
    int rank = MPI.COMM_WORLD.Rank(), size = MPI.COMM_WORLD.Size();

    int[] dims = new int[2]; // {S, Q}
    int[] ok = {1};
    int[] points = null, key = null, ans = null;
    if (rank == 0) {
      try (BufferedReader reader = new BufferedReader(new FileReader(args[0]))) {
        StreamTokenizer in = new StreamTokenizer(reader);
        dims[0] = next(in);
        dims[1] = next(in);
        points = new int[dims[1]];
        key = new int[dims[1]];
        for (int q = 0; q < dims[1]; q++) {
          points[q] = next(in);
          key[q] = next(in);
        }
        ans = new int[dims[0] * dims[1]];
        for (int i = 0; i < ans.length; i++) ans[i] = next(in);
      } catch (Exception ex) {
        ok[0] = 0;
      }
    }
    MPI.COMM_WORLD.Bcast(ok, 0, 1, MPI.INT, 0);
    if (ok[0] == 0) {
      if (rank == 0) System.err.println("ExamMPJ: cannot read input file");
      MPI.Finalize();
      System.exit(1);
    }

    // 1. broadcast the exam definition
    MPI.COMM_WORLD.Bcast(dims, 0, 2, MPI.INT, 0);
    int S = dims[0], Q = dims[1];
    if (rank != 0) {
      points = new int[Q];
      key = new int[Q];
    }
    MPI.COMM_WORLD.Bcast(points, 0, Q, MPI.INT, 0);
    MPI.COMM_WORLD.Bcast(key, 0, Q, MPI.INT, 0);
    int total = 0;
    for (int q = 0; q < Q; q++) if (key[q] >= 0) total += points[q];

    // 2. partition and scatter the submissions
    int[] counts = new int[size], displs = new int[size];
    int[] scnt = new int[size], sdis = new int[size];
    int base = S / size, extra = S % size, at = 0;
    for (int r = 0; r < size; r++) {
      counts[r] = base + (r < extra ? 1 : 0);
      displs[r] = at;
      scnt[r] = counts[r] * Q;
      sdis[r] = displs[r] * Q;
      at += counts[r];
    }
    int mine = counts[rank];
    int[] local = new int[mine * Q];
    if (rank != 0) ans = new int[0];

    MPI.COMM_WORLD.Barrier();
    double t0 = MPI.Wtime();
    MPI.COMM_WORLD.Scatterv(ans, 0, scnt, sdis, MPI.INT, local, 0, mine * Q, MPI.INT, 0);

    // 3. grade the local block
    int[] localScores = new int[mine];
    double[] lsum = {0, 0}; // sum, sum of squares
    int[] lmin = {Integer.MAX_VALUE}, lmax = {-1};
    int[] lhist = new int[BINS];
    for (int s = 0; s < mine; s++) {
      int sc = 0;
      for (int q = 0; q < Q; q++) if (key[q] >= 0 && local[s * Q + q] == key[q]) sc += points[q];
      localScores[s] = sc;
      lsum[0] += sc;
      lsum[1] += (double) sc * sc;
      if (sc < lmin[0]) lmin[0] = sc;
      if (sc > lmax[0]) lmax[0] = sc;
      lhist[binOf(sc, total)]++;
    }

    // 4. combine on rank 0
    double[] gsum = new double[2];
    int[] gmin = {Integer.MAX_VALUE}, gmax = {-1}, ghist = new int[BINS];
    int[] scores = new int[S];
    MPI.COMM_WORLD.Reduce(lsum, 0, gsum, 0, 2, MPI.DOUBLE, MPI.SUM, 0);
    MPI.COMM_WORLD.Reduce(lmin, 0, gmin, 0, 1, MPI.INT, MPI.MIN, 0);
    MPI.COMM_WORLD.Reduce(lmax, 0, gmax, 0, 1, MPI.INT, MPI.MAX, 0);
    MPI.COMM_WORLD.Reduce(lhist, 0, ghist, 0, BINS, MPI.INT, MPI.SUM, 0);
    MPI.COMM_WORLD.Gatherv(localScores, 0, mine, MPI.INT, scores, 0, counts, displs, MPI.INT, 0);
    double ms = (MPI.Wtime() - t0) * 1000.0;

    if (rank == 0) {
      double mean = S > 0 ? gsum[0] / S : 0;
      double var = S > 0 ? gsum[1] / S - mean * mean : 0;
      if (var < 0) var = 0;
      int mn = S > 0 ? gmin[0] : 0, mx = S > 0 ? gmax[0] : 0;
      StringBuilder sb = new StringBuilder();
      sb.append("{\"engine\":\"mpj\",\"workers\":").append(size);
      sb.append(",\"students\":").append(S).append(",\"objectiveTotal\":").append(total);
      sb.append(",\"scores\":[");
      for (int i = 0; i < S; i++) sb.append(i > 0 ? "," : "").append(scores[i]);
      sb.append("],\"mean\":").append(String.format(Locale.ROOT, "%.4f", mean));
      sb.append(",\"min\":").append(mn).append(",\"max\":").append(mx);
      sb.append(",\"stddev\":").append(String.format(Locale.ROOT, "%.4f", Math.sqrt(var)));
      sb.append(",\"histogram\":[");
      for (int b = 0; b < BINS; b++) sb.append(b > 0 ? "," : "").append(ghist[b]);
      sb.append("],\"elapsedMs\":").append(String.format(Locale.ROOT, "%.3f", ms));
      sb.append(",\"detail\":\"MPJ Express ranks=").append(size);
      sb.append("; Scatterv/Reduce/Gatherv\"}");
      System.out.println(sb);
    }
    MPI.Finalize();
  }

  static int next(StreamTokenizer in) throws IOException {
    if (in.nextToken() != StreamTokenizer.TT_NUMBER) throw new IOException("bad number");
    return (int) in.nval;
  }
}
