import { db, auth, FieldValue, requireAdmin, fail, sendError, num, round2 } from "./_lib.js";

const ts = (v) => v?.toMillis?.() || null;
const clean = (s, n = 200) => String(s ?? "").trim().slice(0, n);

export default async function handler(req, res) {
  try {
    if (req.method !== "POST") throw fail(405, "POST only");
    await requireAdmin(req);
    const b = req.body || {};

    switch (b.action) {
      // ড্যাশবোর্ড: পেন্ডিং উইথড্র, রিভিউ, টাস্ক, অফারওয়াল
      case "list": {
        const [wd, rv, tasks, cfg] = await Promise.all([
          db.collection("withdrawals").where("status", "==", "pending").limit(100).get(),
          db.collection("txns").where("status", "==", "review").limit(100).get(),
          db.collection("tasks").limit(200).get(),
          db.doc("config/offerwalls").get(),
        ]);
        return res.json({
          withdrawals: wd.docs.map((d) => ({ id: d.id, ...d.data(), at: ts(d.data().at) })),
          reviews: rv.docs.map((d) => ({ id: d.id, ...d.data(), at: ts(d.data().at) })),
          tasks: tasks.docs.map((d) => ({ id: d.id, ...d.data(), at: ts(d.data().at) })),
          offerwalls: cfg.exists ? cfg.data().list || [] : [],
        });
      }

      // উইথড্র পেমেন্ট দেওয়া হয়ে গেছে
      case "payWithdrawal": {
        const ref = db.doc(`withdrawals/${clean(b.id)}`);
        await db.runTransaction(async (t) => {
          const s = await t.get(ref);
          if (!s.exists || s.data().status !== "pending") throw fail(400, "পেন্ডিং নয়");
          t.update(ref, { status: "paid", trxId: clean(b.trxId, 40), paidAt: FieldValue.serverTimestamp() });
        });
        return res.json({ ok: true });
      }

      // উইথড্র বাতিল, টাকা ফেরত
      case "rejectWithdrawal": {
        const ref = db.doc(`withdrawals/${clean(b.id)}`);
        await db.runTransaction(async (t) => {
          const s = await t.get(ref);
          if (!s.exists || s.data().status !== "pending") throw fail(400, "পেন্ডিং নয়");
          t.update(ref, { status: "rejected", reason: clean(b.reason), paidAt: FieldValue.serverTimestamp() });
          t.set(db.doc(`users/${s.data().uid}`), { balance: FieldValue.increment(s.data().amount), lastWithdrawAt: FieldValue.delete() }, { merge: true });
        });
        return res.json({ ok: true });
      }

      // বড় ক্রেডিট রিভিউ: অনুমোদন বা বাতিল
      case "approveReview":
      case "rejectReview": {
        const ref = db.doc(`txns/${clean(b.id, 120)}`);
        await db.runTransaction(async (t) => {
          const s = await t.get(ref);
          if (!s.exists || s.data().status !== "review") throw fail(400, "রিভিউতে নেই");
          if (b.action === "approveReview") {
            t.update(ref, { status: "credited" });
            t.set(
              db.doc(`users/${s.data().uid}`),
              { balance: FieldValue.increment(s.data().bdt), lifetime: FieldValue.increment(s.data().bdt) },
              { merge: true }
            );
          } else {
            t.update(ref, { status: "rejected" });
          }
        });
        return res.json({ ok: true });
      }

      // নতুন কাজ যোগ (ইউআরএলে {uid} বসাবেন)
      case "addTask": {
        const url = clean(b.url, 600);
        if (!/^https:\/\//.test(url)) throw fail(400, "লিংক https দিয়ে শুরু হতে হবে");
        const title = clean(b.title, 80);
        if (!title) throw fail(400, "নাম দিন");
        const ref = await db.collection("tasks").add({
          title,
          note: clean(b.note, 200),
          network: clean(b.network, 30),
          reward: round2(num(b.reward)), // ইউজারকে দেখানোর আনুমানিক টাকা
          url,
          active: true,
          at: FieldValue.serverTimestamp(),
        });
        return res.json({ ok: true, id: ref.id });
      }

      case "toggleTask":
        await db.doc(`tasks/${clean(b.id)}`).update({ active: !!b.active });
        return res.json({ ok: true });

      case "delTask":
        await db.doc(`tasks/${clean(b.id)}`).delete();
        return res.json({ ok: true });

      // অফারওয়াল লিংক সেট (প্রতিটিতে {uid} থাকবে)
      case "setOfferwalls": {
        const list = (Array.isArray(b.list) ? b.list : []).slice(0, 20).map((o) => ({
          name: clean(o.name, 40),
          url: clean(o.url, 600),
        }));
        for (const o of list) {
          if (!o.name || !/^https:\/\/.+\{uid\}/.test(o.url)) throw fail(400, `"${o.name}" এর লিংকে https ও {uid} লাগবে`);
        }
        await db.doc("config/offerwalls").set({ list });
        return res.json({ ok: true });
      }

      // ইউজার দেখা/ব্লক
      case "userInfo": {
        const uid = clean(b.uid, 128);
        const [u, tx, wd] = await Promise.all([
          db.doc(`users/${uid}`).get(),
          db.collection("txns").where("uid", "==", uid).limit(30).get(),
          db.collection("withdrawals").where("uid", "==", uid).limit(30).get(),
        ]);
        let email = null;
        try { email = (await auth.getUser(uid)).email || null; } catch {}
        return res.json({
          user: u.exists ? u.data() : null,
          email,
          txns: tx.docs.map((d) => ({ id: d.id, ...d.data(), at: ts(d.data().at) })),
          withdrawals: wd.docs.map((d) => ({ id: d.id, ...d.data(), at: ts(d.data().at) })),
        });
      }

      case "ban": {
        const uid = clean(b.uid, 128);
        await db.doc(`users/${uid}`).set({ banned: !!b.banned }, { merge: true });
        return res.json({ ok: true });
      }

      default:
        throw fail(400, "unknown action");
    }
  } catch (e) {
    sendError(res, e);
  }
}
