import { db, auth, FieldValue, clientIp, num, round2 } from "./_lib.js";

/*
  নেটওয়ার্কের Postback URL এখানে আসে (GET)।
  ব্যালেন্স যোগ হওয়ার একমাত্র পথ এটি। ইউজার নিজে কখনো ব্যালেন্স বাড়াতে পারে না।

  প্রয়োজনীয় প্যারামিটার (নেটওয়ার্কের ম্যাক্রো দিয়ে বসান):
    uid     = ইউজারের আইডি
    txid    = ইউনিক ট্রানজেকশন আইডি
    payout  = আপনার আয় (USD)
    status  = 1 বা ফাঁকা = সফল, 2 = রিভার্সাল/চার্জব্যাক
    net     = নেটওয়ার্কের নাম (যেমন cpx, bitlabs)
    secret  = POSTBACK_SECRET
*/

const USD_TO_BDT = num(process.env.USD_TO_BDT, 120);
const USER_SHARE = num(process.env.USER_SHARE, 0.5); // ইউজার পাবে ৫০%
const MAX_AUTO_CREDIT = num(process.env.MAX_AUTO_CREDIT, 200); // এর বেশি হলে অ্যাডমিন রিভিউ

export default async function handler(req, res) {
  try {
    const q = req.query;

    // ১) গোপন কী মিলিয়ে দেখা
    if (!process.env.POSTBACK_SECRET || q.secret !== process.env.POSTBACK_SECRET) {
      return res.status(403).send("forbidden");
    }

    // ২) ঐচ্ছিক: নেটওয়ার্কের IP হোয়াইটলিস্ট (POSTBACK_IPS=1.2.3.4,5.6.7.8)
    const ips = (process.env.POSTBACK_IPS || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (ips.length && !ips.includes(clientIp(req))) return res.status(403).send("ip");

    const uid = String(q.uid || "");
    const txid = String(q.txid || "");
    const net = String(q.net || "net").replace(/[^a-z0-9_-]/gi, "").slice(0, 20) || "net";
    if (!uid || !txid || txid.includes("/") || uid.includes("/")) return res.status(400).send("bad");

    // ৩) ইউজার সত্যিই আছে কিনা
    try {
      await auth.getUser(uid);
    } catch {
      return res.status(404).send("no user");
    }

    const usdRaw = num(q.payout, 0);
    const isReversal = ["2", "reversed", "chargeback", "rejected"].includes(String(q.status || "").toLowerCase()) || usdRaw < 0;
    const usd = Math.abs(usdRaw);
    if (usd <= 0) return res.status(400).send("no payout");

    const bdt = round2(usd * USD_TO_BDT * USER_SHARE);
    const key = `${net}_${txid}`;
    const origRef = db.doc(`txns/${key}`);
    const revRef = db.doc(`txns/rev_${key}`);
    const ledgerRef = db.doc(`ledger/${isReversal ? "rev_" : ""}${key}`);
    const userRef = db.doc(`users/${uid}`);
    const now = FieldValue.serverTimestamp();

    await db.runTransaction(async (t) => {
      const [orig, rev, u] = await Promise.all([t.get(origRef), t.get(revRef), t.get(userRef)]);

      if (isReversal) {
        if (rev.exists) return; // একই রিভার্সাল দুইবার নয়
        const o = orig.exists ? orig.data() : null;
        t.set(revRef, { uid, net, type: "reversal", bdt: o ? o.bdt : bdt, status: "reversed", at: now });
        t.set(ledgerRef, { uid, net, usd, ip: clientIp(req), at: now });
        // শুধু যে টাকা সত্যিই যোগ হয়েছিল সেটাই কাটা হবে। ব্যালেন্স মাইনাসে গেলে উইথড্র বন্ধ।
        if (o && o.status === "credited") {
          t.update(origRef, { status: "reversed" });
          t.set(userRef, { balance: FieldValue.increment(-o.bdt) }, { merge: true });
        } else if (o && o.status === "review") {
          t.update(origRef, { status: "rejected" });
        }
        return;
      }

      if (orig.exists) return; // একই ট্রানজেকশন দুইবার নয়

      const banned = u.exists && u.data().banned === true;
      let status = "credited";
      if (rev.exists || banned) status = "rejected"; // রিভার্সাল আগে এসে গেলে বা ব্লকড ইউজার
      else if (bdt > MAX_AUTO_CREDIT) status = "review";

      t.set(origRef, { uid, net, type: "earn", bdt, status, at: now });
      t.set(ledgerRef, { uid, net, usd, ip: clientIp(req), at: now });
      if (status === "credited") {
        t.set(userRef, { balance: FieldValue.increment(bdt), lifetime: FieldValue.increment(bdt) }, { merge: true });
      }
    });

    res.status(200).send("1");
  } catch (e) {
    console.error(e);
    res.status(500).send("error");
  }
}
