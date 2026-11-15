/** Lightweight chrome shown while the authenticated shell chunk or session settles. */
export function HubBootSkeleton({ label = "Loading research platform…" }: { label?: string }) {
  return (
    <div className="relative flex min-h-screen bg-[var(--background)] text-[var(--foreground)]">
      <aside
        className="sticky top-0 hidden h-screen w-[17rem] shrink-0 border-r border-[var(--sidebar-border)] bg-[var(--sidebar-background)] lg:block"
        aria-hidden
      >
        <div className="border-b border-[var(--sidebar-border)] px-4 py-3.5">
          <div className="h-9 w-36 animate-pulse rounded-lg bg-[var(--sidebar-border)]" />
        </div>
        <div className="space-y-3 px-3 py-4">
          <div className="h-3 w-24 animate-pulse rounded bg-[var(--sidebar-border)]" />
          <div className="h-9 w-full animate-pulse rounded-xl bg-[var(--sidebar-border)]" />
          <div className="h-3 w-28 animate-pulse rounded bg-[var(--sidebar-border)]" />
          <div className="h-20 w-full animate-pulse rounded-xl bg-[var(--sidebar-border)]" />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center border-b border-[var(--header-border)] bg-[var(--header-bg)] px-4 sm:px-6">
          <div className="h-4 w-48 animate-pulse rounded bg-[var(--border)]" />
        </header>
        <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <div className="space-y-4">
            <div className="h-8 w-64 animate-pulse rounded-lg bg-[var(--border)]" />
            <p className="text-sm text-[var(--muted-foreground)]">{label}</p>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="h-20 animate-pulse rounded-xl border border-[var(--border)] bg-[var(--surface-secondary)]" />
              ))}
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="h-48 animate-pulse rounded-2xl border border-[var(--border)] bg-[var(--surface-secondary)]" />
              ))}
            </div>
          </div>
        </main>
      </div>
    </div>
  )
}
