'use client'

/**
 * NewYear2027
 * ═══════════
 * Self-contained New Year 2027 feature for the login page.
 *
 * States
 *   • countdown  — floating frosted-glass pill below the card (before 2027-01-01 00:00 +03:00)
 *   • fireworks  — full-screen celebration overlay (Jan 1–4, first visit only)
 *   • expired    — renders nothing (after Jan 4, 2027 23:59:59 +03:00)
 *
 * Preview params  (no clock change needed):
 *   ?preview2027=countdown
 *   ?preview2027=fireworks
 *
 * Zero external dependencies · zero API calls · zero DB writes.
 * Respects prefers-reduced-motion · cleans up all timers/rAF on unmount.
 * Tracks first-visit in localStorage key: chambu_nye_2027_seen
 */

import {
  useEffect,
  useRef,
  useState,
  useCallback,
} from 'react'

/* ─────────────────────────── time constants (+03:00) ──────────────────── */
const NYE_MS   = Date.UTC(2026, 11, 31, 21, 0, 0)   // 2027-01-01 00:00:00 +03
const END_MS   = Date.UTC(2027,  0,  4, 21, 0, 0)   // 2027-01-05 00:00:00 +03 (expire after Jan 4)
const LS_KEY   = 'chambu_nye_2027_seen'

/**
 * NYE_SEASON — true when the current time falls within the party hat window
 * (countdown start → Jan 4 end). Evaluated once at module load time, which
 * is fine because the page does a full navigation outside this range.
 * Login page imports this to decide whether to show the party hat on the panda.
 */
export const NYE_SEASON =
  typeof window !== 'undefined'
    ? Date.now() < END_MS
    : false

/* ─────────────────────────── types ───────────────────────────────────── */
type FeatureState = 'countdown' | 'fireworks' | 'expired'

interface TimeLeft {
  days: number
  hours: number
  minutes: number
  seconds: number
}

/* ─────────────────────────── helpers ─────────────────────────────────── */
function getTimeLeft(now: number): TimeLeft {
  const diff = Math.max(0, NYE_MS - now)
  return {
    days:    Math.floor(diff / 86_400_000),
    hours:   Math.floor((diff % 86_400_000) / 3_600_000),
    minutes: Math.floor((diff % 3_600_000)  /    60_000),
    seconds: Math.floor((diff %    60_000)  /     1_000),
  }
}

function pad2(n: number) {
  return String(n).padStart(2, '0')
}

function resolveState(now: number, preview: string | null): FeatureState {
  if (preview === 'countdown') return 'countdown'
  if (preview === 'fireworks') return 'fireworks'
  if (now >= END_MS) return 'expired'
  if (now >= NYE_MS) {
    if (typeof window !== 'undefined' && localStorage.getItem(LS_KEY)) return 'expired'
    return 'fireworks'
  }
  return 'countdown'
}

/* ═══════════════════════════════════════════════════════════════════════
   FIREWORKS ENGINE
   ═══════════════════════════════════════════════════════════════════════ */
interface Particle {
  x: number; y: number
  vx: number; vy: number
  alpha: number
  decay: number
  radius: number
  color: string
  trail: boolean
  twinkle: boolean
  twinklePhase: number
}

interface Rocket {
  x: number; y: number
  vy: number
  color: string
  trail: Array<{ x: number; y: number; alpha: number }>
  burst: boolean
}

const PALETTE = ['#FCD34D', '#F59E0B', '#10B981', '#6EE7B7', '#FFFBEB', '#D97706', '#34D399', '#DC2626', '#EF4444']

function randomColor() {
  return PALETTE[Math.floor(Math.random() * PALETTE.length)]
}

function createRocket(W: number, H: number): Rocket {
  return {
    x: W * (0.15 + Math.random() * 0.70),
    y: H,
    vy: -(H * 0.012 + Math.random() * H * 0.006),
    color: randomColor(),
    trail: [],
    burst: false,
  }
}

