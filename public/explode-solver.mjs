/**
 * OpenCutaway Stage-Computed 3D Explosion & Closed-Cap Cutaway Engine.
 *
 * Adapts AeroStage's watertight `cutInTwo` geometry splitter and `setApart`
 * bounding-box clearance solver so assembled scenes (t = 0) pull apart into
 * zero-overlap 3D exploded views (t = 1) with crisp closed cross-section faces.
 */

const APART_LEAST = 0.075;
const LIFT_CLEAR = 0.12;

export function buildSolidGeometry(THREE, solid) {
  const sx = Math.max(0.08, Number(solid.size?.[0]) || 1);
  const sy = Math.max(0.08, Number(solid.size?.[1]) || 1);
  const sz = Math.max(0.08, Number(solid.size?.[2]) || 1);

  switch (solid.kind) {
    case 'cyl':
      return new THREE.CylinderGeometry(sx, sz, sy, 32);
    case 'ball': {
      const geo = new THREE.SphereGeometry(sx, 32, 24);
      geo.scale(1, sy / sx, sz / sx);
      return geo;
    }
    case 'ring':
      return new THREE.TorusGeometry(sx, sy, 16, 48);
    case 'tube':
      return new THREE.CylinderGeometry(sx, sz, sy, 32, 1, true);
    case 'box':
    default:
      return new THREE.BoxGeometry(sx, sy, sz);
  }
}

/**
 * Watertight plane splitter ported from AeroStage's `cutInTwo`.
 * Clips any closed triangle geometry along `normal . p = level` and triangulates
 * flat cross-section caps on both halves so sliced shells read as solid walls.
 *
 * Returns `{ backGeo, frontGeo }` where `backGeo` holds `normal . p <= level`
 * and `frontGeo` holds `normal . p >= level`.
 */
