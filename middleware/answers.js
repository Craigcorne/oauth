// Your saved answers. Edit freely: add entries, change keywords, rewrite replies.
// - keywords: whole words or phrases (lowercase, no punctuation). "m-pesa" is matched as "m pesa".
// - The entry with the MOST matching keywords wins; on a tie, the one higher in the list wins.
// - Keep replies under ~300 characters so they stay cheap SMS.
// - Anything in [EDIT: ...] is a placeholder you must replace (a warning is logged at startup).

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
      "We're open  Mon-Sat 10am-7pm. Orders on the website are accepted 24/7.",
  },
  {
    name: "location",
    keywords: [
      "where",
      "where are you",
      "location",
      "located",
      "address",
      "directions",
      "mko",
      "iko",
      "mko wapi",
      "mnapatikana wapi",
    ],
    answer:
      "You are welcome! You can find us at Hison Plaza, biashara street 2nd floor shop 203We're open  Mon-Sat 10am-7pm. Orders on the website are accepted 24/7. Map: https://maps.app.goo.gl/DXPNDgJoRXwkwc6F8",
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
      "We deliver across Kenya, or you can pick up in-store for free. Delivery cost is shown at checkout. Express delivery available in nairobi within the hour. Typical delivery time: 1-3 days Nairobi, 3-5 days elsewhere.",
  },
  {
    name: "payment",
    keywords: [
      "nalipa wapi",
      "payment",
      "mpesa",
      "m pesa",
      "cod",
      "cash on delivery",
      "credit",
      "lipa",
      "malipo",
    ],
    answer:
      "We accept M-Pesa, cash on delivery, and store credit. You choose at checkout" +
      (SITE ? ": " + SITE : "."),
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
      "Returns policy, e.g. Returns/exchanges within 7 days with the tag attached. For help with a return call " +
      SUPPORT +
      ".",
  },
  // {
  //   name: "sizes",
  //   keywords: ["size", "sizes", "sizing", "fit", "saizi"],
  //   answer:
  //     "Each product page has a size guide" +
  //     (SITE ? " at " + SITE : "") +
  //     ". Not sure? Call " +
  //     SUPPORT +
  //     " and we'll help you pick.",
  // },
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
      "Sign in on our website for exclusive deals and loyalty points" +
      (SITE ? ": " + SITE : "") +
      ".",
  },
  {
    name: "contact",
    keywords: [
      "contact",
      "call",
      "phone",
      "whatsapp",
      "human",
      "agent",
      "speak",
      "help",
      "support",
      "msaada",
      "mnaweza kunisaidia",
    ],
    answer:
      "Call or WhatsApp us on " + SUPPORT + " and a team member will help you.",
  },
  {
    name: "thanks",
    keywords: ["thanks", "thank you", "asante", "shukran", "sawa"],
    answer: "You're welcome! Anything else, just text us.",
  },
  {
    // Keep greeting last so specific questions win ties
    name: "greeting",
    keywords: [
      "hi",
      "hello",
      "hey",
      "habari",
      "mambo",
      "jambo",
      "sasa",
      "good morning",
      "good afternoon",
      "good evening",
    ],
    answer: "Hi! Welcome to ninetyone.How can i help you today.",
  },
];

const normalize = (s) =>
  " " +
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim() +
  " ";

/** Returns the best saved answer for a message, or null if nothing matches. */
function matchAnswer(text) {
  const t = normalize(text);
  let best = null;
  let bestScore = 0;

  for (const entry of answers) {
    const score = entry.keywords.filter((k) => {
      const kw = k.toLowerCase();
      // Short keywords ("hi", "open") must match a whole word.
      // Longer ones also match variants: "discount" matches "discounts", "deliver" matches "delivery".
      return kw.length >= 5 ? t.includes(` ${kw}`) : t.includes(` ${kw} `);
    }).length;
    if (score > bestScore) {
      best = entry;
      bestScore = score;
    }
  }
  return best ? best.answer : null;
}

module.exports = { answers, matchAnswer, SUPPORT };
