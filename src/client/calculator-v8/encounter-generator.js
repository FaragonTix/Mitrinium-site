import { V15_DIFFICULTY_PRESETS } from "./difficulty-presets-v15.js";
import { finalizeGeneratedNpc } from "./generated-npc-invariants.js";

export const DIFFICULTY_PRESETS = Object.freeze(Object.fromEntries(
  Object.entries(V15_DIFFICULTY_PRESETS).map(([key, preset]) => [key, Object.freeze({
    label: preset.label,
    winRange: preset.party_win_probability,
    koRange: preset.mean_pc_ko_fraction,
  })]),
));

export const ARCHETYPE_TUNING_CONFIG = Object.freeze({
  lambda: 0.015,
  damageSteps: ["d4", "d4+1", "d6", "d6+1", "d8", "d8+1", "d10", "d10+1"],
  weights: { body: 1, pool: 2, damage: 2, armor: 4, penetration: 5, pz: 8 },
  defaults: {
    body: { preferred: 3, hard: 10, min: 4, max: 60 },
    pool: { preferred: 1, hard: 3, min: 1, max: 8 },
    damage: { preferred: 1, hard: 3 },
    armor: { preferred: 1, hard: 2, min: 0, max: 8 },
    penetration: { preferred: 1, hard: 1, min: 0, max: 3 },
    pz: { preferred: 1, hard: 2, min: 3, max: 6 },
  },
});

export const DEFAULT_TUNING_POLICY = Object.freeze({
  tunable: Object.freeze({
    body: true,
    armor: true,
    pool: true,
    damage: true,
    penetration: true,
    pz: false,
    nerve: false,
  }),
});

export const GENERATOR_DEFAULTS = Object.freeze({
  topN: 5,
  beamWidth: 60,
  candidateLimit: 48,
  weights: { win: 1, ko: 1, rounds: 0, body: 0, deviation: ARCHETYPE_TUNING_CONFIG.lambda },
  tolerances: { probability: 0.01, rounds: 0.25, body: 0.02 },
});

const MAX_ACCEPTABLE_TARGET_ERROR = 0.35;
const MAX_PREDICTOR_EVALUATIONS = 2800;
const ADAPTIVE_TUNING_ITERATIONS = 6;
const ADAPTIVE_TUNING_BEAM = 2;

const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value)));
const array = (value) => Array.isArray(value) ? value : [];
const clone = (value) => value == null ? value : JSON.parse(JSON.stringify(value));
const tagsOf = (entry) => new Set([entry.role, entry.archetype, ...array(entry.tags)].filter(Boolean));
export const finiteMin = (value) => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
export const finiteMax = (value) => value == null || value === "" ? Infinity : Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : Infinity;

export function averageDamage(expression) {
  const match = String(expression || "d6").replace(/\s+/g, "").match(/^(\d*)d(\d+)([+-]\d+)?$/i);
  if (!match) return Math.max(0, Number(expression) || 0);
  return (Number(match[1] || 1) * (Number(match[2]) + 1)) / 2 + Number(match[3] || 0);
}

// Приблизительный справочный индекс одного NPC. Он не зависит от партии,
// не моделирует расход Нерва и никогда не используется как prediction,
// additive encounter score или hidden generator constraint.
export function individualBs(profile) {
  const body = Math.max(1, Number(profile.body) || 1);
  const armor = Math.max(0, Number(profile.armor) || 0);
  const pz = Math.max(2, Number(profile.pz) || 2);
  const pool = Math.max(1, Number(profile.pool) || 1);
  const expl = Math.max(0, Number(profile.expl) || 0);
  const penetration = Math.max(0, Number(profile.penetration) || 0);
  const durability = body * (1 + armor * 0.22) * (1 + (pz - 2) * 0.09);
  const pressure = (pool + expl * 0.55) * (averageDamage(profile.damage) + penetration * 1.5);
  return Math.max(20, Math.round(Math.sqrt(durability * pressure) * 24));
}

export function normalizeTuningPolicy(input = {}) {
  const requested = input?.tunable && typeof input.tunable === "object" ? input.tunable : {};
  const tunable = Object.fromEntries(Object.entries(DEFAULT_TUNING_POLICY.tunable).map(([key, fallback]) => [
    key,
    key === "nerve" ? false : key === "pz" ? requested.pz === true : requested[key] === undefined ? fallback : requested[key] === true,
  ]));
  return { ...clone(input), tunable };
}

