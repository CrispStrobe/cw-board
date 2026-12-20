// SPDX-License-Identifier: MPL-2.0
/**
 * Small dense complex linear algebra for `.pz` (pole/zero) analysis.
 *
 * The linearized circuit is a real matrix pencil A(s) = G + s·C.  Its finite
 * poles and transmission zeros are roots of det(G + s·C) = 0.  Rather than
 * introducing a dependency, this module:
 *   1. solves a shifted linear system (G + s0·C) M = C by complex
 *      Gauss-Jordan elimination with partial pivoting, and
 *   2. computes the eigenvalues of M with a complex shifted QR iteration
 *      (modified Gram-Schmidt with reorthogonalization and Wilkinson shift).
 * Roots map back as s = s0 − 1/λ (λ = 0 is an infinite root).
 */

const EPS = 1e-13;

const c = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1]],
  mul: (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]],
  div: (a, b) => {
    const d = b[0] * b[0] + b[1] * b[1];
    return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
  },
  abs2: (z) => z[0] * z[0] + z[1] * z[1],
  abs: (z) => Math.hypot(z[0], z[1]),
  sqrt: (z) => {
    const r = Math.hypot(z[0], z[1]);
    const re = Math.sqrt(Math.max(0, (r + z[0]) / 2));
    const imMag = Math.sqrt(Math.max(0, (r - z[0]) / 2));
    return [re, z[1] < 0 ? -imMag : imMag];
  },
};

function realToComplex(re, im, n) {
  return Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => [re[i * n + j], im ? im[i * n + j] : 0]));
}

/** Solve A * X = B (complex, n×n A, n×m B) with partial pivoting; null if singular. */
function solveComplex(A, B, n, m) {
  let scale = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) scale = Math.max(scale, c.abs(A[i][j]));
  if (!(scale > 0)) return null;
  const tol = scale * EPS;
  const a = A.map((row) => row.map((z) => [z[0], z[1]]));
  const b = B.map((row) => row.map((z) => [z[0], z[1]]));
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let best = c.abs(a[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = c.abs(a[r][col]);
      if (v > best) { best = v; pivot = r; }
    }
    if (!(best > tol)) return null;
    if (pivot !== col) {
      [a[col], a[pivot]] = [a[pivot], a[col]];
      [b[col], b[pivot]] = [b[pivot], b[col]];
    }
    const p = a[col][col];
    for (let j = col; j < n; j++) a[col][j] = c.div(a[col][j], p);
    for (let j = 0; j < m; j++) b[col][j] = c.div(b[col][j], p);
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r][col];
      if (f[0] === 0 && f[1] === 0) continue;
      for (let j = col; j < n; j++) a[r][j] = c.sub(a[r][j], c.mul(f, a[col][j]));
      for (let j = 0; j < m; j++) b[r][j] = c.sub(b[r][j], c.mul(f, b[col][j]));
    }
  }
  return b;
}

function eig2x2(a, b, c0, d) {
  const tr = c.add(a, d);
  const det = c.sub(c.mul(a, d), c.mul(b, c0));
  const disc = c.sub(c.mul(tr, tr), [4 * det[0], 4 * det[1]]);
  const sq = c.sqrt(disc);
  return [c.div(c.add(tr, sq), [2, 0]), c.div(c.sub(tr, sq), [2, 0])];
}

function wilkinsonShift(a, b, c0, d) {
  const [l1, l2] = eig2x2(a, b, c0, d);
  return c.abs2(c.sub(l1, d)) <= c.abs2(c.sub(l2, d)) ? l1 : l2;
}

