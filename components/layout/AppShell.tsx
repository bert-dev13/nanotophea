"use client"

import dynamic from "next/dynamic"
import { Suspense, useEffect, useState, type ReactNode } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { AuthProvider, useAuth } from "@/components/providers/AuthProvider"
import { LandingPage } from "@/components/landing/LandingPage"
import { BrandLogo } from "@/components/brand/BrandLogo"
import { HubBootSkeleton } from "@/components/layout/HubBootSkeleton"
import { AuthenticatedShell } from "@/components/layout/AuthenticatedShell"
import { readUiAuthHint } from "@/lib/auth/uiHint"

const LoginScreen = dynamic(
  () => import("@/components/auth/LoginScreen").then((m) => ({ default: m.LoginScreen })),
  {
    ssr: false,
    loading: () => <LoadingBrand label="Loading sign-in..." />,
  },
)

function LoadingBrand({ label }: { label: string }) {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-[var(--background)] text-[var(--foreground)]">
      <div className="login-pulse-ring rounded-2xl border border-emerald-500/30 bg-[var(--surface)] p-3 shadow-xl">
        <BrandLogo size="lg" />
      </div>
      <p className="text-sm font-medium text-[var(--muted-foreground)]">{label}</p>
    </div>
  )
}

function Gate({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const search = useSearchParams()
  const router = useRouter()
  const { user, loading } = useAuth()
  const signingIn = search.get("signin") === "1"
  const isPublicLanding = pathname === "/" && !signingIn

  // Defer auth-hint branching until after mount so SSR HTML matches the first client render.
  const [hydrated, setHydrated] = useState(false)
  const [authHint, setAuthHint] = useState(false)

  useEffect(() => {
    setHydrated(true)
    setAuthHint(readUiAuthHint())
  }, [])

  useEffect(() => {
    if (hydrated) setAuthHint(readUiAuthHint())
  }, [hydrated, user, loading])

  useEffect(() => {
    if (user && signingIn && pathname === "/") router.replace("/")
  }, [user, signingIn, pathname, router])

  // Pre-hydration: stable tree (no cookie reads).
  if (!hydrated) {
    if (isPublicLanding) return <LandingPage />
    if (pathname === "/" && signingIn) return <LoginScreen />
    return <HubBootSkeleton />
  }

  if (isPublicLanding && !user && !loading) return <LandingPage />
  if (isPublicLanding && !user && loading && !authHint) return <LandingPage />

  if (loading) {
    if (pathname === "/" && signingIn) return <LoginScreen />
    if (authHint || pathname !== "/") {
      return <HubBootSkeleton label="Restoring your session…" />
    }
    return <LandingPage />
  }

  if (!user && pathname === "/" && !signingIn) return <LandingPage />
  if (!user) return <LoginScreen />
  return <AuthenticatedShell>{children}</AuthenticatedShell>
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <AuthProvider>
      <Suspense fallback={<LandingPage />}>
        <Gate>{children}</Gate>
      </Suspense>
    </AuthProvider>
  )
}
