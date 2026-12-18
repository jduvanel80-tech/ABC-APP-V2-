// Comptage de répétitions et analyse à partir des repères MediaPipe (x, y normalisés, y vers le bas).
(function (G) {
  const I = { ls: 11, rs: 12, le: 13, re: 14, lw: 15, rw: 16, lh: 23, rh: 24, lk: 25, rk: 26, la: 27, ra: 28 };
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const ok = (p, v = 0.4) => p && (p.visibility ?? 1) >= v;
  // Angle en degrés en b, avec x corrigé du ratio d'image pour ne pas déformer.
  const angle = (a, b, c, asp) => {
    const v1 = [(a.x - b.x) * asp, a.y - b.y], v2 = [(c.x - b.x) * asp, c.y - b.y];
    const d = Math.hypot(...v1) * Math.hypot(...v2);
    return d ? Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / d))) * 180 / Math.PI : 180;
  };
  const tilt = (top, bottom, asp) => Math.abs(Math.atan2((top.x - bottom.x) * asp, bottom.y - top.y)) * 180 / Math.PI; // inclinaison du tronc / verticale
  const avg = a => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);

  // Lit une pose : renvoie null si le corps n'est pas assez visible.
  function read(lm, asp) {
    const g = k => lm[I[k]];
    if (![g("ls"), g("rs"), g("lh"), g("rh")].every(p => ok(p))) return null;
    const sh = mid(g("ls"), g("rs")), hip = mid(g("lh"), g("rh"));
    const torso = Math.hypot((sh.x - hip.x) * asp, sh.y - hip.y);
    if (torso < 0.06) return null;
    const hOf = (w, s) => (s.y - w.y) / torso;          // poignet au-dessus de l'épaule, en longueurs de tronc
    const hh = w => (hip.y - w.y) / torso;               // poignet au-dessus de la hanche
    const out = { sh, hip, torso, lean: tilt(sh, hip, asp), shAsym: Math.abs(g("ls").y - g("rs").y) / torso };
    out.hL = ok(g("lw")) ? hOf(g("lw"), g("ls")) : -9; out.hR = ok(g("rw")) ? hOf(g("rw"), g("rs")) : -9;
    out.eL = ok(g("le")) && ok(g("lw")) ? angle(g("ls"), g("le"), g("lw"), asp) : 0;
    out.eR = ok(g("re")) && ok(g("rw")) ? angle(g("rs"), g("re"), g("rw"), asp) : 0;
    out.wm = ok(g("lw")) && ok(g("rw")) ? hh(mid(g("lw"), g("rw"))) : ok(g("lw")) ? hh(g("lw")) : ok(g("rw")) ? hh(g("rw")) : -9;
    const kn = ok(g("lk")) && ok(g("rk")) ? mid(g("lk"), g("rk")) : null;
    out.hipAng = kn ? angle(sh, hip, kn, asp) : 180;
    out.kneeDrop = kn ? (kn.y - hip.y) / torso : 9;      // 0 = hanches au niveau des genoux
    return out;
  }

  // Compteur à deux seuils (hystérésis) : "haut" puis retour "bas" = 1 répétition.
  function makeCounter(mode) {
    const cfg = {
      press: { up: 0.85, down: 0.45, sig: p => Math.max(p.hL, p.hR), arm: p => (p.hL >= p.hR ? "L" : "R") },
      abc: { up: 0.85, down: 0.45, sig: p => Math.min(p.hL, p.hR), arm: () => "LR" },
      abc1: { up: 0.85, down: 0.45, sig: p => Math.max(p.hL, p.hR), arm: p => (p.hL >= p.hR ? "L" : "R") },
      swing: { up: 0.55, down: 0.15, sig: p => p.wm, arm: () => "LR" },
    }[mode];
    let state = "down", ema = null, cur = null, lastEnd = -9, t0 = null, minDrop = 9;
    const reps = [];
    return {
      reps,
      get value() { return ema; },
      update(t, p) {
        if (!p) return null;
        const raw = cfg.sig(p);
        if (raw < -5) return null;
        ema = ema == null ? raw : ema * 0.5 + raw * 0.5;
        minDrop = Math.min(minDrop, p.kneeDrop);
        if (state === "down" && ema > cfg.up && t - lastEnd > 0.35) {
          state = "up"; cur = { start: t0 ?? t, peak: ema, peakT: t, lean: p.lean, hipAng: p.hipAng, elbow: 0, asym: p.shAsym, arm: cfg.arm(p), drop: minDrop };
        }
        if (state === "up") {
          if (ema >= cur.peak) {
            cur.peak = ema; cur.peakT = t; cur.hipAng = p.hipAng;
            const arm = cur.arm; cur.elbow = arm === "L" ? p.eL : arm === "R" ? p.eR : Math.min(p.eL || 180, p.eR || 180);
          }
          cur.lean = Math.max(cur.lean, p.lean); cur.asym = Math.max(cur.asym, p.shAsym);
          if (ema < cfg.down) {
            state = "down"; cur.end = t; cur.dur = t - cur.start; lastEnd = t; t0 = t; cur.drop = minDrop; minDrop = 9;
            reps.push(cur); const r = cur; cur = null; return r;
          }
        }
        return null;
      },
    };
  }


  // Complexe ABC complet : 2 cleans, 1 press, 3 front squats = 1 répétition (une kettlebell : 4 développés + 4 squats).
  // Le tour est compté quand le dernier squat est terminé.
  function makeComplex(kb) {
    const P = kb === 1 ? 4 : 1, S = kb === 1 ? 4 : 3;
    const sigf = kb === 1 ? (p => Math.max(p.hL, p.hR)) : (p => Math.min(p.hL, p.hR));
    let ema = null, ekd = null, pst = "down", sst = "up", pr = 0, sq = 0, cur = null, t0 = null, lastAct = 0;
    const reps = [], prog = { press: 0, squat: 0, P, S };
    const reset = t => { pst = "down"; sst = "up"; pr = 0; sq = 0; cur = null; ekd = null; prog.press = 0; prog.squat = 0; t0 = t; };
    return {
      reps, prog,
      get value() { return ema; },
      update(t, p) {
        if (!p) return null;
        const raw = sigf(p);
        if (raw < -5) return null;
        ema = ema == null ? raw : ema * 0.5 + raw * 0.5;
        if (!cur) cur = { start: t0 ?? t, peak: 0, peakT: t, lean: p.lean, hipAng: p.hipAng, elbow: 0, asym: p.shAsym, arm: "LR", drop: 9 };
        cur.lean = Math.max(cur.lean, p.lean); cur.asym = Math.max(cur.asym, p.shAsym);
        if (pr > 0 && lastAct && t - lastAct > 45) { reset(t); return null; }   // série abandonnée en route
        if (pst === "down" && ema > 0.85) pst = "up";
        if (pst === "up") {
          if (ema >= cur.peak) { cur.peak = ema; cur.peakT = t; cur.elbow = Math.min(p.eL || 180, p.eR || 180); }
          if (ema < 0.45) { pst = "down"; pr++; prog.press = pr; lastAct = t; }
        }
        if (pr > 0 && p.kneeDrop < 9) {
          ekd = ekd == null ? p.kneeDrop : ekd * 0.5 + p.kneeDrop * 0.5;
          if (sst === "up" && ekd < 0.5) { sst = "down"; cur.drop = Math.min(cur.drop, ekd); }
          else if (sst === "down") {
            cur.drop = Math.min(cur.drop, ekd);
            if (ekd > 0.7) { sst = "up"; sq++; prog.squat = sq; lastAct = t; }
          }
        }
        if (pr >= P && sq >= S && sst === "up") {
          cur.end = t; cur.dur = t - cur.start; reps.push(cur); const r = cur; reset(t); return r;
        }
        return null;
      },
    };
  }

  // Défauts d'une répétition, selon l'exercice.
  function flaws(mode, r) {
    const f = [];
    if (mode === "press") {
      if (r.peak < 1.0 || (r.elbow && r.elbow < 160)) f.push("lockout");
      if (r.lean > 14) f.push("cambre");
    } else if (mode === "abc") {
      if (r.peak < 1.0 || (r.elbow && r.elbow < 160)) f.push("lockout");
      if (r.lean > 14) f.push("cambre");
      if (r.drop > 0.35) f.push("squat");
    } else {
      if (r.peak > 1.2) f.push("bras");
      if (r.hipAng < 160) f.push("hanches");
      if (r.lean > 12) f.push("cambre");
    }
    return f;
  }
  const TXT = {
    lockout: ["Verrouille complètement le bras en haut (coude tendu, poignet au-dessus de l'épaule).", "lockout incomplet"],
    cambre: ["Garde le tronc gainé : évite de te pencher en arrière pour finir le mouvement.", "dos cambré"],
    squat: ["Descends plus bas sur les squats, hanches au niveau des genoux.", "squat trop haut"],
    bras: ["Ne lève pas avec les bras : la kettlebell monte par la poussée des hanches, à hauteur de poitrine.", "bras trop hauts"],
    hanches: ["Termine chaque swing hanches complètement tendues (fessiers serrés, debout bien droit).", "hanches non verrouillées"],
    fatigue: ["Tu ralentis en fin de série : prends une charge ou un volume qui te laisse garder le tempo.", "ralentissement"],
    asym: ["Épaules inégales : garde les épaules à plat et symétriques.", "épaules inclinées"],
  };
  function summarize(mode, reps) {
    const n = reps.length, res = { n, notes: [], tip: null, good: [], durs: reps.map(r => +r.dur.toFixed(2)) };
    if (!n) return res;
    const cnt = {};
    reps.forEach(r => { r.flaws = flaws(mode, r); r.flaws.forEach(k => (cnt[k] = (cnt[k] || 0) + 1)); });
    const th = Math.max(1, Math.floor(n / 3)), a = avg(res.durs.slice(0, th)), b = avg(res.durs.slice(-th));
    if (n >= 6 && b > a * 1.25) cnt.fatigue = n;
    if (n >= 3 && avg(reps.map(r => r.asym)) > 0.12) cnt.asym = n;
    const ranked = Object.entries(cnt).sort((x, y) => y[1] - x[1]);
    ranked.forEach(([k, c]) => res.notes.push(`${TXT[k][1]} : ${Math.min(c, n)}/${n}`));
    if (ranked.length) res.tip = TXT[ranked[0][0]][0];
    else res.good.push("Aucun défaut détecté sur cette série.");
    res.tempo = +avg(res.durs).toFixed(2);
    res.peak = +avg(reps.map(r => r.peak)).toFixed(2);
    res.clean = reps.filter(r => !r.flaws.length).length;
    return res;
  }
  G.Reps = { read, makeCounter, makeComplex, summarize, flaws, angle, I };
})(typeof window !== "undefined" ? window : globalThis);
