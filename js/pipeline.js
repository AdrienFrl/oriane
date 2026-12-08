// ORIANE v2.2 — traitement d'une analyse de scène, commun au direct et au rejeu.
// Résultat du modèle (obstacles, bordure, carte de classes) → correction des distances,
// intérieur / extérieur, gestionnaire d'alertes, compteur. Module pur : testé sous Node.

import { ADE_LABELS } from './classes.js';

// Intérieur / extérieur, d'après la scène : ce qui ne se voit que dedans (plafond, sol intérieur, tapis,
// gros meubles) contre ce qui ne se voit que dehors (ciel, route, trottoir, herbe, arbre, voiture…).
const ids = (names) => new Set(names.map((n) => ADE_LABELS.indexOf(n)));
export const INDOOR_CUES = ['floor', 'ceiling', 'rug', 'bed', 'sofa', 'wardrobe', 'bathtub', 'bookcase', 'refrigerator', 'chandelier', 'toilet'];
export const OUTDOOR_CUES = ['sky', 'tree', 'road', 'grass', 'sidewalk', 'earth', 'field', 'path', 'car', 'streetlight', 'traffic light'];
const INDOOR = ids(INDOOR_CUES);
const OUTDOOR = ids(OUTDOOR_CUES);

/**
 * Détection automatique intérieur / extérieur.
 * Démarrage : décision à la majorité des 3 premières analyses exploitables (≈ 0,5 s).
 * Ensuite : moyenne glissante et hystérésis (≈ 10 analyses, 1,5 à 2 s, pour changer de mode),
 * pour ne pas basculer à chaque image (porte ouverte, vitrine, reflet).
 */
export class IndoorDetector {
  constructor() {
    this.indoor = false;
    this.score = 0;
    this.decided = false;
    this.votes = [];
  }

  /** Met à jour l'état d'après une carte de classes. Renvoie true si l'état a changé. */
  update(labels) {
    let inn = 0;
    let out = 0;
    for (let i = 0; i < labels.length; i += 3) {
      if (INDOOR.has(labels[i])) inn++;
      else if (OUTDOOR.has(labels[i])) out++;
    }
    if (inn + out < 20) return false;
    const was = this.indoor;
    if (!this.decided) {
      this.votes.push(inn > out);
      if (this.votes.length < 3) return false;
      this.decided = true;
      this.indoor = this.votes.filter(Boolean).length >= 2;
      this.score = this.indoor ? 1 : 0;
      return was !== this.indoor;
    }
    this.score = this.score * 0.9 + (inn > out ? 0.1 : 0);
    this.indoor = this.indoor ? this.score > 0.35 : this.score > 0.65;
    return was !== this.indoor;
  }
}

/** Mode de scène : 'interieur' ou 'exterieur', imposé par le réglage `sceneMode` ou détecté (auto). */
export function sceneOf(settings, detector) {
  const m = settings.sceneMode || 'auto';
  if (m === 'interieur' || m === 'exterieur') return m;
  return detector.indoor ? 'interieur' : 'exterieur';
}

/** Applique la correction des distances (réglage « calib ») aux obstacles et à la bordure. */
export function scaleScene(obstacles, curb, k = 1) {
  return {
    obstacles: obstacles.map((o) => ({ ...o, distance: o.distance * k, lateral: o.lateral * k, latMin: o.latMin * k, latMax: o.latMax * k })),
    curb: curb ? { distance: curb.distance * k } : null,
  };
}

/**
 * env : { settings, alerts (AlertManager), indoor (IndoorDetector), counter? (AlertCounter) }
 * msg : { obstacles, curb, labels, lum }
 * ctx : { t, moving, navActive, muted }
 * Renvoie { r (sortie du gestionnaire d'alertes), obstacles, curb, scene, sceneChanged }.
 * sceneChanged : le mode de scène vient de changer (seulement en automatique).
 */
export function processFrame(env, msg, ctx) {
  const { obstacles, curb } = scaleScene(msg.obstacles, msg.curb, env.settings.calib ?? 1);
  const before = env.scene ?? null;
  if (msg.labels) env.indoor.update(msg.labels);
  const scene = sceneOf(env.settings, env.indoor);
  env.scene = scene;
  const sceneChanged = before !== null && before !== scene && (env.settings.sceneMode || 'auto') === 'auto';
  const r = env.alerts.update(obstacles, { ...ctx, curb, lum: msg.lum, scene, indoor: scene === 'interieur' });
  env.counter?.add(ctx.t, ctx.moving !== false, r.events);
  return { r, obstacles, curb, scene, sceneChanged };
}
