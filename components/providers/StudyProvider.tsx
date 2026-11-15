"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import type { Study, StudyMember } from "@/lib/domain/models"
import { useAuth } from "@/components/providers/AuthProvider"
import {
  createStudy,
  ensureOwnerMembership,
  getStudyMember,
  listStudiesForUser,
  updateStudy,
} from "@/lib/repositories/studyRepository"
import type { CreateStudyInput, UpdateStudyInput } from "@/lib/domain/models"
import { toUserFacingError } from "@/lib/errors/userFacing"

const ACTIVE_STUDY_KEY = "nanotophea.activeStudyId"

interface StudyContextValue {
  studies: Study[]
  activeStudy: Study | null
  membership: StudyMember | null
  loading: boolean
  error: string | null
  refreshStudies: () => Promise<void>
  selectStudy: (studyId: string) => Promise<void>
  createNewStudy: (input: CreateStudyInput) => Promise<Study>
  updateActiveStudy: (input: UpdateStudyInput) => Promise<void>
  deleteStudyById: (studyId: string) => Promise<void>
}

const StudyContext = createContext<StudyContextValue | null>(null)

function clearActiveStudyStorage() {
  if (typeof window === "undefined") return
  try {
    localStorage.removeItem(ACTIVE_STUDY_KEY)
  } catch {
    /* ignore */
  }
}

async function resolveMembership(
  study: Study,
  profileId: string,
  profile: { id: string; email: string; displayName: string },
): Promise<StudyMember | null> {
  try {
    const existing = await getStudyMember(study.id, profileId)
    if (existing) return existing
  } catch {
    /* proceed to owner fallback */
  }

  if (study.ownerId === profileId) {
    try {
      return await ensureOwnerMembership(study, {
        id: profile.id,
        email: profile.email,
        displayName: profile.displayName,
        photoURL: null,
        createdAt: "",
        updatedAt: "",
        defaultRole: "OWNER",
        role: "OWNER",
        isActive: true,
      })
    } catch {
      return null
    }
  }

  return null
}