export function makeLibraryEntry(input, index = 0) {
  const sourceProfile = { ...(input.profile || input) };
  const sourceIdeal = { ...(input.idealProfile || sourceProfile) };
  const archetype = String(input.archetype || sourceProfile.archetype || "standard");
  const role = String(input.role || input.tagKey || archetype);
  const usage = input.usage === "archetype" ? "archetype" : "exact";
  const type = input.typeKey || input.creatureType || input.hardIdentity?.type;
  if (usage === "archetype") {
    sourceProfile.damage = generatedDamage(sourceProfile.damage);
    sourceIdeal.damage = generatedDamage(sourceIdeal.damage);
  }
  const profile = usage === "archetype" ? finalizeGeneratedNpc(sourceProfile, type) : sourceProfile;
  const idealProfile = usage === "archetype" ? finalizeGeneratedNpc(sourceIdeal, type) : sourceIdeal;
  const id = String(input.id || `npc-${index}`);
  return {
    ...input,
    id,
    baseId: String(input.baseId || id),
    name: String(input.name || `NPC ${index + 1}`),
    profile,
    idealProfile,
    archetype,
    role,
    usage,
    hardIdentity: input.hardIdentity ? clone(input.hardIdentity) : {
      name: String(input.name || `NPC ${index + 1}`),
      type: input.typeKey || input.chassis || "unknown",
      attacks: clone(array(input.attacks)),
      reactions: clone(array(input.reactions)),
    },
    tags: [...new Set([role, archetype, ...array(input.tags)].filter(Boolean))],
    tuningPolicy: normalizeTuningPolicy(input.tuningPolicy),
    bs: individualBs(profile),
    deviation: Math.max(0, Number(input.deviation) || 0),
    tuningDiff: array(input.tuningDiff),
  };
}

function damageIndex(value) {
  const index = ARCHETYPE_TUNING_CONFIG.damageSteps.indexOf(String(value || "d6"));
  return index < 0 ? ARCHETYPE_TUNING_CONFIG.damageSteps.indexOf("d6") : index;
}

function generatedDamage(value) {
  return ARCHETYPE_TUNING_CONFIG.damageSteps.includes(String(value)) ? String(value) : ARCHETYPE_TUNING_CONFIG.damageSteps.at(-1);
}

function tuningLimit(input, key) {
  return { ...ARCHETYPE_TUNING_CONFIG.defaults[key], ...(input.tuningLimits?.[key] || {}) };
}

function tuneNumber(value, delta, limit, phase) {
  const span = phase === "preferred" ? limit.preferred : limit.hard;
  const boundedDelta = Array.isArray(span) ? delta : clamp(delta, -(Number(span) || 0), Number(span) || 0);
  const hardRange = Array.isArray(limit.hard) ? limit.hard : [limit.min, limit.max];
  return clamp(Math.round((Number(value) || 0) + boundedDelta), Number(hardRange[0]), Number(hardRange[1]));
}

function resolvedArchetypeVariant(entry, changes, phase) {
  const ideal = entry.idealProfile;
  const profile = { ...ideal };
  for (const [key, delta] of Object.entries(changes)) {
    if (entry.tuningPolicy?.tunable?.[key] !== true) continue;
    const limit = tuningLimit(entry, key);
    if (key === "damage") {
      const span = phase === "preferred" ? limit.preferred : limit.hard;
      const boundedDelta = Array.isArray(span) ? delta : clamp(delta, -(Number(span) || 0), Number(span) || 0);
      const hardRange = Array.isArray(limit.hard) ? limit.hard.map(damageIndex) : [0, ARCHETYPE_TUNING_CONFIG.damageSteps.length - 1];
      profile.damage = ARCHETYPE_TUNING_CONFIG.damageSteps[clamp(damageIndex(ideal.damage) + boundedDelta, hardRange[0], hardRange[1])];
    } else if (ideal[key] !== undefined) {
      profile[key] = tuneNumber(ideal[key], delta, limit, phase);
    }
  }
  const finalizedProfile = finalizeGeneratedNpc(profile, entry.typeKey || entry.creatureType || entry.hardIdentity?.type);
  const tuningDiff = [];
  let deviation = 0;
  for (const key of ["body", "pool", "damage", "penetration", "armor", "pz"]) {
    if (entry.tuningPolicy?.tunable?.[key] !== true) continue;
    if (ideal[key] === undefined && finalizedProfile[key] === undefined) continue;
    const before = key === "damage" ? damageIndex(ideal[key]) : Number(ideal[key]) || 0;
    const after = key === "damage" ? damageIndex(finalizedProfile[key]) : Number(finalizedProfile[key]) || 0;
    const delta = Math.abs(after - before);
    if (!delta) continue;
    const hardLimit = tuningLimit(entry, key).hard;
    const hard = Math.max(1, Array.isArray(hardLimit) ? Math.abs((key === "damage" ? damageIndex(hardLimit[1]) - damageIndex(hardLimit[0]) : Number(hardLimit[1]) - Number(hardLimit[0]))) : Number(hardLimit) || 1);
    deviation += ARCHETYPE_TUNING_CONFIG.weights[key] * delta / hard;
    tuningDiff.push({ key, from: ideal[key], to: finalizedProfile[key] });
  }
  const suffix = tuningDiff.map((item) => `${item.key}:${item.to}`).join(",") || "ideal";
  return { ...entry, profile: finalizedProfile, bs: individualBs(finalizedProfile), deviation, tuningDiff, tuningPhase: phase, variantKey: `${entry.baseId}@${suffix}` };
}