function burst(rocket: Rocket): Particle[] {
  const count = 80 + Math.floor(Math.random() * 60)
  const particles: Particle[] = []
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4
    const speed = 2.5 + Math.random() * 4.5
    particles.push({
      x: rocket.x,
      y: rocket.y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      alpha: 1,
      decay: 0.012 + Math.random() * 0.016,
      radius: 1.6 + Math.random() * 2.0,
      color: Math.random() < 0.3 ? '#FFFBEB' : rocket.color,
      trail: false,
      twinkle: Math.random() < 0.4,
      twinklePhase: Math.random() * Math.PI * 2,
    })
  }
  // central bloom
  for (let i = 0; i < 12; i++) {
    particles.push({
      x: rocket.x, y: rocket.y,
      vx: (Math.random() - 0.5) * 1.5,
      vy: (Math.random() - 0.5) * 1.5,
      alpha: 1,
      decay: 0.025,
      radius: 4 + Math.random() * 4,
      color: rocket.color,
      trail: false,
      twinkle: false,
      twinklePhase: 0,
    })
  }
  return particles
}

function useFireworks(canvasRef: React.RefObject<HTMLCanvasElement | null>, active: boolean, reduced: boolean) {
  const stateRef = useRef<{
    rockets: Rocket[]
    particles: Particle[]
    frame: number
    phase: 'volley' | 'ambient' | 'fade'
    phaseStart: number
    globalAlpha: number
    lastRocket: number
  }>({
    rockets: [],
    particles: [],
    frame: 0,
    phase: 'volley',
    phaseStart: Date.now(),
    globalAlpha: 1,
    lastRocket: 0,
  })

  useEffect(() => {
    if (!active || reduced) return

    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const dpr = window.devicePixelRatio || 1

    function resize() {
      if (!canvas) return
      canvas.width  = canvas.offsetWidth  * dpr
      canvas.height = canvas.offsetHeight * dpr
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()

    const ro = new ResizeObserver(resize)
    ro.observe(canvas)

    const s = stateRef.current
    s.phase      = 'volley'
    s.phaseStart = Date.now()
    s.globalAlpha = 1
    s.rockets    = []
    s.particles  = []
    s.lastRocket = 0

    // initial volley
    const W = canvas.offsetWidth
    const H = canvas.offsetHeight
    for (let i = 0; i < 6; i++) {
      const r = createRocket(W, H)
      r.y = H - i * (H / 10)
      s.rockets.push(r)
    }

    let rafId = 0

    function tick() {
      if (!canvas || !ctx) return
      const W = canvas.offsetWidth
      const H = canvas.offsetHeight
      const now = Date.now()
      const elapsed = now - s.phaseStart

      /* ── phase transitions ── */
      if (s.phase === 'volley'  && elapsed > 3000) { s.phase = 'ambient'; s.phaseStart = now }
      if (s.phase === 'ambient' && elapsed > 5000) { s.phase = 'fade';    s.phaseStart = now }
      if (s.phase === 'fade'    && elapsed > 2000) return // done

      if (s.phase === 'fade') {
        s.globalAlpha = Math.max(0, 1 - elapsed / 2000)
      }

      /* ── spawn rockets ── */
      const spawnRate = s.phase === 'volley' ? 600 : 1400
      if (now - s.lastRocket > spawnRate && s.phase !== 'fade') {
        s.rockets.push(createRocket(W, H))
        s.lastRocket = now
      }

      /* ── clear ── */
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
      ctx.fillStyle = 'rgba(6,24,19,0.22)'
      ctx.fillRect(0, 0, W, H)

      ctx.globalCompositeOperation = 'lighter'
      ctx.globalAlpha = s.globalAlpha

      /* ── rockets ── */
      for (let i = s.rockets.length - 1; i >= 0; i--) {
        const r = s.rockets[i]
        r.trail.push({ x: r.x, y: r.y, alpha: 0.8 })
        if (r.trail.length > 12) r.trail.shift()

        r.trail.forEach((pt, idx) => {
          ctx.beginPath()
          ctx.arc(pt.x, pt.y, 1.5, 0, Math.PI * 2)
          ctx.fillStyle = r.color
          ctx.globalAlpha = s.globalAlpha * pt.alpha * (idx / r.trail.length) * 0.6
          ctx.fill()
        })
        ctx.globalAlpha = s.globalAlpha

        r.y += r.vy
        r.vy += 0.07  // gravity

        if (r.vy >= 0 || r.y < H * 0.15) {
          s.particles.push(...burst(r))
          s.rockets.splice(i, 1)
        }
      }

      /* ── particles ── */
      s.particles.forEach(p => {
        p.x  += p.vx
        p.y  += p.vy
        p.vy += 0.055
        p.vx *= 0.985
        p.vy *= 0.985
        p.alpha -= p.decay

        if (p.twinkle) {
          p.twinklePhase += 0.25
          const flicker = 0.5 + 0.5 * Math.sin(p.twinklePhase)
          ctx.globalAlpha = s.globalAlpha * Math.max(0, p.alpha) * flicker
        } else {
          ctx.globalAlpha = s.globalAlpha * Math.max(0, p.alpha)
        }

        ctx.beginPath()
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2)
        ctx.fillStyle = p.color
        ctx.fill()
      })

      s.particles = s.particles.filter(p => p.alpha > 0)
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'

      rafId = requestAnimationFrame(tick)
    }

    rafId = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(rafId)
      ro.disconnect()
    }
  }, [active, reduced, canvasRef])
}