export function StudyProvider({ children }: { children: ReactNode }) {
  const { user, profile, loading: authLoading } = useAuth()
  const [studies, setStudies] = useState<Study[]>([])
  const [activeStudy, setActiveStudy] = useState<Study | null>(null)
  const [membership, setMembership] = useState<StudyMember | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const initialLoadedRef = useRef(false)
  const activeStudyIdRef = useRef<string | null>(null)
  const membershipStudyIdRef = useRef<string | null>(null)
  const studiesRef = useRef<Study[]>([])
  activeStudyIdRef.current = activeStudy?.id ?? null
  studiesRef.current = studies

  const refreshStudies = useCallback(async () => {
    if (authLoading) return
    if (!user || !profile) {
      setStudies([])
      setActiveStudy(null)
      setMembership(null)
      membershipStudyIdRef.current = null
      clearActiveStudyStorage()
      setLoading(false)
      return
    }
    if (!initialLoadedRef.current) {
      setLoading(true)
    }
    setError(null)
    try {
      const refreshed = await listStudiesForUser(user.uid)
      // Paint the hub list immediately; membership resolves after.
      setStudies(refreshed)
      setLoading(false)
      initialLoadedRef.current = true

      const currentId = activeStudyIdRef.current
      const savedId =
        typeof window !== "undefined" ? localStorage.getItem(ACTIVE_STUDY_KEY) : null
      const targetId = currentId ?? savedId
      // Prefer saved/current study; otherwise soft-select the most recently updated
      // (list is ordered by updated_at DESC) so the sidebar has context without navigation.
      const preferred = targetId
        ? refreshed.find((s) => s.id === targetId) || refreshed[0] || null
        : refreshed[0] || null

      // Keep the same object identity when the preferred study is unchanged.
      setActiveStudy((prev) => {
        if (preferred && prev?.id === preferred.id && prev.updatedAt === preferred.updatedAt) {
          return prev
        }
        return preferred
      })
      activeStudyIdRef.current = preferred?.id ?? null

      if (preferred) {
        localStorage.setItem(ACTIVE_STUDY_KEY, preferred.id)
        if (membershipStudyIdRef.current === preferred.id) {
          setError(null)
          return
        }
        const nextMembership = await resolveMembership(preferred, profile.id, profile)
        if (activeStudyIdRef.current === preferred.id) {
          setMembership(nextMembership)
          membershipStudyIdRef.current = preferred.id
          setError(null)
        }
      } else {
        clearActiveStudyStorage()
        setMembership(null)
        membershipStudyIdRef.current = null
      }
    } catch (e) {
      setError(toUserFacingError(e, "Failed to load studies"))
    } finally {
      setLoading(false)
    }
  }, [user, profile, authLoading])

  useEffect(() => {
    void refreshStudies()
  }, [refreshStudies])

  const selectStudy = useCallback(
    async (studyId: string) => {
      if (!user || !profile) return
      setError(null)

      // Already selected with membership — no network, no state churn.
      if (activeStudyIdRef.current === studyId && membershipStudyIdRef.current === studyId) {
        return
      }

      const found = studiesRef.current.find((s) => s.id === studyId) || null

      // Synchronous selection so navigation can proceed immediately.
      setActiveStudy(found)
      activeStudyIdRef.current = found?.id ?? null

      if (!found) {
        setMembership(null)
        membershipStudyIdRef.current = null
        return
      }

      localStorage.setItem(ACTIVE_STUDY_KEY, found.id)

      if (membershipStudyIdRef.current === found.id) {
        return
      }

      try {
        const nextMembership = await resolveMembership(found, profile.id, profile)
        if (activeStudyIdRef.current === found.id) {
          setMembership(nextMembership)
          membershipStudyIdRef.current = found.id
        }
      } catch (e) {
        setError(toUserFacingError(e, "Failed to select study"))
      }
    },
    [user, profile],
  )

  const createNewStudy = useCallback(
    async (input: CreateStudyInput) => {
      if (!profile) throw new Error("Not signed in")
      setError(null)
      try {
        const study = await createStudy(profile, input)
        await refreshStudies()
        localStorage.setItem(ACTIVE_STUDY_KEY, study.id)
        setActiveStudy(study)
        activeStudyIdRef.current = study.id
        const member = await getStudyMember(study.id, profile.id)
        setMembership(member)
        membershipStudyIdRef.current = study.id
        return study
      } catch (e) {
        const msg = toUserFacingError(e, "Failed to create study")
        setError(msg)
        throw new Error(msg)
      }
    },
    [profile, refreshStudies],
  )

  const updateActiveStudy = useCallback(
    async (input: UpdateStudyInput) => {
      if (!user || !activeStudy) throw new Error("No active study")
      setError(null)
      try {
        const updated = await updateStudy(activeStudy.id, user.uid, input)
        setActiveStudy(updated)
        setStudies((current) => current.map((s) => (s.id === updated.id ? updated : s)))
      } catch (e) {
        const msg = toUserFacingError(e, "Failed to update study")
        setError(msg)
        throw new Error(msg)
      }
    },
    [user, activeStudy],
  )

  const deleteStudyById = useCallback(
    async (studyId: string) => {
      if (!profile) throw new Error("Not signed in")
      setError(null)
      try {
        const res = await fetch(`/api/studies/${encodeURIComponent(studyId)}`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
        })

        if (!res.ok) {
          const data = await res.json().catch(() => null)
          throw new Error(data?.error || "Unable to delete this investigation. Please try again.")
        }

        if (activeStudyIdRef.current === studyId || activeStudy?.id === studyId) {
          activeStudyIdRef.current = null
          membershipStudyIdRef.current = null
          setActiveStudy(null)
          setMembership(null)
          clearActiveStudyStorage()
        }

        setStudies((current) => current.filter((s) => s.id !== studyId))
      } catch (e) {
        const msg = toUserFacingError(e, "Unable to delete this investigation. Please try again.")
        setError(msg)
        throw new Error(msg)
      }
    },
    [profile, activeStudy],
  )

  const value = useMemo(
    () => ({
      studies,
      activeStudy,
      membership,
      loading: loading || authLoading,
      error,
      refreshStudies,
      selectStudy,
      createNewStudy,
      updateActiveStudy,
      deleteStudyById,
    }),
    [
      studies,
      activeStudy,
      membership,
      loading,
      authLoading,
      error,
      refreshStudies,
      selectStudy,
      createNewStudy,
      updateActiveStudy,
      deleteStudyById,
    ],
  )

  return <StudyContext.Provider value={value}>{children}</StudyContext.Provider>
}

export function useStudy() {
  const ctx = useContext(StudyContext)
  if (!ctx) throw new Error("useStudy must be used within StudyProvider")
  return ctx
}
