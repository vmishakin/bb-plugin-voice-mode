// The Voice Mode orb: a low-poly (subdivided icosahedron) cartoon sphere that
// spins clockwise from left to right, orbits a ring of small particles, and
// changes colour and speed with what is happening: calm slate when silent and
// slow, warm orange and fast while the user talks, cool cyan/indigo and fast
// while the model talks, red and nearly still on error. Tapping it gives a
// springy press (P1) and ends the voice chat. Everything is drawn on a small
// 2D canvas (no WebGL, no libraries).
import { useEffect, useRef, useState } from "react";
import type { Phase, VoiceSession } from "./session";

export type OrbMood = "idle" | "user" | "assistant" | "error";

export interface OrbPalette {
  base: [number, number, number];
  hi: [number, number, number];
  accent: [number, number, number];
  glow: [number, number, number];
  part: [number, number, number];
}

export const ORB_PALETTES: Record<OrbMood, OrbPalette> = {
  idle: { base: [148, 163, 184], hi: [226, 232, 240], accent: [203, 213, 225], glow: [148, 163, 184], part: [203, 213, 225] },
  user: { base: [255, 138, 76], hi: [255, 214, 178], accent: [255, 93, 115], glow: [255, 122, 69], part: [255, 186, 130] },
  assistant: { base: [56, 189, 248], hi: [207, 246, 255], accent: [129, 140, 248], glow: [80, 190, 255], part: [170, 230, 255] },
  error: { base: [248, 113, 113], hi: [254, 202, 202], accent: [239, 68, 68], glow: [248, 113, 113], part: [254, 202, 202] },
};

/** Clockwise spin in degrees per second for each mood. */
export const ORB_SPEEDS: Record<OrbMood, number> = { idle: 12, user: 84, assistant: 64, error: 6 };

/** Mic RMS above which the user counts as talking. */
export const USER_SPEECH_LEVEL = 0.025;
/** Keep the warm "user" mood briefly after a word ends, so it does not flicker. */
export const VOICE_HOLD_MS = 420;

/** The mood the current inputs point to, without the short hold. */
export function orbMood(phase: Phase, muted: boolean, level: number): OrbMood {
  if (phase === "error") return "error";
  if (phase === "speaking") return "assistant";
  if (phase === "listening" && !muted && level >= USER_SPEECH_LEVEL) return "user";
  return "idle";
}

/** Resolve the mood with the brief hold so speech does not flicker between words. */
export function resolveOrbMood(
  phase: Phase,
  muted: boolean,
  level: number,
  now: number,
  lastVoiceAt: number,
): { mood: OrbMood; lastVoiceAt: number } {
  const raw = orbMood(phase, muted, level);
  if (raw === "user") return { mood: "user", lastVoiceAt: now };
  if (raw === "idle" && now - lastVoiceAt < VOICE_HOLD_MS) return { mood: "user", lastVoiceAt };
  return { mood: raw, lastVoiceAt };
}

// --- geometry ---------------------------------------------------------------

const ORB_SIZE = 156; // CSS px; the button is exactly this square
const CX = ORB_SIZE / 2;
const CY = ORB_SIZE / 2;
const R = 48;
const PIXEL_SCALE = 3;
const CANVAS_SIZE = ORB_SIZE * PIXEL_SCALE;

type Vec3 = [number, number, number];

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function normalize(a: Vec3) {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  a[0] /= l;
  a[1] /= l;
  a[2] /= l;
}

