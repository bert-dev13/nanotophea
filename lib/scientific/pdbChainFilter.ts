/**
 * Client/server-safe PDB chain filter for visualization.
 * Keeps ATOM/HETATM lines for selected chains only — much smaller than full assemblies (e.g. 4ZIE, 3KYS).
 */

export function filterPdbChains(pdb: string, chains: string[] | undefined | null): string {
  const keep = new Set((chains ?? []).map((chain) => chain.trim()).filter(Boolean))
  if (!keep.size) return pdb
  const lines: string[] = []
  for (const line of pdb.split(/\r?\n/)) {
    if (line.startsWith("ATOM") || line.startsWith("HETATM")) {
      if (line.length < 22) continue
      const chain = line[21]?.trim()
      if (!chain || !keep.has(chain)) continue
      lines.push(line)
      continue
    }
    if (line.startsWith("HEADER") || line.startsWith("TITLE") || line.startsWith("CRYST1") || line.startsWith("MODEL") || line.startsWith("ENDMDL")) {
      lines.push(line)
    }
  }
  if (lines.length < 2) return pdb
  if (!lines.some((line) => line.startsWith("END"))) lines.push("END")
  return `${lines.join("\n")}\n`
}