/* label colours cycle: emerald · crimson · gold · emerald */
const LABEL_COLORS: Record<string, string> = {
  D: '#10B981',
  H: '#DC2626',
  M: '#F59E0B',
  S: '#10B981',
}

/* ═══════════════════════════════════════════════════════════════════════
   DIGIT TILE  (smooth vertical slide on change)
   ═══════════════════════════════════════════════════════════════════════ */
function DigitTile({ value, label }: { value: string; label: string }) {
  const [displayed, setDisplayed]   = useState(value)
  const [animating, setAnimating]   = useState(false)
  const prevRef                      = useRef(value)
  const timerRef                     = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (value !== prevRef.current) {
      prevRef.current = value
      setAnimating(true)
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        setDisplayed(value)
        setAnimating(false)
      }, 160)
    }
  }, [value])

  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current) }, [])

  return (
    <div className="flex flex-col items-center gap-0.5">
      <div
        className="relative overflow-hidden w-9 h-9 rounded-lg flex items-center justify-center"
        style={{ background: 'rgba(255,255,255,0.72)', boxShadow: '0 1px 4px rgba(0,0,0,0.07)' }}
      >
        {/* outgoing digit slides up */}
        {animating && (
          <span
            className="absolute inset-0 flex items-center justify-center text-sm font-semibold text-slate-900 tabular-nums"
            style={{ animation: 'digitOut 0.18s ease-in forwards' }}
          >
            {displayed}
          </span>
        )}
        {/* incoming digit slides in from below */}
        <span
          className="absolute inset-0 flex items-center justify-center text-sm font-semibold text-slate-900 tabular-nums"
          style={{ animation: animating ? 'digitIn 0.18s ease-out forwards' : 'none' }}
        >
          {animating ? value : displayed}
        </span>
      </div>
      <span className="text-[9px] font-medium tracking-widest uppercase" style={{ color: LABEL_COLORS[label] ?? '#10B981' }}>
        {label}
      </span>
    </div>
  )
}

/* ═══════════════════════════════════════════════════════════════════════
   COUNTDOWN PILL
   ═══════════════════════════════════════════════════════════════════════ */
