/**
 * Amanatides & Woo voxel traversal — walk the grid cells a ray pierces, in
 * order, until a target block or max distance. Pure TS, shared by the main
 * thread (interaction targeting) and usable in tests.
 */

export interface RayHit {
  /** block coords of the hit cell */
  x: number;
  y: number;
  z: number;
  /** face normal of the entered face (unit axis, sign) */
  nx: number;
  ny: number;
  nz: number;
  /** ray parameter of the hit */
  dist: number;
  /** block id at the hit cell */
  id: number;
}

/**
 * @param origin world-space ray start
 * @param dir normalized direction
 * @param maxDist reach in blocks
 * @param getBlock world block lookup (id, 0 = air)
 * @param target predicate — traversal stops at the first cell where it holds
 */
export function raycastVoxels(
  origin: { x: number; y: number; z: number },
  dir: { x: number; y: number; z: number },
  maxDist: number,
  getBlock: (x: number, y: number, z: number) => number,
  target: (id: number) => boolean = (id) => id !== 0,
): RayHit | null {
  let x = Math.floor(origin.x);
  let y = Math.floor(origin.y);
  let z = Math.floor(origin.z);

  const stepX = dir.x > 0 ? 1 : -1;
  const stepY = dir.y > 0 ? 1 : -1;
  const stepZ = dir.z > 0 ? 1 : -1;

  const tDeltaX = dir.x !== 0 ? Math.abs(1 / dir.x) : Number.POSITIVE_INFINITY;
  const tDeltaY = dir.y !== 0 ? Math.abs(1 / dir.y) : Number.POSITIVE_INFINITY;
  const tDeltaZ = dir.z !== 0 ? Math.abs(1 / dir.z) : Number.POSITIVE_INFINITY;

  const fracX = origin.x - x;
  const fracY = origin.y - y;
  const fracZ = origin.z - z;
  let tMaxX = dir.x !== 0 ? tDeltaX * (dir.x > 0 ? 1 - fracX : fracX) : Number.POSITIVE_INFINITY;
  let tMaxY = dir.y !== 0 ? tDeltaY * (dir.y > 0 ? 1 - fracY : fracY) : Number.POSITIVE_INFINITY;
  let tMaxZ = dir.z !== 0 ? tDeltaZ * (dir.z > 0 ? 1 - fracZ : fracZ) : Number.POSITIVE_INFINITY;

  let nx = 0;
  let ny = 0;
  let nz = 0;
  let t = 0;

  // a ray starting inside a target block counts as an immediate hit
  const startId = getBlock(x, y, z);
  if (target(startId)) return { x, y, z, nx, ny, nz, dist: 0, id: startId };

  while (t <= maxDist) {
    if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
      x += stepX;
      t = tMaxX;
      tMaxX += tDeltaX;
      nx = -stepX;
      ny = 0;
      nz = 0;
    } else if (tMaxY <= tMaxZ) {
      y += stepY;
      t = tMaxY;
      tMaxY += tDeltaY;
      nx = 0;
      ny = -stepY;
      nz = 0;
    } else {
      z += stepZ;
      t = tMaxZ;
      tMaxZ += tDeltaZ;
      nx = 0;
      ny = 0;
      nz = -stepZ;
    }
    if (t > maxDist) break;
    const id = getBlock(x, y, z);
    if (target(id)) return { x, y, z, nx, ny, nz, dist: t, id };
  }
  return null;
}
