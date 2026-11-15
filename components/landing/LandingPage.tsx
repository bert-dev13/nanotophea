"use client"

import dynamic from "next/dynamic"
import { FinalCTA } from "@/components/landing/FinalCTA"
import { HeroSection } from "@/components/landing/HeroSection"
import { LandingFooter } from "@/components/landing/LandingFooter"
import { LandingNavbar } from "@/components/landing/LandingNavbar"
import { ResearchContext } from "@/components/landing/ResearchContext"
import { ResearchWorkflow } from "@/components/landing/ResearchWorkflow"

const MolecularCanvas = dynamic(
  () =>
    import("@/components/landing/MolecularCanvas").then((m) => ({
      default: m.MolecularCanvas,
    })),
  { ssr: false },
)

export function LandingPage() {
  return (
    <div
      className="lp relative min-h-screen bg-[var(--lp-paper)] text-[var(--lp-ink)] selection:bg-emerald-500/30 selection:text-emerald-200 transition-colors duration-300"
      id="top"
    >
      {/* Noncritical decorative canvas — deferred until after first paint */}
      <MolecularCanvas />

      {/* Atmospheric Ambient Glow Orbs */}
      <div
        className="login-orb-1 pointer-events-none fixed -left-20 -top-20 h-[36rem] w-[36rem] rounded-full bg-emerald-500/15 blur-[140px]"
        aria-hidden
      />
      <div
        className="login-orb-2 pointer-events-none fixed -bottom-32 -right-20 h-[38rem] w-[38rem] rounded-full bg-teal-500/14 blur-[150px]"
        aria-hidden
      />
      <div
        className="login-orb-3 pointer-events-none fixed top-1/3 left-1/2 -translate-x-1/2 h-[28rem] w-[28rem] rounded-full bg-cyan-600/10 blur-[130px]"
        aria-hidden
      />

      {/* High-tech Nano Grid Texture Overlay */}
      <div className="login-grid-bg pointer-events-none fixed inset-0 z-0 opacity-70" aria-hidden />

      <a className="lp-skip" href="#main">
        Skip to content
      </a>

      <div className="relative z-10">
        <LandingNavbar />
        <main id="main">
          <HeroSection />
          <ResearchContext />
          <ResearchWorkflow />
          <FinalCTA />
        </main>
        <LandingFooter />
      </div>
    </div>
  )
}