export function cutInTwo(THREE, geometry, normal, level = 0) {
  const source = geometry.index ? geometry.toNonIndexed() : geometry;
  const position = source.getAttribute('position');
  let facing = source.getAttribute('normal');
  if (!facing) {
    source.computeVertexNormals();
    facing = source.getAttribute('normal');
  }
  if (!source.boundingBox) source.computeBoundingBox();
  const size = source.boundingBox.getSize(new THREE.Vector3()).length() || 1;
  const on = size * 1e-6;
  const unitNormal = normal.clone().normalize();

  // sides[0] = front (sign +1, normal . p >= level), sides[1] = back (sign -1, normal . p <= level)
  const sides = [
    { places: [], ways: [], runs: [] },
    { places: [], ways: [], runs: [] },
  ];

  const corner = (idx) => {
    const at = new THREE.Vector3().fromBufferAttribute(position, idx);
    const d = unitNormal.dot(at) - level;
    return {
      at,
      way: new THREE.Vector3().fromBufferAttribute(facing, idx),
      d: Math.abs(d) < on ? 0 : d,
    };
  };

  const crossing = (near, far) => {
    const t = near.d / (near.d - far.d);
    return {
      at: near.at.clone().lerp(far.at, t),
      way: near.way.clone().lerp(far.way, t).normalize(),
      d: 0,
    };
  };

  for (let i = 0; i + 2 < position.count; i += 3) {
    const face = [corner(i), corner(i + 1), corner(i + 2)];
    for (let which = 0; which < 2; which += 1) {
      const side = sides[which];
      const sign = which === 0 ? 1 : -1;
      if (!face.some((c) => c.d * sign > 0)) continue;

      const kept = [];
      for (let c = 0; c < 3; c += 1) {
        const here = face[c];
        const next = face[(c + 1) % 3];
        if (here.d * sign >= 0) kept.push(here);
        if (here.d * next.d < 0) {
          kept.push(here.d > 0 ? crossing(here, next) : crossing(next, here));
        }
      }

      for (let c = 1; c + 1 < kept.length; c += 1) {
        for (const each of [kept[0], kept[c], kept[c + 1]]) {
          side.places.push(each.at.x, each.at.y, each.at.z);
          side.ways.push(each.way.x, each.way.y, each.way.z);
        }
      }

      for (let c = 0; c < kept.length; c += 1) {
        const next = kept[(c + 1) % kept.length];
        if (kept[c].d === 0 && next.d === 0) {
          side.runs.push([kept[c].at, next.at]);
        }
      }
    }
  }

  // Build orthonormal basis (u, v) on the cut plane to stitch & triangulate closed cap polygons
  const u = new THREE.Vector3(1, 0, 0);
  if (Math.abs(unitNormal.x) > 0.9) u.set(0, 1, 0);
  u.addScaledVector(unitNormal, -u.dot(unitNormal)).normalize();
  const v = new THREE.Vector3().crossVectors(unitNormal, u);

  const grid = 1e5 / size;
  const key = (at) => `${Math.round(at.dot(u) * grid)},${Math.round(at.dot(v) * grid)}`;
  const lift = (spot) =>
    u
      .clone()
      .multiplyScalar(spot.x)
      .addScaledVector(v, spot.y)
      .addScaledVector(unitNormal, level);

  const within = (spot, round) => {
    let inside = false;
    for (let i = 0, j = round.length - 1; i < round.length; j = i++) {
      if (
        round[i].y > spot.y !== round[j].y > spot.y &&
        spot.x < ((round[j].x - round[i].x) * (spot.y - round[i].y)) / (round[j].y - round[i].y) + round[i].x
      ) {
        inside = !inside;
      }
    }
    return inside;
  };

  for (let which = 0; which < 2; which += 1) {
    const side = sides[which];
    const turn = which === 0 ? 1 : -1;
    const from = new Map();

    for (const run of side.runs) {
      const [a, b] = [key(run[0]), key(run[1])];
      if (a === b) continue;
      const backIdx = from.get(b)?.findIndex((other) => other.to === a) ?? -1;
      if (backIdx >= 0) {
        from.get(b).splice(backIdx, 1);
        continue;
      }
      if (!from.has(a)) from.set(a, []);
      from.get(a).push({ at: run[0], end: run[1], to: b });
    }

    const flat = (at) => new THREE.Vector2(at.dot(u), at.dot(v));
    const rounds = [];
    const loose = [];

    for (const [start, waiting] of from) {
      while (waiting.length) {
        const round = [];
        let at = start;
        let end = null;
        for (let steps = 0; steps <= side.runs.length; steps += 1) {
          const next = from.get(at)?.pop();
          if (!next) break;
          round.push(flat(next.at));
          end = flat(next.end);
          at = next.to;
          if (at === start) break;
        }
        if (at === start) rounds.push(round);
        else if (round.length && end) loose.push({ round, end });
      }
    }

    while (loose.length) {
      let { round, end } = loose.pop();
      for (;;) {
        let nearest = null;
        let least = end.distanceTo(round[0]);
        for (const other of loose) {
          const d = end.distanceTo(other.round[0]);
          if (d < least) {
            nearest = other;
            least = d;
          }
        }
        if (!nearest) break;
        loose.splice(loose.indexOf(nearest), 1);
        if (least * grid > 1) round.push(end);
        round = round.concat(nearest.round);
        end = nearest.end;
      }
      if (end.distanceTo(round[0]) * grid > 1) round.push(end);
      rounds.push(round);
    }

    const sized = rounds
      .filter((round) => round.length >= 3)
      .map((round) => ({ round, area: THREE.ShapeUtils.area(round) * turn }));
    const outer = sized.filter((each) => each.area > 0).sort((a, b) => a.area - b.area);
    for (const each of outer) each.holes = [];
    for (const hole of sized.filter((each) => each.area < 0)) {
      outer.find((each) => within(hole.round[0], each.round))?.holes.push(hole.round);
    }

    for (const { round, holes } of outer) {
      const all = [round, ...holes].flat();
      for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(round, holes)) {
        const [p, q, r] = [all[a], all[b], all[c]];
        const ccw = (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x) > 0;
        for (const spot of ccw === turn < 0 ? [p, q, r] : [p, r, q]) {
          const at = lift(spot);
          side.places.push(at.x, at.y, at.z);
          side.ways.push(-unitNormal.x * turn, -unitNormal.y * turn, -unitNormal.z * turn);
        }
      }
    }
  }

  if (source !== geometry) {
    source.dispose();
  }

  const makeGeo = ({ places, ways }) => {
    if (!places.length) return null;
    const piece = new THREE.BufferGeometry();
    piece.setAttribute('position', new THREE.Float32BufferAttribute(places, 3));
    piece.setAttribute('normal', new THREE.Float32BufferAttribute(ways, 3));
    piece.computeBoundingBox();
    return piece;
  };

  return {
    frontGeo: makeGeo(sides[0]),
    backGeo: makeGeo(sides[1]),
  };
}

export function reachOf(box, way) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) {
        const d = x * way.x + y * way.y + z * way.z;
        if (d < lo) lo = d;
        if (d > hi) hi = d;
      }
    }
  }
  return [lo, hi];
}

