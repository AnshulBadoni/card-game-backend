import {
  calculatePerformerStats,
  NASTY_CATEGORIES,
} from "../src/utils/statCalculator.js";

// Deterministic PRNG (Mulberry32) so validation is reproducible
function createRng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CUP_SIZES = ["AA", "A", "B", "C", "D", "DD", "E", "DDD", "F", "G"];
const TATTOO_VALS = ["Yes", "Left shoulder, lower back", "No", "None", null];
const PIERCING_VALS = ["Yes", "Navel, nose", "No", "None", null];

function main() {
  const rng = createRng(20261204);
  const count = 100;

  let sumFace = 0;
  let sumAss = 0;
  let sumBreasts = 0;
  let sumKink = 0;
  let sumNasty = 0;
  let sumPop = 0;
  let sumOvr = 0;

  let minOvr = 100;
  let maxOvr = 1;

  let missingMeasurements = 0;
  let missingCupSizes = 0;
  let missingRatings = 0;

  const rarityCounts: Record<string, number> = {
    Common: 0,
    Rare: 0,
    Epic: 0,
    Legendary: 0,
  };

  for (let i = 0; i < count; i++) {
    // ~22% missing rating; others 2.2 .. 5.0
    const hasRating = rng() > 0.22;
    const rating = hasRating ? Number((2.2 + rng() * 2.8).toFixed(2)) : null;
    if (!hasRating) missingRatings++;

    // ~30% missing measurements; others realistic waist (22..29) and hip (32..42)
    const hasMeasurements = rng() > 0.3;
    const waist = 22 + Math.floor(rng() * 8);
    const hip = waist + 7 + Math.floor(rng() * 10);
    const measurements = hasMeasurements ? `34C-${waist}-${hip}` : null;
    if (!hasMeasurements) missingMeasurements++;

    // ~25% missing cupSize
    const hasCup = rng() > 0.25;
    const cupSize = hasCup
      ? CUP_SIZES[Math.floor(rng() * CUP_SIZES.length)]
      : null;
    if (!hasCup) missingCupSizes++;

    const tattoos = TATTOO_VALS[Math.floor(rng() * TATTOO_VALS.length)];
    const piercings = PIERCING_VALS[Math.floor(rng() * PIERCING_VALS.length)];

    // Scene count: log-uniform 0 .. 1800 (with ~8% having 0 scenes)
    const totalScenes =
      rng() < 0.08 ? 0 : Math.floor(Math.exp(rng() * Math.log(1800)));

    // Scene corpus: realistic category presence based on scene count
    const sceneCorpus: string[] = [];
    if (totalScenes > 0) {
      for (const cat of NASTY_CATEGORIES) {
        const prob =
          cat.key === "watersports"
            ? 0.14
            : cat.key === "bukkake"
            ? 0.18
            : cat.key === "orgy"
            ? 0.38
            : cat.key === "gangbang"
            ? 0.25
            : cat.key === "bdsm"
            ? 0.45
            : 0.35;
        if (rng() < prob) {
          sceneCorpus.push(cat.keywords[0]);
        }
      }
    }

    const res = calculatePerformerStats({
      rating,
      measurements,
      cupSize,
      tattoos,
      piercings,
      totalScenes,
      sceneCorpus,
    });

    sumFace += res.attributes.face;
    sumAss += res.attributes.ass;
    sumBreasts += res.attributes.breasts;
    sumKink += res.attributes.kink;
    sumNasty += res.attributes.nasty;
    sumPop += res.attributes.pop;
    sumOvr += res.overall;

    if (res.overall < minOvr) minOvr = res.overall;
    if (res.overall > maxOvr) maxOvr = res.overall;
    rarityCounts[res.rarity] = (rarityCounts[res.rarity] ?? 0) + 1;
  }

  console.log("=== 100-Performer Validation Report ===");
  console.log(`Average FACE:    ${(sumFace / count).toFixed(2)}`);
  console.log(`Average ASS:     ${(sumAss / count).toFixed(2)}`);
  console.log(`Average BREASTS: ${(sumBreasts / count).toFixed(2)}`);
  console.log(`Average KINK:    ${(sumKink / count).toFixed(2)}`);
  console.log(`Average NASTY:   ${(sumNasty / count).toFixed(2)}`);
  console.log(`Average POP:     ${(sumPop / count).toFixed(2)}`);
  console.log(`Average OVR:     ${(sumOvr / count).toFixed(2)}`);
  console.log(`Min OVR:         ${minOvr}`);
  console.log(`Max OVR:         ${maxOvr}`);
  console.log("Rarity Distribution:");
  for (const r of ["Common", "Rare", "Epic", "Legendary"]) {
    const c = rarityCounts[r] ?? 0;
    console.log(`  ${r.padEnd(10)}: ${c} (${((c / count) * 100).toFixed(1)}%)`);
  }
  console.log("Missing Data Counts:");
  console.log(`  Missing measurements: ${missingMeasurements}`);
  console.log(`  Missing cup sizes:    ${missingCupSizes}`);
  console.log(`  Missing ratings:      ${missingRatings}`);
}

main();
