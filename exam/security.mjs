const te = new TextEncoder(), td = new TextDecoder();
const hex = (bytes) => Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, "0")).join("");
const fromHex = (h) => new Uint8Array(h.match(/.{1,2}/g).map((b) => parseInt(b, 16)));

export async function sha256(str) {
  return hex(await crypto.subtle.digest("SHA-256", te.encode(String(str))));
}

async function getAesKey(secretSeed) {
  const keyMaterial = await crypto.subtle.digest("SHA-256", te.encode(secretSeed || "ExamDesk-Default-AES-256-Key-2026"));
  return crypto.subtle.importKey("raw", keyMaterial, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptQuestions(qs, secretSeed) {
  const key = await getAesKey(secretSeed);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = te.encode(JSON.stringify(qs));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain);
  return "ENC:" + hex(iv) + ":" + hex(cipher);
}

export async function decryptQuestions(stored, secretSeed) {
  if (!stored || !stored.startsWith("ENC:")) return JSON.parse(stored || "[]");
  const [, ivHex, cipherHex] = stored.split(":");
  const key = await getAesKey(secretSeed);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromHex(ivHex) }, key, fromHex(cipherHex));
  return JSON.parse(td.decode(plain));
}

export async function computeGradeSeal(examId, studentId, marks, submittedAt, secretSeed) {
  return sha256(`SEAL|${examId}|${studentId}|${marks ?? "NULL"}|${submittedAt ?? "NULL"}|${secretSeed || "ExamDesk-Seal"}`);
}

export async function computeAuditHash(prevHash, actor, event, subject, at) {
  return sha256(`AUDIT|${prevHash || "GENESIS"}|${actor || ""}|${event || ""}|${subject || ""}|${at}`);
}

const sqliPatterns = [
  /('\s*OR\s*'1'\s*=\s*'1)/i,
  /(--|;|\/\*|\*\/|xp_|UNION\s+SELECT|DROP\s+TABLE|OR\s+1\s*=\s*1)/i,
];
const xssPatterns = [
  /<script\b[^>]*>/i,
  /on\w+\s*=\s*["']?/i,
  /javascript:/i,
];

export function detectAttack(input) {
  if (typeof input !== "string") return null;
  for (const rx of sqliPatterns) if (rx.test(input)) return "SQLi_ATTEMPT";
  for (const rx of xssPatterns) if (rx.test(input)) return "XSS_ATTEMPT";
  return null;
}

export function sanitizeText(input) {
  if (typeof input !== "string") return "";
  return input.replace(/<[^>]*>/g, "").trim();
}
