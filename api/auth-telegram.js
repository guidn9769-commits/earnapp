import crypto from "crypto";
import { auth, db, FieldValue, fail, sendError } from "./_lib.js";

// Telegram Mini App initData যাচাই করে Firebase custom token দেয়।
// যাচাই ছাড়া অন্যের Telegram ID নকল করা সম্ভব, তাই এটি বাধ্যতামূলক।
export default async function handler(req, res) {
  try {
    if (req.method !== "POST") throw fail(405, "POST only");
    const BOT = process.env.TELEGRAM_BOT_TOKEN;
    if (!BOT) throw fail(500, "bot token missing");

    const initData = String(req.body?.initData || "");
    if (!initData) throw fail(400, "no initData");

    const params = new URLSearchParams(initData);
    const hash = params.get("hash");
    params.delete("hash");
    if (!hash) throw fail(400, "no hash");

    const dataCheck = [...params.entries()]
      .map(([k, v]) => `${k}=${v}`)
      .sort()
      .join("\n");
    const secret = crypto.createHmac("sha256", "WebAppData").update(BOT).digest();
    const calc = crypto.createHmac("sha256", secret).update(dataCheck).digest("hex");

    const a = Buffer.from(calc, "hex");
    const b = Buffer.from(hash, "hex");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw fail(401, "invalid telegram data");

    const age = Math.floor(Date.now() / 1000) - Number(params.get("auth_date") || 0);
    if (age > 86400) throw fail(401, "session expired, reopen the app");

    const user = JSON.parse(params.get("user") || "{}");
    if (!user.id) throw fail(400, "no user");

    const uid = `tg${user.id}`;
    const name = [user.first_name, user.last_name].filter(Boolean).join(" ") || `tg${user.id}`;

    await db.doc(`users/${uid}`).set(
      { name, telegramId: user.id, lastLogin: FieldValue.serverTimestamp() },
      { merge: true }
    );

    const token = await auth.createCustomToken(uid, { telegram: true });
    res.json({ token });
  } catch (e) {
    sendError(res, e);
  }
}
