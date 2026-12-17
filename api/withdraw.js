import { db, auth, FieldValue, requireUser, fail, sendError, round2, num } from "./_lib.js";

const MIN_WITHDRAW = num(process.env.MIN_WITHDRAW, 50);
const MIN_ACCOUNT_AGE_HOURS = num(process.env.MIN_ACCOUNT_AGE_HOURS, 24);
const COOLDOWN_HOURS = num(process.env.WITHDRAW_COOLDOWN_HOURS, 24);

export default async function handler(req, res) {
  try {
    if (req.method !== "POST") throw fail(405, "POST only");
    const { uid } = await requireUser(req);

    const method = String(req.body?.method || "");
    const number = String(req.body?.number || "").trim();
    if (!["bkash", "nagad"].includes(method)) throw fail(400, "বিকাশ বা নগদ বেছে নিন");
    if (!/^01[3-9]\d{8}$/.test(number)) throw fail(400, "সঠিক ১১ ডিজিটের নম্বর দিন");

    // নতুন অ্যাকাউন্ট থেকে সাথে সাথে উইথড্র নয়
    const rec = await auth.getUser(uid);
    const ageH = (Date.now() - new Date(rec.metadata.creationTime).getTime()) / 36e5;
    if (ageH < MIN_ACCOUNT_AGE_HOURS) throw fail(400, "নতুন অ্যাকাউন্ট, ২৪ ঘণ্টা পরে চেষ্টা করুন");

    const userRef = db.doc(`users/${uid}`);
    const numRef = db.doc(`numbers/${method}_${number}`); // একটি নম্বর = একটি অ্যাকাউন্ট
    const wdRef = db.collection("withdrawals").doc();
    const pendingQ = db.collection("withdrawals").where("uid", "==", uid).where("status", "==", "pending").limit(1);

    await db.runTransaction(async (t) => {
      const [u, n, pend] = await Promise.all([t.get(userRef), t.get(numRef), t.get(pendingQ)]);
      const d = u.data() || {};

      if (d.banned) throw fail(403, "অ্যাকাউন্ট ব্লক করা");
      if (!pend.empty) throw fail(400, "আগের রিকোয়েস্ট এখনো পেন্ডিং");
      if (n.exists && n.data().uid !== uid) throw fail(400, "এই নম্বর অন্য অ্যাকাউন্টে ব্যবহৃত");

      const last = d.lastWithdrawAt?.toMillis?.() || 0;
      if (Date.now() - last < COOLDOWN_HOURS * 36e5) throw fail(400, "২৪ ঘণ্টায় একবার উইথড্র করা যায়");

      const bal = round2(d.balance || 0);
      if (bal < MIN_WITHDRAW) throw fail(400, `ন্যূনতম ${MIN_WITHDRAW} টাকা লাগবে`);

      t.set(numRef, { uid }, { merge: true });
      t.set(userRef, { balance: FieldValue.increment(-bal), lastWithdrawAt: FieldValue.serverTimestamp() }, { merge: true });
      t.set(wdRef, { uid, amount: bal, method, number, status: "pending", at: FieldValue.serverTimestamp() });
    });

    res.json({ ok: true });
  } catch (e) {
    sendError(res, e);
  }
}
