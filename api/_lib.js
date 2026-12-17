import admin from "firebase-admin";

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_KEY)),
  });
}

export const db = admin.firestore();
export const auth = admin.auth();
export const FieldValue = admin.firestore.FieldValue;

export function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

export function sendError(res, e) {
  const status = Number.isInteger(e.status) ? e.status : 500;
  res.status(status).json({ error: status === 500 ? "server error" : e.message });
}

export function clientIp(req) {
  const xff = (req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return xff || req.socket?.remoteAddress || "";
}

// লগইন করা ইউজার যাচাই (Firebase ID token)
export async function requireUser(req) {
  const token = (req.headers.authorization || "").replace("Bearer ", "").trim();
  if (!token) throw fail(401, "আগে লগইন করুন");
  try {
    return await auth.verifyIdToken(token);
  } catch {
    throw fail(401, "লগইন মেয়াদ শেষ, আবার লগইন করুন");
  }
}

// অ্যাডমিন যাচাই: শুধু ADMIN_EMAILS-এ দেওয়া ভেরিফায়েড Google ইমেইল
export async function requireAdmin(req) {
  const dec = await requireUser(req);
  const list = (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!dec.email || !dec.email_verified || !list.includes(dec.email.toLowerCase())) {
    throw fail(403, "আপনি অ্যাডমিন নন");
  }
  return dec;
}

export const num = (v, d = 0) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : d;
};

export const round2 = (n) => Math.round(n * 100) / 100;