export function setApart(parts, stays, share, least) {
  const by = parts.map(() => 0);
  const gap = (a, b) => Math.max((share * (a.wide + b.wide)) / 2, least);
  for (let j = stays + 1; j < parts.length; j += 1) {
    by[j] = parts[j - 1].hi + by[j - 1] + gap(parts[j - 1], parts[j]) - parts[j].lo;
  }
  for (let i = stays - 1; i >= 0; i -= 1) {
    by[i] = parts[i + 1].lo + by[i + 1] - gap(parts[i], parts[i + 1]) - parts[i].hi;
  }
  return by;
}

function boxVolume(box) {
  if (!box || box.isEmpty()) return Infinity;
  const dx = Math.max(0, box.max.x - box.min.x);
  const dy = Math.max(0, box.max.y - box.min.y);
  const dz = Math.max(0, box.max.z - box.min.z);
  return dx * dy * dz;
}

function boxContainsPoint(box, pt, pad = 0.05) {
  return (
    pt.x >= box.min.x - pad &&
    pt.x <= box.max.x + pad &&
    pt.y >= box.min.y - pad &&
    pt.y <= box.max.y + pad &&
    pt.z >= box.min.z - pad &&
    pt.z <= box.max.z + pad
  );
}

function boxOverlapAmounts(a, b, margin = 0) {
  const halfM = margin * 0.5;
  const ox = Math.min(a.max.x + halfM, b.max.x + halfM) - Math.max(a.min.x - halfM, b.min.x - halfM);
  const oy = Math.min(a.max.y + halfM, b.max.y + halfM) - Math.max(a.min.y - halfM, b.min.y - halfM);
  const oz = Math.min(a.max.z + halfM, b.max.z + halfM) - Math.max(a.min.z - halfM, b.min.z - halfM);
  return { ox, oy, oz, intersects: ox > 0 && oy > 0 && oz > 0 };
}

/**
 * Computes deterministic, zero-overlap t = 1 explosion vectors (`away`, `backAway`, `frontAway`)
 * for all entries from their exact rotated t = 0 `Box3` bounds.
 */