export function archetypeVariants(rawEntry) {
  const entry = makeLibraryEntry(rawEntry);
  if (entry.usage !== "archetype") return [{ ...entry, variantKey: `${entry.baseId}@exact` }];
  // Defense and offense are intentionally independent. This lets the search
  // lower KO pressure while retaining encounter durability (and vice versa),
  // instead of moving both outcome axes in lockstep.
  const defenses = [
    { changes: {}, phase: "ideal" },
    { changes: { body: -3, armor: -1, pz: -1 }, phase: "preferred" },
    { changes: { body: 3, armor: 1, pz: 1 }, phase: "preferred" },
    { changes: { body: -10, armor: -2, pz: -2 }, phase: "hard" },
    { changes: { body: 10, armor: 2, pz: 2 }, phase: "hard" },
  ];
  const offenses = [
    { changes: {}, phase: "ideal" },
    { changes: { pool: -1, damage: -1, penetration: -1 }, phase: "preferred" },
    { changes: { pool: 1, damage: 1, penetration: 1 }, phase: "preferred" },
    { changes: { pool: -3, damage: -3, penetration: -1 }, phase: "hard" },
    { changes: { pool: 3, damage: 3, penetration: 1 }, phase: "hard" },
  ];
  const variants = defenses.flatMap((defense) => offenses.map((offense) => resolvedArchetypeVariant(
    entry,
    { ...defense.changes, ...offense.changes },
    defense.phase === "hard" || offense.phase === "hard" ? "hard" : defense.phase === "ideal" && offense.phase === "ideal" ? "ideal" : "preferred",
  )));
  return [...new Map(variants.map((variant) => [variant.variantKey, variant])).values()];
}

export function pregenDeviation(entries) {
  const tunable = array(entries).filter((entry) => entry.usage === "archetype");
  return tunable.length ? tunable.reduce((sum, entry) => sum + (Number(entry.deviation) || 0), 0) / tunable.length : 0;
}

