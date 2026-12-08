// Tests v2.2-0.2 : mode de scène intérieur / extérieur (détection automatique et filtrage des alertes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { AlertManager, VIB, PRESETS } from '../js/alerts.js';
import { F, ADE_LABELS, isIndoorObject } from '../js/classes.js';
import { IndoorDetector, sceneOf } from '../js/pipeline.js';
import { makeWalk } from './fixtures.js';

const idx = (n) => ADE_LABELS.indexOf(n);
const S = (extra = {}) => ({ alertRange: 3, corridorWidth: 1.2, urgentDist: 1.5, vehicleRange: 10, minGap: 2, ...extra });
const ob = (name, family, label, distance, lateral = 0) => ({
  family, cls: idx(name), label, distance, lateral, latMin: lateral - 0.1, latMax: lateral + 0.1,
  angle: Math.atan2(lateral, distance) * 180 / Math.PI,
});

/** Fait approcher un obstacle de d0 à d1 (0,1 m toutes les 150 ms, en marche) dans la scène donnée. */
function approach(am, make, d0, d1, ctx = {}) {
  const r = { speech: [], pings: 0, vib: [], events: [] };
  let t = 0;
  for (let d = d0; d >= d1 - 1e-9; d -= 0.1) {
    const o = am.update([make(d)], { t, moving: true, ...ctx });
    r.speech.push(...o.speech.map((s) => s.text));
    r.pings += o.pings.length;
    if (o.vibrate) r.vib.push(o.vibrate);
    r.events.push(...o.events);
    t += 150;
  }
  return r;
}
const OUT = { scene: 'exterieur' };
const IN = { scene: 'interieur', indoor: true };

// ---------- Liste des objets d'intérieur ----------

test('scène : objets d’intérieur (portes, chaises, meubles) et objets de la rue', () => {
  for (const n of ['door', 'screen door', 'chair', 'table', 'sofa', 'bed', 'desk', 'cabinet', 'shelf', 'armchair', 'stool', 'mirror'])
    assert.equal(isIndoorObject(idx(n)), true, n);
  for (const n of ['car', 'bus', 'bicycle', 'ashcan', 'barrel', 'pole', 'streetlight', 'signboard', 'traffic light', 'person',
    'bench', 'plant', 'pot', 'box', 'windowpane', 'stairs', 'step', 'wall', 'fence', 'tree', 'rock', 'bag'])
    assert.equal(isIndoorObject(idx(n)), false, n);
  assert.equal(isIndoorObject(undefined), false, 'obstacle sans classe : jamais filtré');
});

// ---------- Détection automatique ----------

test('scène : décision rapide au démarrage (3 analyses), puis changement seulement après ≈ 10 analyses', () => {
  const inside = new Uint8Array(300).fill(idx('floor'));
  inside.fill(idx('ceiling'), 0, 100);
  const outside = new Uint8Array(300).fill(idx('sidewalk'));
  outside.fill(idx('sky'), 0, 100);
  const d = new IndoorDetector();
  assert.equal(d.update(inside), false);
  assert.equal(d.update(inside), false);
  assert.equal(d.update(inside), true, 'intérieur décidé à la 3e analyse');
  assert.equal(d.indoor, true);
  // Une image d'extérieur isolée (porte ouverte, vitrine) ne fait pas basculer
  d.update(outside);
  d.update(inside);
  assert.equal(d.indoor, true);
  let n = 0;
  while (d.indoor && n < 30) { d.update(outside); n++; }
  assert.equal(d.indoor, false);
  assert.ok(n >= 8 && n <= 14, `${n} analyses pour repasser en extérieur`);
  // Démarrage dehors : extérieur dès le début, pas de changement signalé
  const e = new IndoorDetector();
  assert.deepEqual([e.update(outside), e.update(outside), e.update(outside)], [false, false, false]);
  assert.equal(e.indoor, false);
  // Carte sans indice (mur plein) : rien n'est décidé
  const f = new IndoorDetector();
  for (let i = 0; i < 5; i++) f.update(new Uint8Array(300).fill(idx('wall')));
  assert.equal(f.decided, false);
});

test('scène : réglage « Toujours intérieur / extérieur » prioritaire sur la détection', () => {
  const d = new IndoorDetector();
  d.indoor = true;
  assert.equal(sceneOf({}, d), 'interieur');
  assert.equal(sceneOf({ sceneMode: 'auto' }, d), 'interieur');
  assert.equal(sceneOf({ sceneMode: 'exterieur' }, d), 'exterieur');
  d.indoor = false;
  assert.equal(sceneOf({ sceneMode: 'auto' }, d), 'exterieur');
  assert.equal(sceneOf({ sceneMode: 'interieur' }, d), 'interieur');
});

// ---------- Règles d'alerte en extérieur ----------

test('extérieur : chaise sur le chemin non annoncée, « Stop » seulement sous 1,5 m', () => {
  const am = new AlertManager(S());
  const r = approach(am, (d) => ob('chair', F.MOBILIER, 'chaise', d), 4, 1.6, OUT);
  assert.equal(r.speech.length + r.pings + r.vib.length, 0, r.speech.join(' | '));
  const entry = r.events.find((e) => e.type === 'entree');
  assert.equal(entry.blocked, 'objet d’intérieur, mode extérieur : rien hors danger');
  assert.equal(entry.level, 'danger');
  const r2 = approach(am, (d) => ob('chair', F.MOBILIER, 'chaise', d), 1.5, 1.3, OUT);
  assert.deepEqual(r2.speech, ['Stop, chaise, devant.']);
  assert.deepEqual(r2.vib, [VIB.danger]);
});