function CountdownPill({ onExpire }: { onExpire: () => void }) {
  const [tl, setTl] = useState<TimeLeft>(() => getTimeLeft(Date.now()))
  const intervalRef  = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    intervalRef.current = setInterval(() => {
      const now = Date.now()
      if (now >= NYE_MS) {
        clearInterval(intervalRef.current!)
        onExpire()
        return
      }
      setTl(getTimeLeft(now))
    }, 1000)
    return () => { if (intervalRef.current) clearInterval(intervalRef.current) }
  }, [onExpire])

  const shimmerKeyframes = `
    @keyframes goldShimmer {
      0%   { background-position: -200% center; }
      100% { background-position:  200% center; }
    }
    @keyframes pulseDot {
      0%,100% { opacity: 1;    transform: scale(1);    }
      50%     { opacity: 0.50; transform: scale(0.72); }
    }
    @keyframes digitOut {
      from { transform: translateY(0);    opacity: 1; }
      to   { transform: translateY(-60%); opacity: 0; }
    }
    @keyframes digitIn {
      from { transform: translateY(60%);  opacity: 0; }
      to   { transform: translateY(0);    opacity: 1; }
    }
  `

  return (
    <>
      <style>{shimmerKeyframes}</style>
      {/*
        Outer wrapper — provides the 1.5 px festive gradient hairline border
        via a padding:1.5px + background gradient trick (no box-shadow hack needed).
      */}
      <div
        className="mt-4 w-full rounded-2xl"
        style={{
          padding: '1.5px',
          background: 'linear-gradient(105deg, #DC2626 0%, #F59E0B 35%, #FCD34D 50%, #10B981 75%, #DC2626 100%)',
          backgroundSize: '300% 100%',
          animation: 'goldShimmer 5s ease-in-out infinite',
        }}
      >
      <div
        className="w-full flex items-center justify-between gap-3 px-4 py-2.5 rounded-[14px]"
        style={{
          background: 'rgba(255,255,255,0.84)',
          backdropFilter: 'blur(14px)',
          WebkitBackdropFilter: 'blur(14px)',
          boxShadow: '0 2px 12px rgba(220,38,38,0.07), 0 1px 2px rgba(0,0,0,0.04)',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        {/* gold shimmer sweep overlay */}
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: 0,
            backgroundImage: 'linear-gradient(105deg, transparent 30%, rgba(252,211,77,0.14) 48%, rgba(220,38,38,0.07) 52%, transparent 68%)',
            backgroundSize: '300% 100%',
            animation: 'goldShimmer 4.5s ease-in-out infinite',
            pointerEvents: 'none',
          }}
        />

        {/* left: dot + label + holly */}
        <div className="flex items-center gap-2 shrink-0">
          {/* crimson-to-gold pulsing dot */}
          <span
            aria-hidden="true"
            style={{
              display: 'inline-block',
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: 'linear-gradient(135deg, #DC2626, #F59E0B)',
              animation: 'pulseDot 1.6s ease-in-out infinite',
              flexShrink: 0,
            }}
          />
          <span
            className="text-[10px] font-semibold tracking-[0.14em] uppercase"
            style={{ color: '#6B7280' }}
          >
            2027 in
          </span>
          {/* subtle holly — two leaves + berry, all inline SVG, never awkward */}
          <svg
            aria-hidden="true"
            viewBox="0 0 18 14"
            width="14"
            height="11"
            fill="none"
            style={{ flexShrink: 0, opacity: 0.80 }}
          >
            {/* left leaf */}
            <path d="M2 10 C0 7, 3 3, 7 5 C5 7, 3 10, 2 10Z" fill="#10B981" />
            {/* right leaf */}
            <path d="M16 10 C18 7, 15 3, 11 5 C13 7, 15 10, 16 10Z" fill="#059669" />
            {/* berry */}
            <circle cx="9" cy="5" r="2.5" fill="#DC2626" />
            <circle cx="8.4" cy="4.3" r="0.8" fill="rgba(255,255,255,0.45)" />
          </svg>
        </div>

        {/* right: digit tiles */}
        <div className="flex items-center gap-1.5">
          <DigitTile value={pad2(tl.days)}    label="D" />
          <Colon />
          <DigitTile value={pad2(tl.hours)}   label="H" />
          <Colon />
          <DigitTile value={pad2(tl.minutes)} label="M" />
          <Colon />
          <DigitTile value={pad2(tl.seconds)} label="S" />
        </div>
      </div>
      </div>
    </>
  )
}

function Colon() {
  return (
    <span
      className="text-xs font-bold pb-3 select-none"
      style={{ color: 'rgba(245,158,11,0.60)' }}
    >
      ·
    </span>
  )
}

/* ═══════════════════════════════════════════════════════════════════════
   CELEBRATION OVERLAY
   ═══════════════════════════════════════════════════════════════════════ */
