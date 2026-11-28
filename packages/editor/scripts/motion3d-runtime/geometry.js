import * as THREE from 'three';

function roundedCard(sx, sy, sz) {
  const hw = sx * 0.5, hh = sy * 0.5, r = Math.min(hw, hh) * 0.14, sh = new THREE.Shape(), d = Math.max(0.012, sz * 0.045);
  sh.moveTo(-hw + r, -hh); sh.lineTo(hw - r, -hh); sh.quadraticCurveTo(hw, -hh, hw, -hh + r); sh.lineTo(hw, hh - r);
  sh.quadraticCurveTo(hw, hh, hw - r, hh); sh.lineTo(-hw + r, hh); sh.quadraticCurveTo(-hw, hh, -hw, hh - r); sh.lineTo(-hw, -hh + r); sh.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  const g = new THREE.ExtrudeGeometry(sh, { depth: d, bevelEnabled: true, bevelThickness: d * 0.35, bevelSize: r * 0.18, bevelSegments: 3, curveSegments: 8 });
  g.center();
  return g;
}

/** Primitive geometry; `instanced` uses low-poly variants so 512 particles stay inside the triangle cap. */
export function makePrimGeom(shape, size = [1, 1, 1], instanced = false) {
  const [sx, sy, sz] = size;
  if (shape === 'sphere') { const g = instanced ? new THREE.SphereGeometry(0.5, 10, 6) : new THREE.SphereGeometry(0.5, 32, 24); g.scale(sx, sy, sz); return g; }
  if (shape === 'cylinder') return new THREE.CylinderGeometry(0.5 * sx, 0.5 * sz, sy, instanced ? 12 : 36);
  if (shape === 'plane') return new THREE.PlaneGeometry(sx, sy);
  if (shape === 'torus') return instanced ? new THREE.TorusGeometry(0.42 * sx, 0.08 * Math.min(sx, sy), 6, 12) : new THREE.TorusGeometry(0.42 * sx, 0.08 * Math.min(sx, sy), 20, 56);
  return shape === 'rounded-card' && !instanced ? roundedCard(sx, sy, sz) : new THREE.BoxGeometry(sx, sy, sz);
}