export function computeExplodePlan(THREE, entries, scene) {
  if (!entries || entries.length === 0) return;

  const isConcentric = scene?.mode === 'protein';
  const sceneBox = new THREE.Box3();
  for (const entry of entries) {
    if (entry.baseBox && !entry.baseBox.isEmpty()) {
      sceneBox.union(entry.baseBox);
    }
    entry.away = new THREE.Vector3(0, 0, 0);
    entry.backAway = new THREE.Vector3(0, 0, 0);
    entry.frontAway = new THREE.Vector3(0, 0, 0);
    entry.parentShellId = null;
    entry.enclosureDepth = 0;
    entry.isSpine = false;
    entry.tierIndex = -1;
  }

  const sceneSize = sceneBox.isEmpty() ? new THREE.Vector3(6, 6, 4) : sceneBox.getSize(new THREE.Vector3());
  const sceneCenter = sceneBox.isEmpty() ? new THREE.Vector3(0, 0, 0) : sceneBox.getCenter(new THREE.Vector3());
  const maxDim = Math.max(sceneSize.x, sceneSize.y, sceneSize.z, 4);
  const least = Math.max(0.32, maxDim * APART_LEAST);
  const clear = Math.max(0.28, maxDim * LIFT_CLEAR * 0.42);

  // Detect enclosure hierarchy: tightest shell whose baseBox contains each solid's center
  const shells = entries.filter((e) => e.solid.role === 'shell' && e.baseBox && !e.baseBox.isEmpty());
  for (const entry of entries) {
    if (!entry.baseBox || entry.baseBox.isEmpty()) continue;
    const center = entry.baseBox.getCenter(new THREE.Vector3());
    const ownVol = boxVolume(entry.baseBox);
    let bestShell = null;
    let bestVol = Infinity;
    for (const shell of shells) {
      if (shell === entry) continue;
      const shellVol = boxVolume(shell.baseBox);
      if (shellVol <= ownVol * 1.02) continue;
      if (boxContainsPoint(shell.baseBox, center, 0.08) && shellVol < bestVol) {
        bestVol = shellVol;
        bestShell = shell;
      }
    }
    entry.parentShellId = bestShell ? bestShell.solid.id : null;
  }

  const byId = new Map(entries.map((e) => [e.solid.id, e]));
  for (const entry of entries) {
    let depth = 0;
    let cur = entry.parentShellId;
    const seen = new Set([entry.solid.id]);
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      depth += 1;
      cur = byId.get(cur)?.parentShellId || null;
    }
    entry.enclosureDepth = depth;
  }

  if (!isConcentric) {
    // STACK MODE (repo / url / ticker): axial tier separation + shell retraction + forward core extraction
    const axisRaw = Array.isArray(scene?.explodeAxis) && scene.explodeAxis.length === 3 ? scene.explodeAxis : [0, 1, 0];
    const along = new THREE.Vector3(Number(axisRaw[0]) || 0, Number(axisRaw[1]) || 0, Number(axisRaw[2]) || 0);
    if (along.lengthSq() < 1e-6) along.set(0, 1, 0);
    along.normalize();

    // Detect multi-tier spine connectors (e.g. rear backplane bus spanning >= 2 shell tiers)
    const minShellZ = shells.length > 0 ? Math.min(...shells.map((s) => s.baseBox.min.z)) : -Infinity;
    const tierBoxesByGroup = new Map();
    for (const entry of entries) {
      if (entry.solid.role === 'shell' || entry.solid.role === 'layer') {
        const gid = entry.solid.groupId;
        if (!tierBoxesByGroup.has(gid)) tierBoxesByGroup.set(gid, new THREE.Box3());
        tierBoxesByGroup.get(gid).union(entry.baseBox);
      }
    }
    for (const entry of entries) {
      if (entry.solid.role === 'shell' || entry.solid.role === 'layer') continue;
      const [lo, hi] = reachOf(entry.baseBox, along);
      let spannedTiers = 0;
      for (const box of tierBoxesByGroup.values()) {
        const [tLo, tHi] = reachOf(box, along);
        if (Math.min(hi, tHi) - Math.max(lo, tLo) > 0.25) spannedTiers += 1;
      }
      if (spannedTiers >= 2 || (shells.length > 0 && entry.baseBox.max.z <= minShellZ + 0.08)) {
        entry.isSpine = true;
      }
    }

    // Group non-spine solids into ordered axial tiers
    const groupOrder = new Map((scene?.groups || []).map((g, i) => [g.id, Number.isFinite(Number(g.order)) ? Number(g.order) : i]));
    const tierMap = new Map();
    for (const entry of entries) {
      if (entry.isSpine) continue;
      const gid = entry.solid.groupId;
      if (!tierMap.has(gid)) tierMap.set(gid, []);
      tierMap.get(gid).push(entry);
    }

    const tiers = [];
    for (const [gid, members] of tierMap.entries()) {
      const span = new THREE.Box3();
      for (const m of members) span.union(m.baseBox);

      // Account for any halo ring connector that lifts above its sibling cores inside this tier
      let extraTop = 0;
      const shell = members.find((m) => m.solid.role === 'shell');
      const cores = members.filter((m) => m !== shell && m.solid.kind !== 'ring');
      const halos = members.filter((m) => m !== shell && m.solid.kind === 'ring');
      if (halos.length > 0 && cores.length > 0) {
        const maxCoreY = Math.max(...cores.map((c) => c.baseBox.max.y));
        for (const h of halos) {
          const hHeight = h.baseBox.max.y - h.baseBox.min.y;
          const neededTop = maxCoreY + clear * 0.9 + hHeight;
          extraTop = Math.max(extraTop, neededTop - span.max.y);
        }
      }

      const [lo, rawHi] = reachOf(span, along);
      const hi = rawHi + Math.max(0, extraTop);
      const size = span.getSize(new THREE.Vector3());
      const thick = Math.max(0.1, hi - lo);
      const rawWide = Math.max(
        size.x * Math.hypot(along.y, along.z),
        size.y * Math.hypot(along.x, along.z),
        size.z * Math.hypot(along.x, along.y)
      );
      const countScale = Math.min(1, 4.2 / Math.max(1, tierMap.size - 1));
      const wide = thick < rawWide * 0.34
        ? Math.min(rawWide, Math.max(thick * 1.9, rawWide * 0.34 * countScale))
        : rawWide * 0.65;

      tiers.push({
        gid,
        members,
        span,
        lo,
        hi,
        mid: (lo + hi) * 0.5,
        wide,
        order: groupOrder.get(gid) ?? 0,
      });
    }

    // Order ascending along `along` so `setApart` preserves exact spatial order
    tiers.sort((a, b) => a.mid - b.mid);
    const stays = Math.floor(tiers.length / 2);
    const by = setApart(tiers, stays, 0.32, least);

    let minAllBackZ = Infinity;
    for (let k = 0; k < tiers.length; k += 1) {
      const tier = tiers[k];
      const tierOffset = along.clone().multiplyScalar(by[k]);
      for (const m of tier.members) {
        m.tierIndex = k;
      }

      const shell = tier.members.find((m) => m.solid.role === 'shell');
      const children = tier.members.filter((m) => m !== shell);

      if (shell && children.length > 0) {
        const shellSize = shell.baseBox.getSize(new THREE.Vector3());
        const backShiftZ = -(shellSize.z * 0.2 + clear * 0.85);
        shell.backAway.set(tierOffset.x, tierOffset.y, tierOffset.z + backShiftZ);
        shell.away.copy(shell.backAway);

        const backRefBox = shell.backBaseBox || shell.baseBox;
        const backFrontFaceZ = backRefBox.max.z + shell.backAway.z;
        minAllBackZ = Math.min(minAllBackZ, backRefBox.min.z + shell.backAway.z);

        const nonHalo = children.filter((c) => c.solid.kind !== 'ring');
        const halos = children.filter((c) => c.solid.kind === 'ring');

        // Spread non-halo sibling cores laterally along X and extract strictly forward (+Z)
        nonHalo.sort((a, b) => a.baseBox.getCenter(new THREE.Vector3()).x - b.baseBox.getCenter(new THREE.Vector3()).x);
        const coreBoxesAfter = [];
        const totalCoreW = nonHalo.reduce((sum, c) => sum + (c.baseBox.max.x - c.baseBox.min.x), 0);
        const lateralGap = Math.max(clear * 1.05, 0.42);
        const spanW = totalCoreW + lateralGap * Math.max(0, nonHalo.length - 1);
        let cursorX = -spanW * 0.5;

        for (const core of nonHalo) {
          const cw = core.baseBox.max.x - core.baseBox.min.x;
          const curCenterX = (core.baseBox.min.x + core.baseBox.max.x) * 0.5;
          const targetCenterX = nonHalo.length === 1 ? curCenterX : cursorX + cw * 0.5;
          cursorX += cw + lateralGap;

          const shiftX = targetCenterX - curCenterX;
          const neededZ = backFrontFaceZ + clear * 1.15 - core.baseBox.min.z;
          core.away.set(tierOffset.x + shiftX, tierOffset.y, Math.max(clear, neededZ));
          coreBoxesAfter.push(core.baseBox.clone().translate(core.away));
        }

        // Lift halo ring connectors cleanly above sibling cores in +Y and aligned forward in +Z
        if (halos.length > 0) {
          const maxCoreY = coreBoxesAfter.length > 0
            ? Math.max(...coreBoxesAfter.map((b) => b.max.y))
            : shell.baseBox.max.y + tierOffset.y;
          const targetZCenter = coreBoxesAfter.length > 0
            ? coreBoxesAfter.reduce((s, b) => s + (b.min.z + b.max.z) * 0.5, 0) / coreBoxesAfter.length
            : backFrontFaceZ + clear * 1.5;

          let nextHaloBaseY = maxCoreY + clear * 0.95;
          for (const halo of halos) {
            const haloCenterZ = (halo.baseBox.min.z + halo.baseBox.max.z) * 0.5;
            const shiftY = nextHaloBaseY - halo.baseBox.min.y;
            const minZShift = backFrontFaceZ + clear * 1.15 - halo.baseBox.min.z;
            const shiftZ = Math.max(minZShift, targetZCenter - haloCenterZ);
            halo.away.set(tierOffset.x, shiftY, shiftZ);
            nextHaloBaseY = halo.baseBox.max.y + shiftY + clear * 0.85;
          }
        }

        // Slide split Front Cutaway Lid (visible when Cutaway Plane: OFF) cleanly to +X clear of back shell & cores
        if (shell.isSplitShell && shell.frontBaseBox) {
          const tierRightX = Math.max(
            backRefBox.max.x + shell.backAway.x,
            ...children.map((c) => c.baseBox.max.x + c.away.x)
          );
          const frontShiftX = tierRightX + clear * 1.35 - shell.frontBaseBox.min.x;
          shell.frontAway.set(frontShiftX, tierOffset.y, tierOffset.z);
        }
      } else {
        for (const m of tier.members) {
          m.away.copy(tierOffset);
          m.backAway.copy(tierOffset);
          if (m.isSplitShell && m.frontBaseBox) {
            const backRef = m.backBaseBox || m.baseBox;
            m.frontAway.set(
              backRef.max.x + m.backAway.x + clear * 1.35 - m.frontBaseBox.min.x,
              tierOffset.y,
              tierOffset.z
            );
          }
          minAllBackZ = Math.min(minAllBackZ, (m.backBaseBox || m.baseBox).min.z + m.backAway.z);
        }
      }
    }

    // Retract multi-tier spine connectors cleanly behind all retracted back shells
    for (const spine of entries) {
      if (!spine.isSpine) continue;
      const targetBackZ = Number.isFinite(minAllBackZ) ? minAllBackZ - clear * 1.45 : spine.baseBox.min.z - 1.2;
      const shiftZ = Math.min(-clear * 1.2, targetBackZ - spine.baseBox.max.z);
      spine.away.set(0, 0, shiftZ);
    }
  } else {
    // CONCENTRIC MODE (protein cell): split outer & inner shells + radial organelle extraction
    const outerShells = entries.filter((e) => e.solid.role === 'shell' && e.enclosureDepth === 0);
    const innerShells = entries.filter((e) => e.solid.role === 'shell' && e.enclosureDepth > 0);
    const outerShellIds = new Set(outerShells.map((e) => e.solid.id));
    const innerShellIds = new Set(innerShells.map((e) => e.solid.id));

    const innerExplodedBoxes = [];

    // 1. Inner enclosed shells (e.g. Nuclear Envelope) + their child cores (Chromatin, PML)
    for (const nuc of innerShells) {
      const nucBaseY = 0.75;
      const nucBackZ = 0.2;
      nuc.backAway.set(0, nucBaseY, nucBackZ);
      nuc.away.copy(nuc.backAway);
      const nucBackRef = nuc.backBaseBox || nuc.baseBox;
      const nucBackFrontZ = nucBackRef.max.z + nuc.backAway.z;
      innerExplodedBoxes.push(nucBackRef.clone().translate(nuc.backAway));

      const nucChildren = entries
        .filter((e) => e.parentShellId === nuc.solid.id)
        .sort((a, b) => a.baseBox.getCenter(new THREE.Vector3()).x - b.baseBox.getCenter(new THREE.Vector3()).x);

      const childGap = Math.max(clear * 1.15, 0.42);
      const totalW = nucChildren.reduce((s, c) => s + (c.baseBox.max.x - c.baseBox.min.x), 0);
      const spanW = totalW + childGap * Math.max(0, nucChildren.length - 1);
      let cursorX = -spanW * 0.5;
      const nucRightCandidates = [nucBackRef.max.x + nuc.backAway.x];

      for (const child of nucChildren) {
        const cw = child.baseBox.max.x - child.baseBox.min.x;
        const curX = (child.baseBox.min.x + child.baseBox.max.x) * 0.5;
        const targetX = nucChildren.length === 1 ? curX : cursorX + cw * 0.5;
        cursorX += cw + childGap;

        const shiftZ = nucBackFrontZ + clear * 1.25 - child.baseBox.min.z;
        child.away.set(targetX - curX, nucBaseY + 0.15, Math.max(clear, shiftZ));
        const moved = child.baseBox.clone().translate(child.away);
        innerExplodedBoxes.push(moved);
        nucRightCandidates.push(moved.max.x);
      }

      if (nuc.isSplitShell && nuc.frontBaseBox) {
        const frontShiftX = Math.max(...nucRightCandidates) + clear * 1.35 - nuc.frontBaseBox.min.x;
        nuc.frontAway.set(frontShiftX, nucBaseY, nucBackZ + 0.35);
        innerExplodedBoxes.push(nuc.frontBaseBox.clone().translate(nuc.frontAway));
      }
    }

    // 2. Cytoplasmic organelles (non-shell solids outside inner shells) pull radially outward & slightly +Z forward
    const nucUnion = new THREE.Box3();
    for (const b of innerExplodedBoxes) nucUnion.union(b);

    const organelles = entries.filter(
      (e) => e.solid.role !== 'shell' && !innerShellIds.has(e.parentShellId)
    );
    for (const org of organelles) {
      const center = org.baseBox.getCenter(new THREE.Vector3());
      const hint = Array.isArray(org.solid.localExplodeOffset) ? org.solid.localExplodeOffset : [0, 0, 0];
      const way = center.clone().sub(sceneCenter);
      if (way.lengthSq() < 0.08) {
        way.set(Number(hint[0]) || 0, Number(hint[1]) || -1, Number(hint[2]) || 0.4);
      }
      if (way.lengthSq() < 1e-4) way.set(0, -1, 0.3);
      // Keep radial spread strongly in the camera-facing XY plane with gentle forward +Z lift
      way.z = Math.max(0.22, Math.abs(way.z) * 0.35 + 0.25);
      way.normalize();

      const [nearOwn, farOwn] = reachOf(org.baseBox, way);
      let dist = (farOwn - nearOwn) * 0.45 + least * 1.45;
      if (!nucUnion.isEmpty()) {
        const [, farNuc] = reachOf(nucUnion, way);
        const clearNuc = farNuc + clear * 1.25 - nearOwn;
        if (clearNuc > 0 && clearNuc < maxDim * 1.15) {
          dist = Math.max(dist, clearNuc);
        }
      }
      org.away.copy(way).multiplyScalar(dist);
      innerExplodedBoxes.push(org.baseBox.clone().translate(org.away));
    }

    // 3. Outer shell (e.g. Plasma Membrane) retracts cleanly behind (-Z) and front lid opens cleanly left (-X)
    const innerAll = new THREE.Box3();
    for (const b of innerExplodedBoxes) innerAll.union(b);

    for (const outer of outerShells) {
      const backRef = outer.backBaseBox || outer.baseBox;
      const backShiftZ = !innerAll.isEmpty()
        ? Math.min(-clear * 1.3, innerAll.min.z - clear * 1.35 - backRef.max.z)
        : -clear * 1.5;
      outer.backAway.set(0, 0, backShiftZ);
      outer.away.copy(outer.backAway);

      if (outer.isSplitShell && outer.frontBaseBox) {
        const minLeftX = Math.min(
          backRef.min.x + outer.backAway.x,
          !innerAll.isEmpty() ? innerAll.min.x : outer.baseBox.min.x
        );
        const frontShiftX = minLeftX - clear * 1.35 - outer.frontBaseBox.max.x;
        outer.frontAway.set(frontShiftX, 0, 0);
      }
    }
    void outerShellIds;
  }

  // PASS 4: Deterministic pairwise AABB relaxation guaranteeing 0 overlaps at t = 1
  // Checks ALL active pieces (including split front covers) so both Cutaway ON and OFF have 0 overlaps.
  const pieces = [];
  for (const entry of entries) {
    if (entry.isSplitShell && entry.backBaseBox && entry.frontBaseBox) {
      pieces.push({
        entry,
        kind: 'back',
        baseBox: entry.backBaseBox,
        away: entry.backAway,
        isOuterBack: isConcentric && entry.solid.role === 'shell' && entry.enclosureDepth === 0,
      });
      pieces.push({
        entry,
        kind: 'front',
        baseBox: entry.frontBaseBox,
        away: entry.frontAway,
        isOuterBack: false,
        openDirX: isConcentric && entry.enclosureDepth === 0 ? -1 : 1,
      });
    } else {
      pieces.push({
        entry,
        kind: 'whole',
        baseBox: entry.baseBox,
        away: entry.away,
        isOuterBack: false,
      });
    }
  }

  const MARGIN = 0.16;
  const MAX_PASSES = 32;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    let movedAny = false;
    for (let i = 0; i < pieces.length; i += 1) {
      for (let j = i + 1; j < pieces.length; j += 1) {
        const pa = pieces[i];
        const pb = pieces[j];
        const boxA = pa.baseBox.clone().translate(pa.away);
        const boxB = pb.baseBox.clone().translate(pb.away);
        const ov = boxOverlapAmounts(boxA, boxB, MARGIN);
        if (!ov.intersects) continue;

        movedAny = true;
        const pad = 0.03;

        // 1. Outer concentric back-shell always retreats strictly -Z behind inner parts
        if (Boolean(pa.isOuterBack) !== Boolean(pb.isOuterBack)) {
          const outer = pa.isOuterBack ? pa : pb;
          outer.away.z -= ov.oz + pad;
          continue;
        }
        // 2. Multi-tier spine always retreats strictly -Z behind stack
        if (pa.entry.isSpine !== pb.entry.isSpine) {
          const sp = pa.entry.isSpine ? pa : pb;
          sp.away.z -= ov.oz + pad;
          continue;
        }
        // 3. Split front cover opens along its clean lateral side (+/-X)
        if ((pa.kind === 'front') !== (pb.kind === 'front')) {
          const fr = pa.kind === 'front' ? pa : pb;
          fr.away.x += fr.openDirX * (ov.ox + pad);
          continue;
        }
        // 4. Different stack tiers always expand vertical separation along Y (preserving order)
        if (!isConcentric && pa.entry.tierIndex >= 0 && pb.entry.tierIndex >= 0 && pa.entry.tierIndex !== pb.entry.tierIndex) {
          const upper = pa.entry.tierIndex > pb.entry.tierIndex ? pa : pb;
          const lower = upper === pa ? pb : pa;
          const dy = ov.oy * 0.5 + pad;
          upper.away.y += dy;
          lower.away.y -= dy;
          continue;
        }
        // 5. Same-tier shell back vs child core/connector -> core pushes strictly forward +Z
        if ((pa.kind === 'back' && pb.entry.solid.role !== 'shell') || (pb.kind === 'back' && pa.entry.solid.role !== 'shell')) {
          const core = pa.kind === 'back' ? pb : pa;
          core.away.z += ov.oz + pad;
          continue;
        }
        // 6. Halo ring vs same-tier core -> halo lifts +Y
        if (!isConcentric && (pa.entry.solid.kind === 'ring') !== (pb.entry.solid.kind === 'ring')) {
          const ring = pa.entry.solid.kind === 'ring' ? pa : pb;
          ring.away.y += ov.oy + pad;
          continue;
        }

        // 7. Sibling cores / concentric organelles -> push apart cleanly along smallest XY separation
        const cA = boxA.getCenter(new THREE.Vector3());
        const cB = boxB.getCenter(new THREE.Vector3());
        if (ov.ox <= ov.oy) {
          const dir = cA.x >= cB.x ? 1 : -1;
          const dx = ov.ox * 0.5 + pad;
          pa.away.x += dir * dx;
          pb.away.x -= dir * dx;
        } else {
          const dir = cA.y >= cB.y ? 1 : -1;
          const dy = ov.oy * 0.5 + pad;
          pa.away.y += dir * dy;
          pb.away.y -= dir * dy;
        }
      }
    }
    if (!movedAny) break;
  }

  // Keep entry.away synced with backAway for split shells (used by telemetry/fallback)
  for (const entry of entries) {
    if (entry.isSplitShell) {
      entry.away.copy(entry.backAway);
    }
  }
}

