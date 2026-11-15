"use client"

import { useState, type ReactNode } from "react"
import { usePathname } from "next/navigation"
import { AppHeader } from "@/components/layout/AppHeader"
import { AppNav } from "@/components/layout/AppNav"
import { AppFooter } from "@/components/layout/AppFooter"
import { StudyProvider } from "@/components/providers/StudyProvider"
import { ResearchAssistantProvider } from "@/components/ai/research-assistant"
import { WorkflowStatusProvider } from "@/components/study/WorkflowStatus"

/**
 * Authenticated workspace chrome. Kept in its own module so the public landing
 * path does not eagerly pull study/AI providers into the first paint graph.
 */
export function AuthenticatedShell({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const assistant = pathname.includes("/assistant")
  const [mobileOpen, setMobileOpen] = useState(false)

  return (
    <StudyProvider>
      <WorkflowStatusProvider>
        <ResearchAssistantProvider>
          <div
            className={`nano-shell nano-shell--in relative flex min-h-screen bg-[var(--background)] text-[var(--foreground)] selection:bg-emerald-500/30 selection:text-emerald-200 ${
              assistant ? "nano-shell--workspace" : ""
            }`}
          >
            <div
              className="login-orb-1 pointer-events-none fixed -left-20 -top-20 h-[36rem] w-[36rem] rounded-full bg-emerald-500/10 blur-[150px]"
              aria-hidden
            />
            <div
              className="login-orb-2 pointer-events-none fixed -bottom-32 -right-20 h-[38rem] w-[38rem] rounded-full bg-teal-500/10 blur-[160px]"
              aria-hidden
            />
            <div className="login-grid-bg pointer-events-none fixed inset-0 z-0 opacity-40" aria-hidden />

            <AppNav
              mobileOpen={mobileOpen}
              onCloseMobile={() => setMobileOpen(false)}
            />

            <div className={`relative z-10 flex min-w-0 flex-1 flex-col ${assistant ? "min-h-0" : ""}`}>
              <AppHeader onOpenMobileNav={() => setMobileOpen(true)} />
              <main
                className={
                  assistant
                    ? "nano-assistant-main"
                    : "nano-main-in flex-1 w-full px-4 sm:px-6 lg:px-8 py-6"
                }
              >
                {children}
              </main>
              {assistant ? null : <AppFooter />}
            </div>
          </div>
        </ResearchAssistantProvider>
      </WorkflowStatusProvider>
    </StudyProvider>
  )
}
