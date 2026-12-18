// Comptage de répétitions et analyse à partir des repères MediaPipe (x, y normalisés, y vers le bas).
(function (G) {
  const I = { ls: 11, rs: 12, le: 13, re: 14, lw: 15, rw: 16, lh: 23, rh: 24, lk: 25, rk: 26, la: 27, ra: 28, lp: 17, rp: 18, li: 19, ri: 20, lhe: 29, rhe: 30, lf: 31, rf: 32 };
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
    // Mesures de technique, côté par côté (null si pas assez visible).
    const side = (e, w, i, pk, s) => {
      if (!(ok(g(w)) && ok(g(e)))) return null;
      const W = g(w), E = g(e), r = { h: hh(W), hs: hOf(W, g(s)) };
      const fx = (W.x - E.x) * asp, fy = W.y - E.y, fl = Math.hypot(fx, fy);
      r.tilt = fl > 1e-6 ? Math.abs(Math.atan2(fx, -fy)) * 180 / Math.PI : 0;           // avant-bras / verticale (0 = vertical)
      r.over = Math.abs(W.x - g(s).x) * asp / torso;                                    // poignet à la verticale de l'épaule ?
      r.tuck = Math.abs(E.x - hip.x) * asp / torso;                                      // coude à l'écart de la hanche
      const lx = (sh.x - hip.x) * asp, ly = sh.y - hip.y, ll = Math.hypot(lx, ly) || 1;   // distance du poignet à l'axe du tronc
      r.dist = Math.abs(((W.x - hip.x) * asp) * ly - (W.y - hip.y) * lx) / ll / torso;
      if (ok(g(i), 0.3) && ok(g(pk), 0.3) && fl > 0.02) {                                // poignet cassé : main désalignée de l'avant-bras
        const H = mid(g(i), g(pk)), hx = (H.x - W.x) * asp, hy = H.y - W.y, hl = Math.hypot(hx, hy);
        if (hl > 0.01) { const c = (fx * hx + fy * hy) / (fl * hl); r.wd = Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI; }
      }
      return r;
    };
    out.sL = side("le", "lw", "li", "lp", "ls"); out.sR = side("re", "rw", "ri", "rp", "rs");
    const an = ok(g("la")) && ok(g("ra")) ? mid(g("la"), g("ra")) : ok(g("la")) ? g("la") : ok(g("ra")) ? g("ra") : null;
    out.kneeAng = kn && an ? angle(hip, kn, an, asp) : 180;
    const hl = [["lhe", "lf"], ["rhe", "rf"]].filter(([a, b]) => ok(g(a), 0.3) && ok(g(b), 0.3)).map(([a, b]) => (g(b).y - g(a).y) / torso);
    out.heel = hl.length ? avg(hl) : null;                                              // talon soulevé : l'écart talon / orteil augmente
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


  // Séries techniques à une kettlebell (clean, développé, swing, arraché) : compte et mesure la qualité du geste, vu de profil.
  function makeTech(kind) {
    const cfg = {
      clean: { up: 0.8, down: 0.35 }, snatch: { up: 1.45, down: 0.6 },
      swing: { up: 0.5, down: 0.15 }, press: { up: 0.85, down: 0.45 },
    }[kind];
    const act = p => { const a = p.sL, b = p.sR; if (a && b) return a.h >= b.h ? a : b; return a || b; };
    let state = "down", ema = null, lastEnd = -9, t0 = null, acc = null, asc = true;
    const fresh = t => ({ start: t, peak: 0, peakT: t, lean: 0, hipAng: 180, minKnee: 180, wd: 0, dist: 0, tilt: null, tuck: null, over: null, hMin: 9, hMax: -9, asym: 0, drop: 9, elbow: 0 });
    const reps = [];
    return {
      reps,
      get value() { return ema; },
      update(t, p) {
        if (!p) return null;
        const s = act(p); if (!s) return null;
        const raw = kind === "press" ? s.hs : s.h; if (raw < -5) return null;   // press : poignet au-dessus de l'épaule
        ema = ema == null ? raw : ema * 0.5 + raw * 0.5;
        if (state === "down" && ema < cfg.down) { acc = null; asc = true; return null; }
        if (!acc) acc = fresh(t0 ?? t);
        acc.lean = Math.max(acc.lean, p.lean); acc.minKnee = Math.min(acc.minKnee, p.kneeAng); acc.asym = Math.max(acc.asym, p.shAsym);
        if (ema >= acc.peak) { acc.peak = ema; acc.peakT = t; acc.hipAng = p.hipAng; acc.tilt = s.tilt; acc.tuck = s.tuck; acc.over = s.over; asc = true; }
        else if (ema < acc.peak - 0.12) asc = false;
        if (p.heel != null) { acc.hMin = Math.min(acc.hMin, p.heel); acc.hMax = Math.max(acc.hMax, p.heel); }
        if (asc) acc.dist = Math.max(acc.dist, s.dist);                      // montée : kettlebell près du corps ?
        if (ema > cfg.up * 0.9 && s.wd != null) acc.wd = Math.max(acc.wd, s.wd);   // en haut : poignet droit ?
        if (state === "down" && ema > cfg.up && t - lastEnd > 0.35) state = "up";
        if (state === "up" && ema < cfg.down) {
          state = "down"; acc.end = t; acc.dur = t - acc.start; lastEnd = t; t0 = t;
          acc.dbg = `poignet ${Math.round(acc.wd)}°, avant-bras ${acc.tilt == null ? "-" : Math.round(acc.tilt)}°, coude ${acc.tuck == null ? "-" : acc.tuck.toFixed(2)}, écart ${acc.dist.toFixed(2)}, genoux ${Math.round(acc.minKnee)}°, épaule ${acc.over == null ? "-" : acc.over.toFixed(2)}, talons ${acc.hMax > acc.hMin ? (acc.hMax - acc.hMin).toFixed(2) : "-"}`;
          reps.push(acc); const r = acc; acc = null; asc = true; return r;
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
        if (!cur) cur = { start: t0 ?? t, peak: 0, peakT: t, lean: p.lean, hipAng: p.hipAng, elbow: 0, asym: p.shAsym, arm: "LR", drop: 9, sqLean: 0, armDiff: null };
        cur.lean = Math.max(cur.lean, p.lean); cur.asym = Math.max(cur.asym, p.shAsym);
        if (pr > 0 && lastAct && t - lastAct > 45) { reset(t); return null; }   // série abandonnée en route
        if (pst === "down" && ema > 0.85) pst = "up";
        if (pst === "up") {
          if (ema >= cur.peak) { cur.peak = ema; cur.peakT = t; cur.elbow = Math.min(p.eL || 180, p.eR || 180); if (kb !== 1 && p.hL > -5 && p.hR > -5) cur.armDiff = Math.abs(p.hL - p.hR); }
          if (ema < 0.45) { pst = "down"; pr++; prog.press = pr; lastAct = t; }
        }
        if (pr > 0 && p.kneeDrop < 9) {
          ekd = ekd == null ? p.kneeDrop : ekd * 0.5 + p.kneeDrop * 0.5;
          if (sst === "down") cur.sqLean = Math.max(cur.sqLean, p.lean);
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
      if (r.lean > 14) f.push("cambre");
    } else if (mode === "abc") {
      if (r.lean > 14) f.push("cambre");
      if (r.drop > 0.35) f.push("squat");
      if (r.sqLean > 24) f.push("buste");
      if (r.armDiff != null && r.armDiff > 0.4) f.push("inegal");
    } else if (mode === "tclean") {
      if (r.wd > 35) f.push("poignet");
      if ((r.tilt != null && r.tilt > 25) || (r.tuck != null && r.tuck > 0.5)) f.push("rack");
      if (r.dist > 0.8) f.push("loin");
    } else if (mode === "tpress") {
      if (r.wd > 35) f.push("poignet");
      if (r.lean > 14) f.push("cambre");
      if (r.minKnee < 160) f.push("jambes");
    } else if (mode === "tsnatch") {
      if (r.wd > 35) f.push("poignet");
      if (r.dist > 0.8) f.push("loin");
      if (r.over != null && r.over > 0.4) f.push("devant");
      if (r.lean > 14) f.push("cambre");
      if (r.hMax - r.hMin > 0.1) f.push("talons");
    } else if (mode === "tswing") {
      if (r.peak > 1.15) f.push("bras");
      if (r.hMax - r.hMin > 0.1) f.push("talons");
      if (r.hipAng < 165) f.push("hanches");
      if (r.minKnee < 100) f.push("hinge");
    } else {
      if (r.peak > 1.2) f.push("bras");
      if (r.hipAng < 160) f.push("hanches");
      if (r.lean > 12) f.push("cambre");
    }
    return f;
  }
  // Coach : critères de Pavel Tsatsouline (tension, fessiers serrés, côtes basses, verrouillage complet, squat profond et buste droit).
  const COACH = {
    cambre: { say: "Fessiers serrés, côtes rentrées", short: "dos cambré", why: "Tu te penches en arrière pour finir le développé.",
      how: ["Avant de pousser, serre les fessiers et rentre le ventre, comme avant un coup de poing.", "Pousse droit vers le plafond, pas vers l'arrière."] },
    poignet: { say: "Poignet droit", short: "poignet cassé", why: "Ton poignet se plie, la kettlebell tire dessus.",
      how: ["Garde le poignet dans l'axe de l'avant-bras, poing serré.", "La kettlebell repose sur l'avant-bras, pas sur la main."] },
    rack: { say: "Coude collé, avant-bras vertical", short: "rack mal placé", why: "Ta position de rack n'est pas stable.",
      how: ["Colle le coude au corps, avant-bras à la verticale.", "La kettlebell repose sur la poitrine et l'avant-bras."] },
    loin: { say: "Colle la kettlebell au corps", short: "kettlebell loin du corps", why: "La kettlebell monte en s'écartant du buste.",
      how: ["Fais-la monter le long du corps, coude près des côtes.", "Tire les coudes vers l'arrière, comme pour fermer une veste."] },
    jambes: { say: "Pas de coup de jambes", short: "coup de jambes", why: "Tes genoux plient pendant la poussée.",
      how: ["Verrouille les genoux, serre les fessiers et pousse avec le haut du corps.", "Plante les pieds dans le sol, tout le bas du corps reste rigide."] },
    devant: { say: "Finis au-dessus de l'épaule", short: "snatch trop en avant", why: "La kettlebell finit devant toi, vers 2 heures, pas à 12 heures.",
      how: ["Une fois le bras tendu, guide la kettlebell droit au-dessus de l'épaule.", "Serre les fessiers et ne te laisse pas tirer vers l'avant."] },
    talons: { say: "Talons au sol", short: "talons décollés", why: "Tes talons se soulèvent.",
      how: ["Pousse le sol avec tout le pied, talons ancrés.", "Les hanches font l'extension, pas les mollets."] },
    hinge: { say: "Charnière de hanches, pas un squat", short: "swing en squat", why: "Tes genoux plient trop.",
      how: ["Recule les fesses comme pour fermer une porte avec elles.", "Garde les tibias presque verticaux."] },
    lockout: { say: "Verrouille le bras en haut", short: "lockout incomplet", why: "Le bras n'est pas complètement tendu en haut.",
      how: ["Pousse jusqu'à ce que le coude soit tendu, biceps près de l'oreille.", "Serre le poing sur la poignée et les fessiers en même temps."] },
    squat: { say: "Descends plus bas", short: "squat trop haut", why: "Tes hanches ne descendent pas assez.",
      how: ["Assieds-toi entre tes talons, hanches sous les genoux.", "Garde les talons plaqués au sol et les genoux vers l'extérieur."] },
    buste: { say: "Buste droit, coudes hauts", short: "buste penché", why: "Ton buste penche en avant dans le squat.",
      how: ["Coudes devant, poitrine haute, regard droit devant toi.", "Respire dans le ventre et gaine avant de descendre."] },
    inegal: { say: "Pousse les deux ensemble", short: "bras inégaux", why: "Un bras monte plus vite ou plus haut que l'autre.",
      how: ["Fais monter les deux kettlebells à la même vitesse.", "Accentue le bras qui traîne : serre-le plus fort."] },
    asym: { say: "Épaules à plat", short: "épaules inclinées", why: "Tes épaules ne restent pas au même niveau.",
      how: ["Garde les épaules à plat, symétriques.", "Tire les omoplates vers le bas, loin des oreilles."] },
    fatigue: { say: "Garde le même tempo", short: "ralentissement", why: "Tu ralentis en fin de série.",
      how: ["Arrête la série avant que la technique casse.", "Repose-toi un peu plus ou allège la charge."] },
    bras: { say: "Les hanches font le travail", short: "bras trop hauts", why: "Tu lèves avec les bras.",
      how: ["Fais finir la kettlebell à hauteur d'épaule (3 heures), pas plus haut.", "Les hanches lancent la kettlebell, les bras restent souples."] },
    hanches: { say: "Hanches bien verrouillées", short: "hanches non verrouillées", why: "Tu ne finis pas debout.",
      how: ["Termine chaque swing debout, fessiers serrés.", "Ne te cambre pas : finis bien droit."] },
  };
  const ORDER = ["poignet", "loin", "devant", "rack", "hinge", "jambes", "talons", "cambre", "lockout", "squat", "buste", "inegal", "bras", "hanches", "asym", "fatigue"];
  const cue = fl => ORDER.find(k => fl.includes(k)) || null;
  const TXT = Object.fromEntries(Object.entries(COACH).map(([k, v]) => [k, [v.how[0], v.short]]));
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
    if (ranked.length) { res.tip = TXT[ranked[0][0]][0]; res.top = ranked[0][0]; res.cnt = cnt; }
    else res.good.push("Aucun défaut détecté sur cette série.");
    res.tempo = +avg(res.durs).toFixed(2);
    res.peak = +avg(reps.map(r => r.peak)).toFixed(2);
    res.clean = reps.filter(r => !r.flaws.length).length;
    return res;
  }
  G.Reps = { read, makeCounter, makeComplex, makeTech, summarize, flaws, angle, I, COACH, cue };
})(typeof window !== "undefined" ? window : globalThis);