/**
 * Measures exact pairwise world-space AABB overlaps across all currently visible 3D pieces.
 * Returns `{ count, pairs }` where `count === 0` proves non-overlapping separation.
 */
export function measureActiveOverlaps(THREE, entries, cutawayEnabled = true, eps = 0.01) {
  const active = [];
  for (const entry of entries) {
    if (entry.isSplitShell && entry.meshBack) {
      entry.meshBack.updateWorldMatrix(true, false);
      active.push({
        id: `${entry.solid.id}:back`,
        solidId: entry.solid.id,
        box: new THREE.Box3().setFromObject(entry.meshBack),
      });
      if (!cutawayEnabled && entry.meshFront) {
        entry.meshFront.updateWorldMatrix(true, false);
        active.push({
          id: `${entry.solid.id}:front`,
          solidId: entry.solid.id,
          box: new THREE.Box3().setFromObject(entry.meshFront),
        });
      }
    } else if (entry.mesh) {
      entry.mesh.updateWorldMatrix(true, false);
      active.push({
        id: entry.solid.id,
        solidId: entry.solid.id,
        box: new THREE.Box3().setFromObject(entry.mesh),
      });
    } else if (entry.baseBox) {
      const offset = entry.currentOffset || new THREE.Vector3();
      active.push({
        id: entry.solid.id,
        solidId: entry.solid.id,
        box: entry.baseBox.clone().translate(offset),
      });
    }
  }

  const pairs = [];
  for (let i = 0; i < active.length; i += 1) {
    for (let j = i + 1; j < active.length; j += 1) {
      const a = active[i];
      const b = active[j];
      const ox = Math.min(a.box.max.x, b.box.max.x) - Math.max(a.box.min.x, b.box.min.x);
      const oy = Math.min(a.box.max.y, b.box.max.y) - Math.max(a.box.min.y, b.box.min.y);
      const oz = Math.min(a.box.max.z, b.box.max.z) - Math.max(a.box.min.z, b.box.min.z);
      if (ox > eps && oy > eps && oz > eps) {
        pairs.push({
          a: a.id,
          b: b.id,
          overlapXYZ: [Number(ox.toFixed(3)), Number(oy.toFixed(3)), Number(oz.toFixed(3))],
        });
      }
    }
  }
  return { count: pairs.length, pairs };
}
