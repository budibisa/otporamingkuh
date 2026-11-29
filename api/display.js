// Vercel serverless function for the backdrop screen (/display).
// Panitia taps a guest on /kehadiran → POST {action:"show", name} → that guest is
// marked as arrived (check-in) and becomes the "current" spotlight on /display.
// GET returns the spotlight + arrived list in one Redis call (the screen polls it).
// Storage: the same Upstash Redis used by api/rsvp.js.

const GUESTS = [
  ["Robertus Indra", "Penanggung Jawab"],
  ["Anggo Marantika", "Kepala Sekolah"],
  ["Lukas Evan Kurniawan", "Wakil Kepala Sekolah 1"],
  ["Widhy Kusumaramdhani", "Wakil Kepala Sekolah 2"],
  ["Nurul Qomar S.Pd", "Coach"],
  ["Alfian Fauzi", "Acara"],
  ["Ninik Winarsih", "Sponsorship"],
  ["Laura Silviana", "Sponsorship"],
  ["Marcellino Hanarko", "Desain dan Media"],
  ["Ageng Satrio Prabowo", "Desain dan Media"],
  ["Dhaniswara Pradana", "Dokumentasi"],
  ["Darmawan Trihatmojo", "Dokumentasi"],
  ["Alfian Hidayat", "Ranger Longrun"],
  ["Faried Annas Affandi", "Ranger Longrun"],
  ["Grace Anita", "Ranger Longrun"],
  ["Taufik Suryanto", "Ranger Longrun"],
  ["Budi Nurahman", "Ranger Speed Session"],
  ["Ari Iskandar", "Ranger Speed Session"],
  ["Nesia Puspita Lisnaningrum", "Ranger Speed Session"],
  ["Angger Satya", "Ranger Strength Training"],
  ["Akhmad Syaifuddin", "Ranger Strength Training"],
];

// OTP participants (graduates) — shown on /display and /kehadiran, not part of the RSVP list.
const PESERTA = [
  "Ilham Saputra", "Agung Santoso", "Ramadhan Agung Haryawan", "Dwiky Bayu Septiawan",
  "Feli Meilina Wibowo", "Husna Arif Wardaty", "Budi Santosa", "Putu Ayu Sintha Pradnya Sari",
  "Fera Ayu Krisnawati", "Mo'amer Kohsad", "Kurnia Setyawan", "Catharina Dwi Susilowati",
  "Oryska Hetriana Dikentyas", "Nathaysia Iziyuli Ardiana", "Maulina Indah Sari", "Sisca Hapsari Susanti",
  "Rindu Alam Rinjani", "Febriana Dwi Hartanti", "Winarni", "Cahya Wulandari",
  "Galih Nur Purwaningtias", "Aqida Shohiha",
].map(n => [n, "Peserta OTP"]);
const ALL = GUESTS.concat(PESERTA);

const KEY = "otp-ora-mingkuh-2026:display";
const CUR = "__current";
const norm = s => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();
const byName = new Map(ALL.map(([n, r]) => [norm(n), { name: n, role: r }]));

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

async function redis(cmd) {
  const r = await fetch(URL_, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
  });
  if (!r.ok) throw new Error(`redis ${r.status}`);
  return (await r.json()).result;
}

async function state() {
  const flat = (await redis(["HGETALL", KEY])) || [];
  let current = null;
  const arrived = [];
  for (let i = 0; i < flat.length; i += 2) {
    let v; try { v = JSON.parse(flat[i + 1]); } catch { continue; }
    if (flat[i] === CUR) { current = v; continue; }
    const g = byName.get(norm(flat[i]));
    if (g) arrived.push({ name: g.name, role: g.role, at: v.at || 0 });
  }
  arrived.sort((a, b) => a.at - b.at);
  return { ok: true, current, arrived, total: ALL.length, participants: PESERTA.map(([name, role]) => ({ name, role })) };
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "method_not_allowed" });
  }
  if (!URL_ || !TOKEN) return res.status(503).json({ ok: false, error: "storage_not_configured" });
  try {
    if (req.method === "POST") {
      let body = req.body;
      if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
      const action = body && body.action;
      if (action === "clear") {
        await redis(["HDEL", KEY, CUR]);
      } else if (action === "arrive") {
        // mark several people as arrived at once, without a spotlight on the screen
        const list = Array.isArray(body.names) ? body.names : [];
        const gs = list.map(n => byName.get(norm(n)));
        if (!gs.length || gs.some(g => !g)) return res.status(400).json({ ok: false, error: "unknown_guest" });
        const now = Date.now();
        for (const g of gs) await redis(["HSETNX", KEY, g.name, JSON.stringify({ at: now })]);
      } else if (action === "show" || action === "uncheck") {
        const g = byName.get(norm(body.name));
        if (!g) return res.status(400).json({ ok: false, error: "unknown_guest" });
        if (action === "show") {
          const now = Date.now();
          await redis(["HSETNX", KEY, g.name, JSON.stringify({ at: now })]);
          await redis(["HSET", KEY, CUR, JSON.stringify({ name: g.name, role: g.role, at: now })]);
        } else {
          await redis(["HDEL", KEY, g.name]);
          const cur = await redis(["HGET", KEY, CUR]);
          try { if (cur && JSON.parse(cur).name === g.name) await redis(["HDEL", KEY, CUR]); } catch { /* ignore */ }
        }
      } else {
        return res.status(400).json({ ok: false, error: "bad_action" });
      }
    }
    return res.status(200).json(await state());
  } catch (e) {
    return res.status(502).json({ ok: false, error: "storage_error" });
  }
};