function CelebrationOverlay({
  onDismiss,
  preview,
}: {
  onDismiss: () => void
  preview: boolean
}) {
  const canvasRef      = useRef<HTMLCanvasElement>(null)
  const [visible, setVisible] = useState(false)
  const [replay,  setReplay]  = useState(0)
  const reduced = useRef(
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ).current

  /* mount fade-in */
  useEffect(() => {
    const t = setTimeout(() => setVisible(true), 30)
    return () => clearTimeout(t)
  }, [])

  useFireworks(canvasRef, visible, reduced)

  /* Esc / backdrop dismiss */
  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') handleDismiss() }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  })

  function handleDismiss() {
    if (!preview) {
      try { localStorage.setItem(LS_KEY, '1') } catch {}
    }
    onDismiss()
  }

  function handleReplay() {
    setReplay(r => r + 1)
  }

  // key on replay so the canvas hook re-mounts
  const canvasKey = `fw-${replay}`

  const overlayKeyframes = `
    @keyframes cardRise {
      from { opacity: 0; transform: translateY(28px) scale(0.96); }
      to   { opacity: 1; transform: translateY(0)    scale(1);    }
    }
    @keyframes sheenSweep {
      0%   { background-position: -200% center; }
      100% { background-position:  200% center; }
    }
    @keyframes floatBadge {
      0%,100% { transform: translateY(0) rotate(-3deg); }
      50%     { transform: translateY(-5px) rotate(2deg); }
    }
  `

  return (
    <>
      <style>{overlayKeyframes}</style>
      {/* scrim */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Happy New Year 2027"
        onClick={handleDismiss}
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 9999,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '1rem',
          background: 'rgba(6,24,19,0.72)',
          backdropFilter: 'blur(8px)',
          WebkitBackdropFilter: 'blur(8px)',
          opacity: visible ? 1 : 0,
          transition: 'opacity 0.4s ease',
        }}
      >
        {/* canvas */}
        <canvas
          key={canvasKey}
          ref={canvasRef}
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            pointerEvents: 'none',
          }}
        />

        {/* centerpiece card */}
        <div
          onClick={e => e.stopPropagation()}
          style={{
            position: 'relative',
            zIndex: 1,
            width: '100%',
            maxWidth: 360,
            borderRadius: 24,
            background: 'rgba(255,255,255,0.09)',
            backdropFilter: 'blur(20px)',
            WebkitBackdropFilter: 'blur(20px)',
            border: '1px solid rgba(252,211,77,0.30)',
            boxShadow: '0 20px 60px rgba(0,0,0,0.45), 0 0 0 1px rgba(16,185,129,0.15) inset',
            padding: '2rem 1.75rem 1.75rem',
            textAlign: 'center',
            animation: visible ? 'cardRise 0.55s cubic-bezier(0.34,1.4,0.64,1) forwards' : 'none',
            opacity: visible ? 1 : 0,
          }}
        >
          {/* floating badge */}
          <div
            aria-hidden="true"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 52,
              height: 52,
              borderRadius: 16,
              background: 'linear-gradient(135deg, #0f172a 60%, #1a3a2a)',
              border: '1px solid rgba(252,211,77,0.35)',
              boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
              marginBottom: '1rem',
              animation: 'floatBadge 3s ease-in-out infinite',
            }}
          >
            {/* Chambu-style "C" emblem */}
            <svg viewBox="0 0 32 32" width="28" height="28" fill="none">
              <path
                d="M22 10.5a8 8 0 1 0 0 11"
                stroke="#10B981"
                strokeWidth="3"
                strokeLinecap="round"
              />
              <circle cx="23.5" cy="8.5" r="2" fill="#FCD34D" />
              <circle cx="23.5" cy="23.5" r="2" fill="#FCD34D" />
            </svg>
          </div>

          {/* 2027 numerals with sheen */}
          <div
            style={{
              fontSize: 'clamp(4rem, 15vw, 5.5rem)',
              fontWeight: 800,
              lineHeight: 1,
              letterSpacing: '-0.03em',
              backgroundImage: 'linear-gradient(90deg, #10B981 0%, #6EE7B7 25%, #FCD34D 50%, #F59E0B 75%, #10B981 100%)',
              backgroundSize: '300% 100%',
              WebkitBackgroundClip: 'text',
              WebkitTextFillColor: 'transparent',
              backgroundClip: 'text',
              animation: 'sheenSweep 3.2s linear infinite',
              marginBottom: '0.5rem',
            }}
          >
            2027
          </div>

          {/* headline */}
          <h2
            style={{
              margin: '0 0 0.5rem',
              fontSize: '1.3rem',
              fontWeight: 700,
              color: '#FFFBEB',
              letterSpacing: '-0.01em',
            }}
          >
            Happy New Year 🎉
          </h2>

          {/* warm line */}
          <p
            style={{
              margin: '0 0 1.75rem',
              fontSize: '0.8rem',
              lineHeight: 1.6,
              color: 'rgba(255,251,235,0.70)',
              maxWidth: 290,
              marginLeft: 'auto',
              marginRight: 'auto',
            }}
          >
            Wishing you smooth shifts, happy customers, and a massive year
            ahead&nbsp;— from&nbsp;Chambu&nbsp;Digital.
          </p>

          {/* primary CTA */}
          <button
            onClick={handleDismiss}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.4rem',
              width: '100%',
              height: 44,
              borderRadius: 12,
              background: 'linear-gradient(135deg, #10B981, #059669)',
              border: 'none',
              color: '#fff',
              fontSize: '0.875rem',
              fontWeight: 600,
              cursor: 'pointer',
              boxShadow: '0 4px 14px rgba(16,185,129,0.4)',
              marginBottom: '0.75rem',
              transition: 'filter 0.15s ease, transform 0.1s ease',
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.filter = 'brightness(1.1)' }}
            onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.filter = 'brightness(1)' }}
            onMouseDown={e  => { (e.currentTarget as HTMLButtonElement).style.transform = 'scale(0.97)' }}
            onMouseUp={e    => { (e.currentTarget as HTMLButtonElement).style.transform = 'scale(1)' }}
          >
            Sign in to 2027
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M2 7h10M8 3l4 4-4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </button>

          {/* ghost replay */}
          <button
            onClick={handleReplay}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem',
              height: 36,
              paddingLeft: '1rem',
              paddingRight: '1rem',
              borderRadius: 20,
              background: 'transparent',
              border: '1px solid rgba(255,251,235,0.20)',
              color: 'rgba(255,251,235,0.60)',
              fontSize: '0.78rem',
              fontWeight: 500,
              cursor: 'pointer',
              transition: 'border-color 0.15s, color 0.15s',
            }}
            onMouseEnter={e => {
              const b = e.currentTarget as HTMLButtonElement
              b.style.borderColor = 'rgba(252,211,77,0.45)'
              b.style.color = 'rgba(255,251,235,0.9)'
            }}
            onMouseLeave={e => {
              const b = e.currentTarget as HTMLButtonElement
              b.style.borderColor = 'rgba(255,251,235,0.20)'
              b.style.color = 'rgba(255,251,235,0.60)'
            }}
          >
            <svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true">
              <path d="M11 6.5A4.5 4.5 0 1 1 6.5 2a4.47 4.47 0 0 1 3.09 1.22" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
              <path d="M9.5 1v2.5H12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            Replay
          </button>
        </div>
      </div>
    </>
  )
}

