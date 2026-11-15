"use client"

import { useEffect, useRef, useState } from "react"

interface MolecularParticle {
  x: number
  y: number
  vx: number
  vy: number
  radius: number
  color: string
  alpha: number
}

/**
 * Decorative particle field for the landing page.
 * Starts after idle so it never competes with first paint / LCP.
 */
export function MolecularCanvas() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const mouseRef = useRef<{ x: number; y: number }>({ x: -1000, y: -1000 })
  const [enabled, setEnabled] = useState(false)

  useEffect(() => {
    if (typeof window === "undefined") return
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return

    let idleId: number | undefined
    let timeoutId: ReturnType<typeof setTimeout> | undefined

    const start = () => setEnabled(true)

    if ("requestIdleCallback" in window) {
      idleId = window.requestIdleCallback(start, { timeout: 1200 })
    } else {
      timeoutId = setTimeout(start, 200)
    }

    return () => {
      if (idleId !== undefined && "cancelIdleCallback" in window) {
        window.cancelIdleCallback(idleId)
      }
      if (timeoutId !== undefined) clearTimeout(timeoutId)
    }
  }, [])

  useEffect(() => {
    if (!enabled) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext("2d", { alpha: true })
    if (!ctx) return

    let animationFrameId = 0
    let width = (canvas.width = window.innerWidth)
    let height = (canvas.height = window.innerHeight)
    let running = true

    const handleResize = () => {
      width = canvas.width = window.innerWidth
      height = canvas.height = window.innerHeight
    }

    const handleMouseMove = (e: MouseEvent) => {
      mouseRef.current = { x: e.clientX, y: e.clientY }
    }

    const handleMouseLeave = () => {
      mouseRef.current = { x: -1000, y: -1000 }
    }

    const handleVisibility = () => {
      running = document.visibilityState === "visible"
      if (running) animationFrameId = requestAnimationFrame(render)
    }

    window.addEventListener("resize", handleResize)
    window.addEventListener("mousemove", handleMouseMove)
    document.addEventListener("mouseleave", handleMouseLeave)
    document.addEventListener("visibilitychange", handleVisibility)

    const density = Math.min(48, Math.floor((width * height) / 28000))
    const particles: MolecularParticle[] = []
    const palette = [
      "rgba(45, 212, 191,",
      "rgba(16, 185, 129,",
      "rgba(56, 189, 248,",
      "rgba(52, 211, 153,",
    ]

    for (let i = 0; i < density; i++) {
      particles.push({
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 0.45,
        vy: (Math.random() - 0.5) * 0.45,
        radius: Math.random() * 1.8 + 1.2,
        color: palette[Math.floor(Math.random() * palette.length)],
        alpha: Math.random() * 0.45 + 0.35,
      })
    }

    const render = () => {
      if (!running) return
      ctx.clearRect(0, 0, width, height)

      const isLight = document.documentElement.getAttribute("data-theme") === "light"
      const linkDist = 120

      for (let i = 0; i < particles.length; i++) {
        for (let j = i + 1; j < particles.length; j++) {
          const dx = particles[i].x - particles[j].x
          const dy = particles[i].y - particles[j].y
          const dist = Math.sqrt(dx * dx + dy * dy)
          if (dist < linkDist) {
            const alpha = (1 - dist / linkDist) * (isLight ? 0.28 : 0.16)
            ctx.strokeStyle = isLight
              ? `rgba(5, 150, 105, ${alpha})`
              : `rgba(45, 212, 191, ${alpha})`
            ctx.lineWidth = isLight ? 1 : 0.8
            ctx.beginPath()
            ctx.moveTo(particles[i].x, particles[i].y)
            ctx.lineTo(particles[j].x, particles[j].y)
            ctx.stroke()
          }
        }

        const mdx = particles[i].x - mouseRef.current.x
        const mdy = particles[i].y - mouseRef.current.y
        const mDist = Math.sqrt(mdx * mdx + mdy * mdy)
        if (mDist < 150) {
          const mAlpha = (1 - mDist / 150) * (isLight ? 0.45 : 0.35)
          ctx.strokeStyle = isLight
            ? `rgba(13, 148, 136, ${mAlpha})`
            : `rgba(52, 211, 153, ${mAlpha})`
          ctx.lineWidth = 1.1
          ctx.beginPath()
          ctx.moveTo(particles[i].x, particles[i].y)
          ctx.lineTo(mouseRef.current.x, mouseRef.current.y)
          ctx.stroke()
        }
      }

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i]
        p.x += p.vx
        p.y += p.vy

        if (p.x < 0) p.x = width
        else if (p.x > width) p.x = 0
        if (p.y < 0) p.y = height
        else if (p.y > height) p.y = 0

        ctx.fillStyle = isLight
          ? `rgba(5, 150, 105, ${p.alpha * 0.95})`
          : `${p.color} ${p.alpha})`
        ctx.beginPath()
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2)
        ctx.fill()
      }

      animationFrameId = requestAnimationFrame(render)
    }

    animationFrameId = requestAnimationFrame(render)

    return () => {
      running = false
      cancelAnimationFrame(animationFrameId)
      window.removeEventListener("resize", handleResize)
      window.removeEventListener("mousemove", handleMouseMove)
      document.removeEventListener("mouseleave", handleMouseLeave)
      document.removeEventListener("visibilitychange", handleVisibility)
    }
  }, [enabled])

  if (!enabled) return null

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none fixed inset-0 z-0 h-full w-full opacity-60"
      aria-hidden
    />
  )
}