export function seededRandom(seed = 1) {
  let state = (Number(seed) || 1) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function normalizedRange(target, fallback, bounds = [0, 1]) {
  if (Array.isArray(target)) {
    const min = clamp(target[0] ?? fallback[0], bounds[0], bounds[1]);
    const max = clamp(target[1] ?? fallback[1], bounds[0], bounds[1]);
    return min <= max ? [min, max] : [max, min];
  }
  if (!target || target.mode === "ignore") return null;
  if (target.mode === "exact") {
    const exact = clamp(target.exact ?? target.min ?? fallback[0], bounds[0], bounds[1]);
    return [exact, exact];
  }
  const min = clamp(target.min ?? fallback[0], bounds[0], bounds[1]);
  const max = clamp(target.max ?? fallback[1], bounds[0], bounds[1]);
  return min <= max ? [min, max] : [max, min];
}

export function presetTargets(key = "medium") {
  const preset = DIFFICULTY_PRESETS[key] || DIFFICULTY_PRESETS.medium;
  return {
    win: { mode: "range", min: preset.winRange[0], max: preset.winRange[1] },
    ko: { mode: "range", min: preset.koRange[0], max: preset.koRange[1] },
    rounds: { mode: "ignore" },
    body: { mode: "ignore" },
  };
}

export function normalizeGeneratorSettings(raw = {}) {
  const preset = DIFFICULTY_PRESETS[raw.difficulty] || DIFFICULTY_PRESETS.medium;
  const presetDefaults = presetTargets(raw.difficulty);
  const countMode = raw.count?.mode || "any";
  const countExact = clamp(raw.count?.exact ?? 3, 1, 12);
  let countMin = countMode === "exact" ? countExact : clamp(raw.count?.min ?? 1, 1, 12);
  let countMax = countMode === "exact" ? countExact : clamp(raw.count?.max ?? 6, 1, 12);
  if (countMin > countMax) [countMin, countMax] = [countMax, countMin];
  const targets = raw.targets || presetDefaults;
  return {
    mode: raw.mode || "quick",
    source: raw.mode === "manual" ? "manual" : "mixed",
    difficulty: raw.difficulty || "medium",
    targets: {
      win: normalizedRange(targets.win, preset.winRange),
      ko: normalizedRange(targets.ko, preset.koRange),
      rounds: null,
      body: null,
    },
    count: { mode: countMode, min: countMin, max: countMax },
    composition: raw.composition || "any",
    boss: { mode: raw.boss?.mode || "any", max: clamp(raw.boss?.max ?? 1, 0, 12) },
    duplicates: { mode: "allowed", max: 12 },
    heterogeneity: { mode: "any", extremeAllowed: true },
    bs: {
      min: finiteMin(null), max: finiteMax(null),
      strongestMin: finiteMin(null), strongestMax: finiteMax(null),
      weakestMin: finiteMin(null), weakestMax: finiteMax(null),
    },
    allowedTags: [],
    forbiddenTags: [],
    slots: array(raw.slots),
    weights: { ...GENERATOR_DEFAULTS.weights },
    seed: Number(raw.seed) || 1,
    topN: clamp(raw.topN ?? GENERATOR_DEFAULTS.topN, 1, 5),
    beamWidth: clamp(raw.beamWidth ?? GENERATOR_DEFAULTS.beamWidth, 8, 100),
    candidateLimit: clamp(raw.candidateLimit ?? GENERATOR_DEFAULTS.candidateLimit, 8, 60),
  };
}

export function distanceToRange(value, range) {
  if (!range) return 0;
  if (value < range[0]) return range[0] - value;
  if (value > range[1]) return value - range[1];
  return 0;
}

export function objectiveScore(prediction, settings) {
  const target = settings.targets;
  const weights = settings.weights;
  return weights.win * distanceToRange(prediction.party_win_probability, target.win)
    + weights.ko * distanceToRange(prediction.mean_pc_ko_fraction, target.ko);
}

function scoredObjective(prediction, settings, entries) {
  // This is deliberately lexicographic: every in-range result beats every
  // fallback. Diversity/deviation can only break ties inside the same class.
  const targetError = objectiveScore(prediction, settings);
  const deviationTie = Math.min(0.099999, (Number(settings.weights.deviation) || 0) * pregenDeviation(entries));
  return targetError === 0 ? deviationTie : 1 + targetError * 10 + deviationTie;
}

export function matchesDifficultyPreset(key, prediction) {
  const preset = DIFFICULTY_PRESETS[key];
  if (!preset) return false;
  const win = Number(prediction.party_win_probability);
  const ko = Number(prediction.mean_pc_ko_fraction);
  const winOk = win >= preset.winRange[0] && win <= preset.winRange[1];
  const koOk = ko >= preset.koRange[0] && ko <= preset.koRange[1];
  return winOk && koOk;
}

function canonicalIdentity(entries) {
  return entries.map((entry) => entry.variantKey || `${entry.baseId || entry.id}@exact`).sort().join("|");
}

function duplicateCounts(entries) {
  const counts = new Map();
  entries.forEach((entry) => counts.set(entry.baseId || entry.id, (counts.get(entry.baseId || entry.id) || 0) + 1));
  return counts;
}

function bossCount(entries) {
  return entries.filter((entry) => tagsOf(entry).has("boss")).length;
}

function matchesSlot(entry, slot = {}) {
  if (slot.npcId && entry.id !== slot.npcId) return false;
  if (slot.tag && !tagsOf(entry).has(slot.tag)) return false;
  if (Number.isFinite(Number(slot.bsMin)) && entry.bs < Number(slot.bsMin)) return false;
  if (Number.isFinite(Number(slot.bsMax)) && entry.bs > Number(slot.bsMax)) return false;
  return true;
}

function partialAllowed(entries, settings) {
  const bosses = bossCount(entries);
  if (settings.boss.mode === "forbidden" && bosses) return false;
  if (["exactly1", "required"].includes(settings.boss.mode) && bosses > 1) return false;
  if (settings.boss.mode === "maximum" && bosses > settings.boss.max) return false;
  const counts = duplicateCounts(entries);
  if (settings.duplicates.mode === "forbidden" && [...counts.values()].some((count) => count > 1)) return false;
  if (settings.duplicates.mode === "max" && [...counts.values()].some((count) => count > settings.duplicates.max)) return false;
  if (settings.duplicates.mode === "identical" && counts.size > 1) return false;
  return entries.every((entry, index) => !settings.slots[index] || matchesSlot(entry, settings.slots[index]));
}

function compositionAllowed(entries, composition) {
  const roles = entries.map((entry) => entry.archetype || entry.role);
  const bosses = entries.filter((entry) => tagsOf(entry).has("boss"));
  if (composition === "equal") return new Set(entries.map((entry) => entry.baseId || entry.id)).size === 1;
  if (composition === "few_strong") return entries.length <= 3;
  if (composition === "boss_minions") return bosses.length === 1 && entries.every((entry) => tagsOf(entry).has("boss") || tagsOf(entry).has("minion"));
  if (composition === "solo_boss") return entries.length === 1 && bosses.length === 1;
  if (composition === "swarm") return entries.length >= 4 && entries.every((entry) => tagsOf(entry).has("minion"));
  if (composition === "mixed") return new Set(roles).size >= 2;
  if (composition === "tank_glass") return roles.includes("tank") && roles.some((role) => ["striker", "shooter"].includes(role));
  return true;
}

function finalStructuralAllowed(entries, settings) {
  if (!partialAllowed(entries, settings)) return false;
  if (!compositionAllowed(entries, settings.composition)) return false;
  const bosses = bossCount(entries);
  return !["required", "exactly1"].includes(settings.boss.mode) || bosses === 1;
}

function structurallyCompletable(entries, candidates, desired, settings) {
  if (entries.length > desired || !partialAllowed(entries, settings)) return false;
  if (entries.length === desired) return finalStructuralAllowed(entries, settings);
  const remaining = desired - entries.length;
  const roles = new Set(entries.map((entry) => entry.archetype || entry.role));
  const bosses = bossCount(entries);
  const hasCandidate = (predicate) => candidates.some(predicate);
  if (["required", "exactly1"].includes(settings.boss.mode) && bosses === 0 && (!remaining || !hasCandidate((entry) => tagsOf(entry).has("boss")))) return false;
  if (settings.composition === "few_strong" && desired > 3) return false;
  if (settings.composition === "solo_boss" && desired !== 1) return false;
  if (settings.composition === "swarm" && (desired < 4 || entries.some((entry) => !tagsOf(entry).has("minion")))) return false;
  if (settings.composition === "boss_minions") {
    if (entries.some((entry) => !tagsOf(entry).has("boss") && !tagsOf(entry).has("minion")) || bosses > 1) return false;
    if (!bosses && !hasCandidate((entry) => tagsOf(entry).has("boss"))) return false;
  }
  if (settings.composition === "equal" && new Set(entries.map((entry) => entry.baseId || entry.id)).size > 1) return false;
  if (settings.composition === "mixed" && roles.size < 2 && remaining > 0 && !hasCandidate((entry) => !roles.has(entry.archetype || entry.role))) return false;
  if (settings.composition === "tank_glass") {
    const hasTank = roles.has("tank") || hasCandidate((entry) => (entry.archetype || entry.role) === "tank");
    const hasGlass = [...roles].some((role) => ["striker", "shooter"].includes(role)) || hasCandidate((entry) => ["striker", "shooter"].includes(entry.archetype || entry.role));
    if (!hasTank || !hasGlass) return false;
  }
  return true;
}

function targetStatus(value, range) {
  if (!range) return { ok: true, delta: 0, ignored: true };
  const delta = value < range[0] ? value - range[0] : value > range[1] ? value - range[1] : 0;
  return { ok: delta === 0, delta, ignored: false };
}

function presetTargetStatus(value, range, strictEdge) {
  const status = targetStatus(value, range);
  if (!range || !strictEdge) return status;
  if (strictEdge === "max" && value === range[1]) return { ok: false, delta: Number.EPSILON, ignored: false };
  if (strictEdge === "min" && value === range[0]) return { ok: false, delta: -Number.EPSILON, ignored: false };
  return status;
}

function structuralSignature(entries) {
  return entries.map((entry) => entry.baseId || entry.archetype || entry.role).sort().join("|");
}

function diverseBeam(nodes, limit) {
  const sorted = [...nodes].sort((a, b) => a.score - b.score || a.tie - b.tie);
  if (sorted.length <= limit) return sorted;
  const bestCount = Math.ceil(limit * 0.6);
  const selected = sorted.slice(0, bestCount);
  const selectedKeys = new Set(selected.map((node) => structuralSignature(node.entries)));
  const remainder = sorted.slice(bestCount).sort((a, b) => a.tie - b.tie || a.score - b.score);
  for (const node of remainder) {
    const signature = structuralSignature(node.entries);
    if (selectedKeys.has(signature)) continue;
    selected.push(node);
    selectedKeys.add(signature);
    if (selected.length >= limit) return selected;
  }
  for (const node of sorted) {
    if (selected.includes(node)) continue;
    selected.push(node);
    if (selected.length >= limit) break;
  }
  return selected;
}

function prepareLibrary(library, settings, random) {
  const eligible = library.map(makeLibraryEntry);
  const buckets = new Map();
  eligible.forEach((entry) => {
    const key = entry.archetype || entry.role || "other";
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push({ entry, order: random() });
  });
  // Keep all identities. Ordering remains deterministic for a seed and is
  // stratified by archetype, but no tuning/similarity score can remove a baseId.
  const groups = [...buckets.values()].map((items) => [...items].sort((a, b) => a.entry.deviation - b.entry.deviation || a.order - b.order));
  const selected = [];
  // Base identities are never subject to candidateLimit. The caller already
  // filtered the library by creature type/class; every remaining pregen must
  // reach the adaptive stage before any beam pruning happens.
  const baseLimit = eligible.length;
  for (let depth = 0; selected.length < baseLimit && groups.some((group) => group[depth]); depth += 1) {
    for (const group of groups) {
      if (group[depth]) selected.push(group[depth].entry);
      if (selected.length >= baseLimit) break;
    }
  }
  // Explicit slots are authoritative: a concrete preset must not disappear
  // merely because the general candidate sampler did not pick it.
  const selectedIds = new Set(selected.map((entry) => entry.id));
  for (const slot of settings.slots) {
    if (!slot?.npcId || selectedIds.has(slot.npcId)) continue;
    const required = eligible.find((entry) => entry.id === slot.npcId);
    if (required) {
      selected.push(required);
      selectedIds.add(required.id);
    }
  }
  // Composition search sees one preferred centre per identity. Numeric
  // variants are created only after a structurally diverse composition has
  // survived the beam, so a convenient stat profile cannot crowd out baseIds.
  const candidates = selected.map((entry) => entry.usage === "archetype"
    ? resolvedArchetypeVariant(entry, {}, "ideal")
    : { ...entry, variantKey: `${entry.baseId}@exact` });
  return { candidates, candidateVariants: candidates.length };
}

function outcomeTargetsUnrestricted(settings) {
  const coversUnit = (range) => range === null || range[0] <= 0 && range[1] >= 1;
  return coversUnit(settings.targets.win) && coversUnit(settings.targets.ko) && settings.targets.rounds === null && settings.targets.body === null;
}

function currentTuningDeltas(entry) {
  const ideal = entry.idealProfile || entry.profile;
  const profile = entry.profile || ideal;
  return {
    body: (Number(profile.body) || 0) - (Number(ideal.body) || 0),
    armor: (Number(profile.armor) || 0) - (Number(ideal.armor) || 0),
    pool: (Number(profile.pool) || 0) - (Number(ideal.pool) || 0),
    damage: damageIndex(profile.damage) - damageIndex(ideal.damage),
    penetration: (Number(profile.penetration) || 0) - (Number(ideal.penetration) || 0),
  };
}

function adaptiveNeighbours(entries) {
  const neighbours = [];
  const steps = {
    body: [-2, -1, 1, 2],
    armor: [-1, 1],
    pool: [-1, 1],
    damage: [-1, 1],
    penetration: [-1, 1],
  };
  entries.forEach((entry, index) => {
    if (entry.usage !== "archetype") return;
    const current = currentTuningDeltas(entry);
    for (const [key, deltas] of Object.entries(steps)) {
      if (entry.tuningPolicy?.tunable?.[key] !== true) continue;
      for (const delta of deltas) {
        const tuned = resolvedArchetypeVariant(entry, { ...current, [key]: current[key] + delta }, "hard");
        if (tuned.variantKey === entry.variantKey) continue;
        const next = [...entries];
        next[index] = tuned;
        neighbours.push(next);
      }
    }
  });
  return neighbours;
}

function adaptiveTuneNode(node, settings, evaluateEntries, random, { iterations = ADAPTIVE_TUNING_ITERATIONS, beamWidth = ADAPTIVE_TUNING_BEAM } = {}) {
  if (!node.evaluation) return node;
  let best = node;
  let beam = [node];
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const next = new Map();
    for (const source of beam) {
      for (const entries of adaptiveNeighbours(source.entries)) {
        const identity = canonicalIdentity(entries);
        if (next.has(identity)) continue;
        const evaluation = evaluateEntries(entries);
        if (!evaluation) continue;
        const score = scoredObjective(evaluation.prediction, settings, entries);
        // Each accepted local step must improve the requested outcomes (with
        // authored deviation acting only as the existing small tie-breaker).
        if (score >= source.score - 1e-12) continue;
        next.set(identity, { entries, evaluation, score, tie: random() });
      }
    }
    if (!next.size) break;
    beam = [...next.values()].sort((a, b) => a.score - b.score || a.tie - b.tie).slice(0, beamWidth);
    if (beam[0].score < best.score) best = beam[0];
  }
  return best;
}

