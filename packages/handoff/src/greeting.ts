/** Words that open a conversation without asking for anything. Unknown words count as a request, so a goal is never missed for a greeting. */
const GREETINGS = new Set(
  `hi hii hiya hello hey heya hallo hullo howdy yo sup greetings welcome good morning afternoon evening day night
  there everyone everybody all team folks mate buddy friend again claude codex gemini antigravity grok cloaky assistant agent code
  how are you doing is it going things whats what up whatsup today thanks thank thx ty please ok okay cool nice great
  hola buenas buenos dias días tardes noches que qué tal bonjour bonsoir salut ça ca va coucou ciao salve buongiorno buonasera
  guten tag morgen abend moin servus grüß gruß gott hei hej hejsan hoi goedemorgen olá ola oi bom dia boa tarde noite
  cześć czesc ahoj szia merhaba selam salam namaste xin chào chao privet привет здравствуйте добрый день
  你好 您好 嗨 哈喽 早上好 こんにちは こんばんは おはよう もしもし 안녕 안녕하세요 مرحبا السلام عليكم سلام नमस्ते שלום`.split(/\s+/),
);

/** Whole messages that only check whether anyone is there. */
const CHECKS = new Set(["test", "testing", "ping", "are you there", "you there", "anyone there", "can you hear me", "can you help me", "can you help", "i need help", "i need your help", "help", "help me", "i have a question", "quick question"]);

/** Words that only point at a file sent with the message. */
const POINTERS = new Set("see look at check here heres is are this these the a an my our it attached attaching attachment attachments file files image images screenshot screenshots picture pictures photo pdf document doc for reference context fyi and".split(" "));

const FILE_NAME = /(?:^|\s)\S+\.(?:png|jpe?g|gif|webp|heic|svg|pdf|txt|md|csv|log|json|docx?|xlsx?)(?=\s|$)/giu;

/** True when a message asks for nothing yet: it greets, or it only brings a file. */
export function onlyGreets(text: string, hasFiles = false): boolean {
  const withoutFiles = text.replace(/\[(?:attached|attachment|image|file|screenshot)[^\]]*\]/giu, " ");
  const bringsFile = hasFiles || withoutFiles !== text;
  const words = (bringsFile ? withoutFiles.replace(FILE_NAME, " ") : withoutFiles)
    .toLowerCase()
    .normalize("NFC")
    .replace(/['’]/gu, "")
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
  if (words.length === 0) return true;
  const known = (word: string) => GREETINGS.has(word) || (bringsFile && POINTERS.has(word));
  const asked = words.findIndex((word) => !known(word));
  return asked < 0 || CHECKS.has(words.slice(asked).join(" ")) || CHECKS.has(words.join(" "));
}