/** Complex dense eigenvalues by shifted QR iteration. Returns [[re,im],...]. */
export function eigenvaluesComplex(tmp) {
  const n = tmp.length;
  const roots = [];
  const originalN = n;

  function block(M, size) {
    let m = size;
    let iter = 0;
    while (m > 0) {
      if (m === 1) { roots.push(M[0][0].slice()); return; }
      // Bottom deflation: the whole last row below the diagonal must vanish
      // (this QR iteration is on a dense matrix, not an explicit Hessenberg
      // form, so a single zero subdiagonal is not a block split).
      let below = 0;
      let dscale = c.abs(M[m - 1][m - 1]) + 1e-300;
      for (let j = 0; j < m - 1; j++) {
        below = Math.max(below, c.abs(M[m - 1][j]));
        dscale = Math.max(dscale, c.abs(M[j][j]));
      }
      if (below <= 1e-12 * dscale) {
        roots.push(M[m - 1][m - 1].slice());
        m--;
        continue;
      }
      if (m === 2) {
        const [l1, l2] = eig2x2(M[0][0], M[0][1], M[1][0], M[1][1]);
        roots.push(l1, l2);
        return;
      }
      if (++iter > 300 * originalN * originalN) {
        throw new Error('pole-zero QR iteration did not converge');
      }
      const mu = wilkinsonShift(M[m - 2][m - 2], M[m - 2][m - 1], M[m - 1][m - 2], M[m - 1][m - 1]);
      const Q = Array.from({ length: m }, () => Array.from({ length: m }, () => [0, 0]));
      const R = Array.from({ length: m }, () => Array.from({ length: m }, () => [0, 0]));
      const V = Array.from({ length: m }, (_, j) => {
        const col = [];
        for (let i = 0; i < m; i++) {
          const z = [M[i][j][0], M[i][j][1]];
          col.push(i === j ? c.sub(z, mu) : z);
        }
        return col;
      });
      for (let j = 0; j < m; j++) {
        const v = V[j];
        for (let pass = 0; pass < 2; pass++) {
          for (let k = 0; k < j; k++) {
            let r = [0, 0];
            for (let i = 0; i < m; i++) {
              r = c.add(r, c.mul([Q[i][k][0], -Q[i][k][1]], v[i]));
            }
            R[k][j] = c.add(R[k][j], r);
            for (let i = 0; i < m; i++) v[i] = c.sub(v[i], c.mul(Q[i][k], r));
          }
        }
        let norm = Math.sqrt(v.reduce((s, z) => s + c.abs2(z), 0));
        const residualNorm = norm;
        if (norm < 1e-14) {
          // Complete a degenerate column with an orthogonal basis vector.
          // The residual column itself is zero, so its R diagonal is zero;
          // using the completion vector's norm here would break A = Q R.
          for (let p = 0; p < m; p++) {
            const cand = Array.from({ length: m }, (_, i) => (i === p ? [1, 0] : [0, 0]));
            for (let pass = 0; pass < 2; pass++) {
              for (let k = 0; k < j; k++) {
                let r = [0, 0];
                for (let i = 0; i < m; i++) r = c.add(r, c.mul([Q[i][k][0], -Q[i][k][1]], cand[i]));
                for (let i = 0; i < m; i++) cand[i] = c.sub(cand[i], c.mul(Q[i][k], r));
              }
            }
            norm = Math.sqrt(cand.reduce((s, z) => s + c.abs2(z), 0));
            if (norm > 1e-12) {
              for (let i = 0; i < m; i++) v[i] = cand[i];
              break;
            }
          }
        }
        for (let i = 0; i < m; i++) Q[i][j] = [v[i][0] / norm, v[i][1] / norm];
        R[j][j] = [residualNorm < 1e-14 ? 0 : residualNorm, 0];
      }
      const New = Array.from({ length: m }, () => Array.from({ length: m }, () => [0, 0]));
      for (let i = 0; i < m; i++) {
        for (let j = 0; j < m; j++) {
          let sum = [0, 0];
          for (let k = i; k < m; k++) sum = c.add(sum, c.mul(R[i][k], Q[k][j]));
          if (i === j) sum = c.add(sum, mu);
          New[i][j] = sum;
        }
      }
      for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) M[i][j] = New[i][j];
    }
  }

  if (n === 0) return roots;
  block(tmp, n);
  return roots;
}

/**
 * Roots s of det(G + s·C) = 0 for real n×n row-major matrices G and C.
 * A shift s0 is chosen so G + s0·C is nonsingular (s=0 roots included).
 */
export function generalizedPoleZeroRoots(G, C, n) {
  const Gre = realToComplex(G, null, n);
  const Cre = realToComplex(C, null, n);
  const shifts = [0, 1, -1, 100, -100, 1000, -1000, 1e-3, -1e-3];
  for (const s0 of shifts) {
    const A = Gre.map((row, i) => row.map((z, j) => [z[0] + s0 * Cre[i][j][0], z[1]]));
    const M = solveComplex(A, Cre, n, n);
    if (!M) continue;
    let eig;
    try {
      eig = eigenvaluesComplex(M);
    } catch {
      continue;
    }
    const roots = [];
    let maxAbsEig = 0;
    for (const l of eig) maxAbsEig = Math.max(maxAbsEig, c.abs(l));
    for (const l of eig) {
      const mag = c.abs(l);
      if (mag <= 1e-12 * Math.max(1, maxAbsEig)) continue;
      // s = s0 - 1/lambda
      const inv = c.div([1, 0], l);
      const r = [s0 - inv[0], -inv[1]];
      if (!Number.isFinite(r[0]) || !Number.isFinite(r[1])) continue;
      if (Math.hypot(r[0], r[1]) > 1e11) continue;
      roots.push(r);
    }
    // Clean near-real roots; keep repeated (coincident) roots, which are
    // real multiple-pole circuits and must be reported with multiplicity.
    const cleaned = [];
    for (const r of roots) {
      const imagTol = 1e-9 * Math.max(1, Math.abs(r[0]));
      cleaned.push([r[0], Math.abs(r[1]) < imagTol ? 0 : r[1]]);
    }
    return cleaned;
  }
  return [];
}

/** Convert an s-plane root to `{ re, im, frequencyHz, q }`. */
export function describeRoot([re, im]) {
  const mag = Math.hypot(re, im);
  const frequencyHz = mag / (2 * Math.PI);
  const isComplex = Math.abs(im) > 1e-9 * Math.max(1, Math.abs(re));
  const q = isComplex ? mag / (2 * Math.abs(re)) : 0.5;
  return { re, im, frequencyHz, q };
}