function diverseFinalSeeds(nodes, limit) {
  const selected = [];
  const signatures = new Set();
  for (const node of nodes) {
    const signature = structuralSignature(node.entries);
    if (signatures.has(signature)) continue;
    selected.push(node);
    signatures.add(signature);
    if (selected.length >= limit) break;
  }
  return selected;
}

export function generateEncounterOptions({ library, locked = [], settings: rawSettings, evaluate }) {
  if (typeof evaluate !== "function") throw new TypeError("evaluate is required");
  const settings = normalizeGeneratorSettings(rawSettings);
  const random = seededRandom(settings.seed);
  const prepared = prepareLibrary(array(library), settings, random);
  let candidates = prepared.candidates;
  const lockedEntries = array(locked).map((entry, index) => makeLibraryEntry({ ...entry, usage: "exact" }, index));
  const diagnostics = [];
  const diagnosticCounts = {
    identityCandidates: new Set(candidates.map((entry) => entry.baseId || entry.id)).size,
    identityTuningAttempts: 0,
    candidateVariants: prepared.candidateVariants,
    structuralCandidates: 0,
    v15Evaluations: 0,
    finalAccepted: 0,
  };
  const result = (options) => ({ settings, options, diagnostics, diagnosticCounts, evaluatedCount: diagnosticCounts.v15Evaluations });
  if (!candidates.length && !lockedEntries.length) {
    diagnostics.push("Нет NPC выбранного типа или класса.");
    return result([]);
  }
  if (lockedEntries.length > settings.count.max) {
    diagnostics.push("Невозможно заданное количество: заблокированных NPC больше максимума.");
    return result([]);
  }
  const evaluated = new Map();
  const evaluateEntries = (entries) => {
    const key = canonicalIdentity(entries);
    if (!evaluated.has(key)) {
      if (evaluated.size >= MAX_PREDICTOR_EVALUATIONS) return null;
      evaluated.set(key, evaluate(entries.map((entry) => entry.profile)));
    }
    diagnosticCounts.v15Evaluations = evaluated.size;
    return evaluated.get(key);
  };
  const fastPath = outcomeTargetsUnrestricted(settings);
  if (!fastPath) {
    // Give every base identity a target-aware numeric attempt before the
    // composition beam is allowed to discard it. Two greedy steps keep this
    // coverage cheap enough for all 25 pregens of a selected creature type.
    candidates = candidates.map((candidate) => {
      const evaluation = evaluateEntries([candidate]);
      if (!evaluation) return candidate;
      diagnosticCounts.identityTuningAttempts += 1;
      return adaptiveTuneNode({
        entries: [candidate],
        evaluation,
        score: scoredObjective(evaluation.prediction, settings, [candidate]),
        tie: random(),
      }, settings, evaluateEntries, random, { iterations: 2, beamWidth: 1 }).entries[0];
    });
  }
  const finalNodes = [];
  for (let desired = Math.max(settings.count.min, lockedEntries.length); desired <= settings.count.max; desired += 1) {
    if (!structurallyCompletable(lockedEntries, candidates, desired, settings)) continue;
    const lockedEvaluation = !fastPath && lockedEntries.length ? evaluateEntries(lockedEntries) : null;
    let beam = [{ entries: [...lockedEntries], evaluation: lockedEvaluation, score: lockedEvaluation ? scoredObjective(lockedEvaluation.prediction, settings, lockedEntries) : pregenDeviation(lockedEntries), tie: random() }];
    while (beam.length && beam[0].entries.length < desired) {
      const next = new Map();
      for (const node of beam) for (const candidate of candidates) {
        const entries = [...node.entries, candidate];
        if (!structurallyCompletable(entries, candidates, desired, settings)) continue;
        const key = canonicalIdentity(entries);
        if (next.has(key)) continue;
        if (entries.length === desired) diagnosticCounts.structuralCandidates += 1;
        const evaluation = fastPath ? null : evaluateEntries(entries);
        if (!fastPath && !evaluation) continue;
        next.set(key, { entries, evaluation, score: evaluation ? scoredObjective(evaluation.prediction, settings, entries) : pregenDeviation(entries), tie: random() });
      }
      beam = diverseBeam([...next.values()], settings.beamWidth);
    }
    for (const node of beam) {
      if (!finalStructuralAllowed(node.entries, settings)) continue;
      if (node.entries.length === lockedEntries.length) diagnosticCounts.structuralCandidates += 1;
      finalNodes.push(node);
    }
  }
  finalNodes.sort((a, b) => a.score - b.score || canonicalIdentity(a.entries).localeCompare(canonicalIdentity(b.entries)));
  const seedLimit = Math.max(6, settings.topN * 2);
  const tunedNodes = fastPath
    ? diverseFinalSeeds(finalNodes, seedLimit)
    : diverseFinalSeeds(finalNodes, seedLimit).map((node) => adaptiveTuneNode(node, settings, evaluateEntries, random));
  tunedNodes.sort((a, b) => a.score - b.score || canonicalIdentity(a.entries).localeCompare(canonicalIdentity(b.entries)));
  diagnosticCounts.finalAccepted = tunedNodes.length;
  const options = [];
  const identities = new Set(), signatures = new Map();
  for (const node of tunedNodes) {
    const identity = canonicalIdentity(node.entries), signature = structuralSignature(node.entries);
    if (identities.has(identity)) continue;
    const signatureUses = signatures.get(signature) || 0;
    if (signatureUses >= 1) continue;
    const evaluation = node.evaluation || evaluateEntries(node.entries);
    if (!evaluation) continue;
    const targetError = objectiveScore(evaluation.prediction, settings);
    if (!fastPath && targetError > MAX_ACCEPTABLE_TARGET_ERROR) continue;
    const option = {
      entries: node.entries,
      evaluation,
      score: scoredObjective(evaluation.prediction, settings, node.entries),
      targetError,
      pregenDeviation: pregenDeviation(node.entries),
      identity,
      signature,
      status: {
        win: presetTargetStatus(evaluation.prediction.party_win_probability, settings.targets.win),
        ko: presetTargetStatus(evaluation.prediction.mean_pc_ko_fraction, settings.targets.ko),
        rounds: targetStatus(evaluation.prediction.mean_rounds, settings.targets.rounds),
        body: targetStatus(evaluation.prediction.mean_party_body_loss_fraction, settings.targets.body),
      },
    };
    identities.add(identity);
    signatures.set(signature, signatureUses + 1);
    options.push(option);
    if (options.length >= settings.topN) break;
  }
  if (!options.length) {
    const bossesAvailable = candidates.some((entry) => tagsOf(entry).has("boss")) || lockedEntries.some((entry) => tagsOf(entry).has("boss"));
    if (finalNodes.length && !fastPath) diagnostics.push("Не найден подходящий бой: даже после расширенного поиска отклонение от заданной сложности слишком велико.");
    else if (["required", "exactly1"].includes(settings.boss.mode) && !bossesAvailable) diagnostics.push("Не найден босс, хотя он обязателен.");
    else if (settings.composition !== "any") diagnostics.push("Невозможно выполнить выбранный состав при текущем количестве и банке NPC.");
    else diagnostics.push("Невозможно сформировать бой заданного размера.");
  } else if (options[0].targetError > 1e-9) diagnostics.push("Точного совпадения с целевыми исходами не найдено; показаны ближайшие структурно допустимые варианты.");
  return result(options);
}