/* ═══════════════════════════════════════════════════════════════════════
   ROOT EXPORT
   ═══════════════════════════════════════════════════════════════════════ */
export function NewYear2027() {
  const [state, setState] = useState<FeatureState | null>(null)
  const [preview, setPreview] = useState(false)
  const reduced = useRef(
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ).current

  useEffect(() => {
    const params  = new URLSearchParams(window.location.search)
    const param   = params.get('preview2027')
    const isPreview = param === 'countdown' || param === 'fireworks'
    setPreview(isPreview)
    setState(resolveState(Date.now(), param))
  }, [])

  const handleExpire = useCallback(() => {
    // countdown rolled over to fireworks at midnight
    if (!localStorage.getItem(LS_KEY)) {
      setState('fireworks')
    } else {
      setState('expired')
    }
  }, [])

  const handleDismiss = useCallback(() => {
    setState('expired')
  }, [])

  if (state === null || state === 'expired') return null

  if (state === 'fireworks') {
    return (
      <CelebrationOverlay
        onDismiss={handleDismiss}
        preview={preview}
      />
    )
  }

  /* countdown */
  if (reduced) {
    // minimal static pill for reduced-motion users, no animations
    const tl = getTimeLeft(Date.now())
    return (
      <div
        className="mt-4 w-full flex items-center justify-between gap-3 px-4 py-2.5 rounded-2xl"
        style={{
          background: 'rgba(255,255,255,0.80)',
          border: '1px solid rgba(167,243,208,0.70)',
          boxShadow: '0 2px 12px rgba(16,185,129,0.08)',
        }}
      >
        <span className="text-[10px] font-semibold tracking-widest uppercase text-gray-500">
          2027 in
        </span>
        <span className="text-sm font-semibold text-slate-900 tabular-nums">
          {pad2(tl.days)}d {pad2(tl.hours)}h {pad2(tl.minutes)}m {pad2(tl.seconds)}s
        </span>
      </div>
    )
  }

  return <CountdownPill onExpire={handleExpire} />
}
