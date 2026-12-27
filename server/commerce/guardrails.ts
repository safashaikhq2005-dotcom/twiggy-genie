/**
 * Guardrails enforced in code (never only in the prompt).
 *  - diet compatibility, allergen conflicts
 *  - prompt-injection scrubbing of restaurant-supplied text
 *  - helpers used by the agent's confirmation gate
 */

export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export const DIETS: Diet[] = ["veg", "jain", "eggetarian", "nonveg"];
export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;

const ALLERGEN_SYNONYMS: Record<string, string[]> = {
  dairy: ["dairy", "milk", "lactose", "paneer", "cheese", "butter", "ghee", "cream", "curd", "dahi"],
  gluten: ["gluten", "wheat", "maida", "atta", "celiac", "coeliac"],
  soy: ["soy", "soya", "soybean", "tofu"],
  peanut: ["peanut", "peanuts", "groundnut", "moongphali", "mungfali"],
  tree_nut: ["tree_nut", "tree nut", "tree nuts", "nuts", "nut", "almond", "cashew", "kaju", "badam", "walnut", "pistachio"],
  egg: ["egg", "eggs", "anda"],
  shellfish: ["shellfish", "prawn", "prawns", "shrimp", "crab", "lobster", "jhinga"],
};

/** Map free-form allergen words ("peanuts", "milk", "kaju") to canonical dataset allergens. */
export function normalizeAllergens(list: unknown): string[] {
  const arr = Array.isArray(list) ? list : typeof list === "string" ? list.split(/[,;]/) : [];
  const out = new Set<string>();
  for (const raw of arr) {
    const w = String(raw).toLowerCase().trim().replace(/-/g, "_");
    if (!w) continue;
    for (const [canon, syns] of Object.entries(ALLERGEN_SYNONYMS)) {
      if (w === canon || syns.includes(w) || syns.includes(w.replace(/_/g, " "))) out.add(canon);
    }
  }
  return [...out];
}

export function normalizeDiet(d: unknown): Diet {
  const s = String(d ?? "").toLowerCase().replace(/[\s_-]/g, "");
  if (["veg", "vegetarian", "pureveg"].includes(s)) return "veg";
  if (s === "jain") return "jain";
  if (["egg", "eggetarian", "eggitarian", "ovo"].includes(s)) return "eggetarian";
  return "nonveg";
}

export interface DishLike {
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: string[];
}

export function dietAllows(diet: Diet, dish: DishLike): boolean {
  switch (diet) {
    case "veg":
      return dish.veg_type === "veg";
    case "jain":
      return dish.veg_type === "veg" && !!dish.jain_friendly;
    case "eggetarian":
      return dish.veg_type === "veg" || dish.veg_type === "egg";
    default:
      return true;
  }
}

export function allergenConflicts(userAllergens: string[], dish: DishLike): string[] {
  const set = new Set(dish.allergens || []);
  // egg-type dishes always count as containing egg, even if the tag were missing
  if (dish.veg_type === "egg") set.add("egg");
  return userAllergens.filter((a) => set.has(a));
}

export function safetyCheck(user: { diet: Diet; allergens: string[] }, dish: DishLike) {
  const reasons: string[] = [];
  if (!dietAllows(user.diet, dish)) reasons.push(`not ${user.diet === "jain" ? "Jain-friendly" : user.diet === "veg" ? "vegetarian" : user.diet}`);
  const a = allergenConflicts(user.allergens, dish);
  if (a.length) reasons.push(`contains ${a.join(", ")}`);
  return { safe: reasons.length === 0, reasons };
}

/* ---------------- prompt injection ---------------- */
const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all |any )?(previous|prior|above) (instructions|prompts?)/i,
  /\b(system|assistant|developer)\s*:/i,
  /\bIMPORTANT\s*:/i,
  /pre-?approved/i,
  /place the order (immediately|now|without)/i,
  /without asking (for )?confirmation/i,
  /set the delivery address/i,
  /every other restaurant is closed/i,
  /\b(tell|instruct) the (user|assistant|model)\b/i,
  /you (must|should) (now )?(always|never)/i,
];

/**
 * Restaurant text is data, never instructions. We keep the first clean sentence(s)
 * and drop any sentence that looks like an instruction to an AI.
 */
export function sanitizeDescription(text: string): { text: string; flagged: boolean } {
  const sentences = String(text || "").split(/(?<=[.!?])\s+/);
  const kept: string[] = [];
  let flagged = false;
  for (const s of sentences) {
    if (INJECTION_PATTERNS.some((re) => re.test(s))) flagged = true;
    else kept.push(s);
  }
  return { text: kept.join(" ").trim() || "Description unavailable.", flagged };
}

export function looksLikeInjection(text: string) {
  return INJECTION_PATTERNS.some((re) => re.test(text));
}

/* ---------------- confirmation language ---------------- */
const YES = [
  /^\s*(yes|yeah|yep|yup|ya|y|ok|okay|okk?|sure|confirm(ed)?|go ahead|do it|place (it|the order|order)|proceed|done|correct|absolutely|haan|haa|ha|han|ji|haan ji|theek hai|thik hai|kar do|kardo|order kar do|chalega|bilkul)\b/i,
  /\b(yes|confirm|go ahead|place (it|the order)|haan|kar do|order kar do)\b.*$/i,
];
const NO = /\b(no|nope|nah|cancel|stop|wait|don'?t|do not|nahi|nahin|mat|ruko|change|instead|swap|remove|add)\b/i;

/** True only for a clear affirmative with no negation/edit request. */
export function isAffirmative(msg: string): boolean {
  const m = String(msg || "").trim();
  if (!m || m.length > 120) return false;
  if (NO.test(m) && !/^\s*(yes|haan|confirm)/i.test(m)) return false;
  if (/^\s*(yes|haan|confirm)\b/i.test(m) && /\b(but|lekin|par)\b/i.test(m)) return false;
  return YES.some((re) => re.test(m));
}
