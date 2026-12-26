// Your saved answers. Edit freely: add entries, change keywords, rewrite replies.
// - keywords: whole words or phrases (lowercase, no punctuation). "m-pesa" is matched as "m pesa".
// - Up to two topics are answered per message, strongest match first.
// - generic: used only when no specific topic matched.
// - maxWords: used only for short messages ("thanks", "help").
// - Keep replies under ~300 characters.
// - Greeting-only messages are handled in greeting.js.

const SUPPORT = process.env.STORE_PHONE || "0112866754";
const SITE = (process.env.SITE_URL || "www.ninetyone.co.ke").replace(/\/$/, "");

const answers = [
  {
    name: "hours",
    keywords: [
      "hours",
      "opening hours",
      "open",
      "closing time",
      "closed",
      "mnafungua",
      "mnafunga",
      "working hours",
      "saa ngapi",
      "saa ngapi mnafungua",
    ],
    answer:
      "We're open Mon-Sat, 10am-7pm. You can order on our website any time, day or night.",
  },
  {
    name: "location",
    // Not "mko"/"iko" alone: "mko na jeans?" is a product question
    keywords: [
      "where",
      "where are you",
      "location",
      "located",
      "address",
      "directions",
      "mko wapi",
      "iko wapi",
      "mnapatikana wapi",
    ],
    answer:
      "Karibu! Find us at Hison Plaza, Biashara Street, 2nd floor, shop 203. " +
      "We're open Mon-Sat 10am-7pm. Map: https://maps.app.goo.gl/DXPNDgJoRXwkwc6F8",
  },
  {
    name: "delivery",
    keywords: [
      "delivery",
      "deliver",
      "shipping",
      "ship",
      "pickup",
      "pick up",
      "collect",
      "kuletewa",
      "usafirishaji",
      "mnadeliver",
      "mna deliver",
    ],
    answer:
      "Yes, we deliver across Kenya, or you can pick up in-store for free. Delivery cost is shown at checkout. " +
      "Express delivery within the hour is available in Nairobi. Typical time: 1-3 days Nairobi, 3-5 days elsewhere.",
  },
  {
    name: "payment",
    keywords: [
      "nalipa wapi",
      "payment",
      "pay",
      "mpesa",
      "m pesa",
      "cod",
      "cash on delivery",
      "credit",
      "lipa",
      "malipo",
    ],
    answer:
      "You can pay by M-Pesa, cash on delivery or store credit. Just choose at checkout: " +
      SITE,
  },
  {
    name: "returns",
    keywords: [
      "return",
      "returns",
      "refund",
      "exchange",
      "wrong size",
      "faulty",
      "damaged",
      "rudisha",
    ],
    answer:
      "No worries, returns/exchanges are accepted within 7 days with the tag attached. For help call " +
      SUPPORT +
      ".",
  },
  {
    name: "ordering",
    keywords: [
      "how to order",
      "how do i order",
      "nawezaje order",
      "naorder aje",
    ],
    answer:
      "Ordering is easy: shop at " +
      SITE +
      " and check out. " +
      "You can also tell me what you're looking for, e.g. jeans.",
  },
  {
    name: "deals",
    keywords: [
      "discount",
      "promo",
      "promotion",
      "offer",
      "deal",
      "deals",
      "coupon",
      "code",
      "points",
      "loyalty",
      "punguzo",
    ],
    answer:
      "Sign in on our website for exclusive deals and loyalty points: " + SITE,
  },
  {
    name: "contact",
    generic: true,
    keywords: [
      "contact",
      "call",
      "phone",
      "whatsapp",
      "human",
      "agent",
      "speak",
      "support",
    ],
    answer:
      "Sure, call or WhatsApp us on " +
      SUPPORT +
      " and a team member will help you.",
  },
  {
    name: "help",
    generic: true,
    maxWords: 4,
    keywords: ["help", "msaada", "mnaweza kunisaidia"],
    answer:
      "Of course! Ask me about products, delivery, payment, returns or your order. To talk to a person, call " +
      SUPPORT +
      ".",
  },
  {
    name: "thanks",
    generic: true,
    maxWords: 4,
    keywords: ["thanks", "thank you", "asante", "shukran", "sawa"],
    answer: "You're most welcome! 😊 I'm here if you need anything else.",
  },
];

// ── Matching ────────────────────────────────────────────────────────────────
const stem = (w) =>
  w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;

// Accepted forms of a keyword word: itself + its stem + common suffixes
const variants = (w) => {
  const s = stem(w);
  return [w, s, s + "y", s + "ed", s + "ing", s + "es"];
};

// Real words that look like typos of a keyword
const NOT_TYPOS = new Set(["shopping", "closet"]);

// One wrong, missing, extra or swapped letter in a longer word ("delivary")
function isTypo(a, b) {
  if (a.length < 6 || b.length < 6 || a[0] !== b[0] || NOT_TYPOS.has(a))
    return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    a.slice(i + 1) === b.slice(i) ||
    a.slice(i) === b.slice(i + 1) ||
    (a[i] === b[i + 1] &&
      a[i + 1] === b[i] &&
      a.slice(i + 2) === b.slice(i + 2))
  );
}

/** Returns the saved answer(s) for a message, or null if nothing matches. */
function matchAnswer(text) {
  const toks = String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(stem);
  const has = (w) =>
    variants(w).some((v) => toks.includes(v)) || toks.some((t) => isTypo(t, w));

  let found = answers
    .map((entry) => ({
      entry,
      score: entry.keywords.filter((k) => k.split(" ").every(has)).length,
    }))
    .filter(
      ({ entry, score }) =>
        score && (!entry.maxWords || toks.length <= entry.maxWords),
    )
    .sort((a, b) => b.score - a.score)
    .map(({ entry }) => entry);

  const specific = found.filter((e) => !e.generic);
  if (specific.length) found = specific;
  // The location answer already includes opening hours
  if (found.some((e) => e.name === "location"))
    found = found.filter((e) => e.name !== "hours");

  return found.length
    ? found
        .slice(0, 2)
        .map((e) => e.answer)
        .join("\n\n")
    : null;
}

module.exports = { answers, matchAnswer, SUPPORT };