export function marginalNpcImpact(entries, index, evaluate) {
  const normalized = entries.map(makeLibraryEntry);
  const withEnemy = evaluate(normalized.map((entry) => entry.profile)).prediction;
  const withoutEnemy = evaluate(normalized.filter((_, itemIndex) => itemIndex !== index).map((entry) => entry.profile)).prediction;
  return {
    win: withEnemy.party_win_probability - withoutEnemy.party_win_probability,
    ko: withEnemy.mean_pc_ko_fraction - withoutEnemy.mean_pc_ko_fraction,
    withEnemy,
    withoutEnemy,
  };
}

export function replaceGeneratedSlot({ entries, index, library, settings, evaluate }) {
  const current = array(entries).map(makeLibraryEntry);
  const target = current[index];
  if (!target || target.locked || target.source === "locked") {
    return { option: null, diagnostics: ["Заблокированный слот нельзя заменить."] };
  }
  const normalized = normalizeGeneratorSettings({ ...settings, count: { mode: "exact", exact: current.length }, topN: 1 });
  const random = seededRandom((Number(normalized.seed) || 1) + 1);
  const alternatives = array(library)
    .map(makeLibraryEntry)
    .filter((entry) => String(entry.baseId || entry.id) !== String(target.baseId || target.id));
  const identityCandidates = new Set(alternatives.map((entry) => entry.baseId || entry.id)).size;
  const evaluated = new Map();
  const evaluateEntries = (candidateEntries) => {
    const key = canonicalIdentity(candidateEntries);
    if (!evaluated.has(key)) {
      if (evaluated.size >= MAX_PREDICTOR_EVALUATIONS) return null;
      evaluated.set(key, evaluate(candidateEntries.map((entry) => entry.profile)));
    }
    return evaluated.get(key);
  };
  // First evaluate every alternative once, with every other slot frozen.
  // Only after all baseIds were represented do we spend the remaining budget
  // on target-aware local tuning for each replacement identity.
  const seeds = [];
  for (const candidate of alternatives) {
    const candidateEntries = current.map((entry, itemIndex) => itemIndex === index
      ? candidate
      : { ...entry, usage: "exact", source: "locked" });
    if (!finalStructuralAllowed(candidateEntries, { ...normalized, slots: [] })) continue;
    const evaluation = evaluateEntries(candidateEntries);
    if (!evaluation) break;
    seeds.push({
      entries: candidateEntries,
      evaluation,
      score: scoredObjective(evaluation.prediction, normalized, candidateEntries),
      tie: random(),
    });
  }
  const pool = [];
  for (const seed of seeds) {
    const tuned = adaptiveTuneNode(seed, normalized, evaluateEntries, random, { iterations: ADAPTIVE_TUNING_ITERATIONS, beamWidth: 1 });
    const targetError = objectiveScore(tuned.evaluation.prediction, normalized);
    if (targetError > MAX_ACCEPTABLE_TARGET_ERROR) continue;
    pool.push({
      entries: tuned.entries,
      evaluation: tuned.evaluation,
      score: tuned.score,
      targetError,
      pregenDeviation: pregenDeviation(tuned.entries),
      identity: canonicalIdentity(tuned.entries),
      signature: structuralSignature(tuned.entries),
      status: {
        win: presetTargetStatus(tuned.evaluation.prediction.party_win_probability, normalized.targets.win),
        ko: presetTargetStatus(tuned.evaluation.prediction.mean_pc_ko_fraction, normalized.targets.ko),
        rounds: targetStatus(tuned.evaluation.prediction.mean_rounds, normalized.targets.rounds),
        body: targetStatus(tuned.evaluation.prediction.mean_party_body_loss_fraction, normalized.targets.body),
      },
    });
  }
  const diagnosticCounts = { identityCandidates, identityTuningAttempts: seeds.length, v15Evaluations: evaluated.size, validReplacements: pool.length };
  if (!pool.length) return { option: null, diagnostics: ["Замена для выбранного слота не найдена в допустимом диапазоне сложности."], diagnosticCounts };
  pool.sort((a, b) => a.signature.localeCompare(b.signature));
  const selected = pool[Math.floor(random() * pool.length)];
  return {
    option: selected,
    diagnostics: selected.targetError > 0 ? ["Точного совпадения не найдено; выбрана допустимая ближайшая замена."] : [],
    diagnosticCounts,
  };
}