test('extérieur : porte, table, canapé jamais annoncés hors danger', () => {
  for (const [name, fam, label] of [['door', F.PORTE, 'porte'], ['table', F.MOBILIER, 'table'], ['sofa', F.MOBILIER, 'canapé']]) {
    const am = new AlertManager(S());
    const r = approach(am, (d) => ob(name, fam, label, d), 4, 1.6, OUT);
    assert.equal(r.speech.length + r.pings + r.vib.length, 0, name);
  }
});

test('extérieur : l’important reste signalé (poteau, poubelle, obstacle inconnu, banc, vitre, personne, marche)', () => {
  const cases = [
    ['pole', F.POTEAU, 'poteau', (r) => r.pings >= 1],
    ['ashcan', F.POUBELLE, 'poubelle', (r) => r.pings >= 1],
    ['bag', F.OBSTACLE, 'obstacle', (r) => r.pings >= 1],
    ['bench', F.MOBILIER, 'banc', (r) => r.vib.includes(VIB.info)],
    ['windowpane', F.VITRE, 'porte ou paroi vitrée', (r) => /^Porte ou paroi vitrée/.test(r.speech[0])],
    ['person', F.PERSONNE, 'personne', (r) => /^Personne, /.test(r.speech[0])],
    ['step', F.ESCALIER, 'marche', (r) => /^Marche, /.test(r.speech[0])],
  ];
  for (const [name, fam, label, ok] of cases) {
    const am = new AlertManager(S());
    const r = approach(am, (d) => ob(name, fam, label, d), 4, 1.6, OUT);
    assert.ok(ok(r), `${name} : ${JSON.stringify(r.speech)} bips ${r.pings}`);
  }
});

test('extérieur : véhicule qui approche toujours signalé, voiture à l’arrêt seulement en danger (profil)', () => {
  let am = new AlertManager(S());
  let t = 0;
  const speech = [];
  for (let d = 9; d > 3; d -= 0.5) {
    speech.push(...am.update([ob('car', F.VEHICULE, 'voiture', d)], { t, moving: false, ...OUT }).speech.map((s) => s.text));
    t += 150;
  }
  assert.deepEqual(speech, ['Attention, voiture qui approche, devant.']);
  am = new AlertManager(S());
  const r = approach(am, (d) => ob('car', F.VEHICULE, 'voiture', d), 3, 1.6, OUT);
  assert.equal(r.speech.length + r.pings + r.vib.length, 0);
});

test('extérieur : personne qui ne se rapproche pas (même sens, même vitesse) → rien', () => {
  const am = new AlertManager(S());
  const speech = [];
  for (let t = 0; t < 4000; t += 150) speech.push(...am.update([ob('person', F.PERSONNE, 'personne', 2.5)], { t, moving: true, ...OUT }).speech);
  assert.deepEqual(speech, []);
});

test('extérieur : un réglage à « danger » ou « jamais » n’est jamais relevé', () => {
  const am = new AlertManager(S({ levels: { ...PRESETS.aveugle, mobilier: 'jamais' } }));
  const r = approach(am, (d) => ob('chair', F.MOBILIER, 'chaise', d), 4, 1.0, OUT);
  assert.deepEqual(r.speech, []);
});

// ---------- Règles d'alerte en intérieur ----------

test('intérieur : portes et chaises signalées selon le profil (vibration courte)', () => {
  for (const [name, fam, label] of [['door', F.PORTE, 'porte'], ['chair', F.MOBILIER, 'chaise']]) {
    const am = new AlertManager(S());
    const r = approach(am, (d) => ob(name, fam, label, d), 4, 1.6, IN);
    assert.deepEqual(r.vib, [VIB.info], name);
    assert.deepEqual(r.speech, [], name);
  }
});

// ---------- Marches complètes (caméra simulée → géométrie → scène → alertes) ----------

const CHAIR = [{ cls: 'chair', x0: 22, x1: 34, d0: 5 }];
const emitted = (live) => live.filter((e) => e.emitted).map((e) => `${e.type}:${e.label}`);

test('marche dehors (trottoir, ciel) : chaise de terrasse → seulement « Stop » (et bips sous la distance de danger)', async () => {
  const { live } = await makeWalk({ seconds: 3.5, objects: CHAIR });
  assert.deepEqual(emitted(live), ['danger:chaise', 'bips:chaise']);
});

test('marche dedans (sol, plafond) : chaise → vibration à l’entrée, puis « Stop »', async () => {
  const { live } = await makeWalk({ seconds: 3.5, objects: CHAIR, scene: { ground: 'floor', top: 'ceiling' } });
  const em = emitted(live);
  assert.equal(em[0], 'entree:chaise');
  assert.ok(em.includes('danger:chaise'), em.join(', '));
});

test('marche : le réglage imposé l’emporte sur la scène vue', async () => {
  let { live } = await makeWalk({ seconds: 3.5, objects: CHAIR, settings: { sceneMode: 'interieur' } });
  assert.equal(emitted(live)[0], 'entree:chaise');
  ({ live } = await makeWalk({ seconds: 3.5, objects: CHAIR, scene: { ground: 'floor', top: 'ceiling' }, settings: { sceneMode: 'exterieur' } }));
  assert.deepEqual(emitted(live).filter((e) => e.startsWith('entree')), []);
});