// One subdivision of an icosahedron: 80 even triangles, so the silhouette is
// a round sphere (the earlier lat/long grid read as an oval).
const MESH: Vec3[][] = (() => {
  const t = (1 + Math.sqrt(5)) / 2;
  const norm = (v: Vec3): Vec3 => {
    const l = Math.hypot(v[0], v[1], v[2]);
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const raw: Vec3[] = (
    [
      [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
      [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
      [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
    ] as Vec3[]
  ).map(norm);
  const faces = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  const mid = (a: Vec3, b: Vec3): Vec3 => norm([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]);
  const tris: Vec3[][] = [];
  for (const [ia, ib, ic] of faces) {
    const a = raw[ia], b = raw[ib], c = raw[ic];
    const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
    tris.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
  }
  return tris;
})();

interface Particle {
  u: Vec3;
  v: Vec3;
  radius: number;
  phase: number;
  speed: number;
  size: number;
  twinkle: number;
}

const PARTICLES: Particle[] = Array.from({ length: 16 }, (_, i) => {
  const n: Vec3 = [Math.sin(i * 1.7) * 0.5, Math.cos(i * 2.3) * 0.55 + 0.25, Math.sin(i * 3.1) * 0.5];
  const len = Math.hypot(n[0], n[1], n[2]) || 1;
  const norm: Vec3 = [n[0] / len, n[1] / len, n[2] / len];
  const helper: Vec3 = Math.abs(norm[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = cross(norm, helper);
  normalize(u);
  const v = cross(norm, u);
  normalize(v);
  return {
    u,
    v,
    radius: R * (1.08 + (i % 5) * 0.07 + ((i * 37) % 10) * 0.007),
    phase: i * 1.31,
    speed: 0.55 + ((i * 7) % 5) * 0.1,
    size: 1.4 + ((i * 13) % 4) * 0.45,
    twinkle: i * 0.9,
  };
});

type Rgb = [number, number, number];

function lerpRgb(a: Rgb, b: Rgb, k: number): Rgb {
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}
function css(c: Rgb, alpha = 1): string {
  return `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${alpha})`;
}
function dark(c: Rgb, k: number): string {
  return `rgb(${Math.round(c[0] * k)},${Math.round(c[1] * k)},${Math.round(c[2] * k)})`;
}

function drawParticles(ctx: CanvasRenderingContext2D, pal: OrbPalette, orbit: number, front: boolean) {
  const time = performance.now();
  for (const p of PARTICLES) {
    const a = p.phase + orbit * p.speed;
    const px = (p.u[0] * Math.cos(a) + p.v[0] * Math.sin(a)) * p.radius;
    const py = (p.u[1] * Math.cos(a) + p.v[1] * Math.sin(a)) * p.radius;
    const pz = (p.u[2] * Math.cos(a) + p.v[2] * Math.sin(a)) * p.radius;
    if ((pz >= 0) !== front) continue;
    const depth = (pz / p.radius + 1) / 2;
    if (pz < 0 && Math.hypot(px, py) < R * 0.92) continue; // hidden behind the sphere
    const alpha = (0.25 + depth * 0.6) * (0.7 + 0.3 * Math.sin(time / 600 + p.twinkle));
    ctx.beginPath();
    ctx.arc(CX + px, CY + py * 0.92, p.size * (0.55 + depth * 0.75), 0, Math.PI * 2);
    ctx.fillStyle = css(pal.part, alpha);
    ctx.fill();
  }
}

// Circular loader uses the same dot sizes/colour as the orbiting particles,
// but has no sphere, glow or hidden back half. Positive angles turn clockwise.
function drawLoader(ctx: CanvasRenderingContext2D, pal: OrbPalette, angle: number, alpha = 1) {
  for (let i = 0; i < PARTICLES.length; i++) {
    const a = angle + (i / PARTICLES.length) * Math.PI * 2;
    const tail = i / (PARTICLES.length - 1);
    ctx.beginPath();
    ctx.arc(CX + Math.cos(a) * R, CY + Math.sin(a) * R, PARTICLES[i].size * 0.8, 0, Math.PI * 2);
    ctx.fillStyle = css(pal.part, alpha * (0.25 + 0.65 * tail));
    ctx.fill();
  }
}

function drawSphere(ctx: CanvasRenderingContext2D, pal: OrbPalette, rotDeg: number) {
  // Spin around the vertical axis: the front face travels left -> right
  // (planet style), with a fixed tilt so the pole area reads as 3D.
  const spin = (rotDeg * Math.PI) / 180;
  const tilt = 0.26;
  const cs = Math.cos(spin), ss = Math.sin(spin);
  const ct = Math.cos(tilt), st = Math.sin(tilt);
  const xf = ([x, y, z]: Vec3): Vec3 => {
    const x1 = x * cs + z * ss;
    const z1 = -x * ss + z * cs;
    const y2 = y * ct - z1 * st;
    const z2 = y * st + z1 * ct;
    return [x1, y2, z2];
  };
  const light: Vec3 = [-0.42, -0.66, 0.62];

  // soft glow behind the mesh
  const glow = ctx.createRadialGradient(CX, CY, R * 0.8, CX, CY, R * 1.42);
  glow.addColorStop(0, css(pal.glow, 0.24));
  glow.addColorStop(1, css(pal.glow, 0));
  ctx.beginPath();
  ctx.arc(CX, CY, R * 1.42, 0, Math.PI * 2);
  ctx.fillStyle = glow;
  ctx.fill();

  const faces: { p: Vec3[]; z: number; lam: number }[] = [];
  for (const tri of MESH) {
    const p = tri.map(xf);
    const [a, b, c] = p;
    const u: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = cross(u, v);
    normalize(n);
    const mx = (a[0] + b[0] + c[0]) / 3;
    const my = (a[1] + b[1] + c[1]) / 3;
    const mz = (a[2] + b[2] + c[2]) / 3;
    if (n[0] * mx + n[1] * my + n[2] * mz < 0) {
      n[0] = -n[0];
      n[1] = -n[1];
      n[2] = -n[2];
    }
    const lam = Math.max(0, n[0] * light[0] + n[1] * light[1] + n[2] * light[2]);
    faces.push({ p, z: mz, lam });
  }
  faces.sort((f1, f2) => f1.z - f2.z);

  for (const f of faces) {
    const front = f.z > -0.3;
    const k = front ? 0.58 + f.lam * 0.56 : 0.34;
    const col: Rgb = [
      Math.min(255, pal.base[0] * k + pal.hi[0] * f.lam * 0.12),
      Math.min(255, pal.base[1] * k + pal.hi[1] * f.lam * 0.12),
      Math.min(255, pal.base[2] * k + pal.hi[2] * f.lam * 0.12),
    ];
    ctx.beginPath();
    f.p.forEach(([x, y], i) => {
      const sx = CX + x * R;
      const sy = CY + y * R;
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.closePath();
    ctx.fillStyle = css(col, front ? 1 : 0.5);
    ctx.fill();
    if (front) {
      ctx.strokeStyle = css(pal.hi, 0.05 + f.lam * 0.14);
      ctx.lineWidth = 0.6;
      ctx.stroke();
    }
  }

  // soft specular only — no outline around the silhouette
  const spec = ctx.createRadialGradient(CX - R * 0.4, CY - R * 0.48, 0, CX - R * 0.4, CY - R * 0.48, R * 0.48);
  spec.addColorStop(0, "rgba(255,255,255,0.26)");
  spec.addColorStop(1, "rgba(255,255,255,0)");
  ctx.beginPath();
  ctx.arc(CX - R * 0.4, CY - R * 0.48, R * 0.48, 0, Math.PI * 2);
  ctx.fillStyle = spec;
  ctx.fill();
}

// --- component --------------------------------------------------------------

export function VoiceOrb({
  session,
  phase,
  muted,
  label,
  title,
  onActivate,
}: {
  session: VoiceSession;
  phase: Phase;
  muted: boolean;
  label: string;
  title: string;
  onActivate: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const animRef = useOrbAnim();
  const [pressed, setPressed] = useState(false);
  const press = useRef({ down: false, scale: 1, velocity: 0 });
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  const endPress = () => {
    if (!press.current.down) return;
    press.current.down = false;
    press.current.velocity += 1.35; // spring overshoot on release
    setPressed(false);
  };

  useEffect(() => {
    const el = canvas.current;
    const btn = button.current;
    if (!el || !btn) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = el.getContext("2d");
    } catch {
      ctx = null;
    }
    if (ctx) ctx.setTransform(PIXEL_SCALE, 0, 0, PIXEL_SCALE, 0, 0);

    const setMood = (mood: OrbMood) => {
      if (btn.dataset.mood !== mood) btn.dataset.mood = mood;
    };

    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      // No spin, no particles, no bounce: one still sphere, colour follows state.
      const paintStill = () => {
        if (document.hidden) return;
        const mood = orbMood(phase, muted, session.level());
        setMood(mood);
        if (!ctx) return;
        ctx.clearRect(0, 0, ORB_SIZE, ORB_SIZE);
        if (phase === "connecting") drawLoader(ctx, ORB_PALETTES.idle, 0);
        else drawSphere(ctx, ORB_PALETTES[mood], 24);
        if (press.current.down && phase !== "connecting") {
          ctx.beginPath();
          ctx.arc(CX, CY, R, 0, Math.PI * 2);
          ctx.fillStyle = css(ORB_PALETTES[mood].hi, 0.12);
          ctx.fill();
        }
      };
      paintStill();
      const timer = setInterval(paintStill, 250);
      return () => clearInterval(timer);
    }

    // Animation state kept across phase/muted effect restarts so colour, spin
    // and spring stay continuous.
    const anim = animRef.current;
    const startMood = orbMood(phase, muted, session.level());
    setMood(startMood);
    let frame = 0;

    const tick = (now: number) => {
      frame = 0;
      const dt = anim.last === null ? 0 : Math.min(0.05, (now - anim.last) / 1000);
      anim.last = now;
      const level = session.level();
      const resolved = resolveOrbMood(phaseRef.current, mutedRef.current, level, now, anim.lastVoiceAt);
      anim.lastVoiceAt = resolved.lastVoiceAt;
      setMood(resolved.mood);
      const target = ORB_PALETTES[resolved.mood];
      const ease = 1 - Math.pow(0.002, dt);
      anim.pal.base = lerpRgb(anim.pal.base, target.base, ease);
      anim.pal.hi = lerpRgb(anim.pal.hi, target.hi, ease);
      anim.pal.accent = lerpRgb(anim.pal.accent, target.accent, ease);
      anim.pal.glow = lerpRgb(anim.pal.glow, target.glow, ease);
      anim.pal.part = lerpRgb(anim.pal.part, target.part, ease);
      anim.speed += (ORB_SPEEDS[resolved.mood] - anim.speed) * ease;
      anim.rot = (anim.rot + anim.speed * dt) % 360;
      anim.orbit += dt * (0.5 + anim.speed / 30);

      // P1 press: spring toward the pressed size, bounce on release.
      const p = press.current;
      const targetScale = p.down ? 0.93 : 1;
      p.velocity += (targetScale - p.scale) * 260 * dt;
      p.velocity *= Math.exp(-18 * dt);
      p.scale += p.velocity * dt;
      const loading = phaseRef.current === "connecting";
      anim.loaderAngle = (anim.loaderAngle + dt * 2.4) % (Math.PI * 2);
      if (loading) anim.reveal = 0;
      else if (phaseRef.current === "error") anim.reveal = 1;
      else anim.reveal = Math.min(1, anim.reveal + dt / 0.42);
      const grow = 1 - Math.pow(1 - anim.reveal, 3);
      const scale = p.scale * grow;

      if (ctx) {
        ctx.clearRect(0, 0, ORB_SIZE, ORB_SIZE);
        if (anim.reveal < 1) drawLoader(ctx, anim.pal, anim.loaderAngle, 1 - anim.reveal);
        if (!loading && grow > 0) {
          ctx.save();
          ctx.globalAlpha = grow;
          drawParticles(ctx, anim.pal, anim.orbit, false);
          ctx.save();
          ctx.translate(CX, CY);
          ctx.scale(scale, scale);
          ctx.translate(-CX, -CY);
          drawSphere(ctx, anim.pal, anim.rot);
          ctx.restore();
          drawParticles(ctx, anim.pal, anim.orbit, true);
          ctx.restore();
        }
        if (p.down && !loading) {
          ctx.beginPath();
          ctx.arc(CX, CY, R * p.scale, 0, Math.PI * 2);
          ctx.fillStyle = css(anim.pal.hi, 0.12);
          ctx.fill();
        }
      }
      frame = requestAnimationFrame(tick);
    };
    const startLoop = () => {
      if (!frame && !document.hidden) frame = requestAnimationFrame(tick);
    };
    const stopLoop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const onVisibility = () => (document.hidden ? stopLoop() : startLoop());
    document.addEventListener("visibilitychange", onVisibility);
    startLoop();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      stopLoop();
    };
  }, [session, phase, muted]);

  const initialMood: OrbMood = phase === "error" ? "error" : phase === "speaking" ? "assistant" : "idle";

  return (
    <button
      ref={button}
      type="button"
      className="voice-mode-orb"
      aria-label={label}
      title={title}
      data-mood={initialMood}
      data-visual={phase === "connecting" ? "loading" : "sphere"}
      data-pressed={pressed ? "true" : undefined}
      onClick={onActivate}
      onPointerDown={() => {
        press.current.down = true;
        setPressed(true);
      }}
      onPointerUp={endPress}
      onPointerCancel={endPress}
      onPointerLeave={() => {
        if (press.current.down) endPress();
      }}
    >
      <canvas ref={canvas} className="voice-mode-orb__canvas" width={CANVAS_SIZE} height={CANVAS_SIZE} aria-hidden />
    </button>
  );
}

// Persisted animation numbers, shared across effect restarts (module-level per
// component instance via a ref holder created lazily in the hook below).
interface OrbAnim {
  rot: number;
  speed: number;
  orbit: number;
  last: number | null;
  lastVoiceAt: number;
  loaderAngle: number;
  reveal: number;
  pal: OrbPalette;
}

function useOrbAnim(): { current: OrbAnim } {
  const ref = useRef<OrbAnim | null>(null);
  if (ref.current === null) {
    ref.current = {
      rot: 0,
      speed: ORB_SPEEDS.idle,
      orbit: 0,
      last: null,
      lastVoiceAt: -Infinity,
      loaderAngle: 0,
      reveal: 1,
      pal: {
        base: [...ORB_PALETTES.idle.base],
        hi: [...ORB_PALETTES.idle.hi],
        accent: [...ORB_PALETTES.idle.accent],
        glow: [...ORB_PALETTES.idle.glow],
        part: [...ORB_PALETTES.idle.part],
      },
    };
  }
  return ref as { current: OrbAnim };
}
