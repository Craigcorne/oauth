// Detects greetings and builds a warm welcome based on Nairobi time.
const STORE = process.env.STORE_NAME || "Ninety One";

const GREETING =
  /\b(hi+|hey+|hello+|hallo|good (morning|afternoon|evening)|how are you|habari|hujambo|mambo|niaje|sasa|vipi|sema|salamu)\b/;
const FILLER =
  /\b(hi+|hey+|hello+|hallo|good|morning|afternoon|evening|there|how|are|you|doing|habari|hujambo|mambo|niaje|sasa|vipi|sema|salamu|yako|zenu|za|ya|asubuhi|mchana|jioni|sir|madam|boss|guys)\b/g;
const SWAHILI =
  /\b(habari|hujambo|mambo|niaje|sasa|vipi|sema|salamu|nataka|naomba|wapi|ngapi|mnayo|mko|bei|oda|agizo|asante)\b/;

const clean = (t) =>
  String(t)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// "hi", "niaje", "good morning, how are you" (no actual question)
const isGreetingOnly = (text) => {
  const t = clean(text);
  return GREETING.test(t) && !t.replace(FILLER, "").trim();
};

function greet(text, name, date = new Date()) {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      hourCycle: "h23",
      timeZone: "Africa/Nairobi",
    }).format(date),
  );
  const part = hour < 12 ? 0 : hour < 17 ? 1 : 2;
  const first = String(name || "")
    .trim()
    .split(/\s+/)[0]
    .replace(/[^\p{L}'-]/gu, "");
  const who = first ? ` ${first}` : "";

  if (SWAHILI.test(clean(text))) {
    const hello = ["Habari ya asubuhi", "Habari ya mchana", "Habari ya jioni"];
    return `${hello[part]}${who}! 😊 Karibu ${STORE}.`;
  }
  const hello = ["Good morning", "Good afternoon", "Good evening"];
  return `${hello[part]}${who}! 😊 Welcome to ${STORE}.`;
}

const askHow = (text) =>
  SWAHILI.test(clean(text))
    ? "Nikusaidie aje leo? Uliza kuhusu bidhaa, delivery, malipo ama oda yako."
    : "How can I help you today? Ask me about our products, delivery, payment or your order.";

module.exports = { isGreetingOnly, greet, askHow };
