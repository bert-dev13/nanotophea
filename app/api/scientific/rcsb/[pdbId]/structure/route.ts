import { NextResponse } from "next/server"
import { assertPdbId, getRcsbCoordinates } from "@/lib/scientific/rcsb"
import { getAlphaFoldCoordinates } from "@/lib/scientific/alphafold"
import { filterPdbChains } from "@/lib/scientific/pdbChainFilter"

export async function GET(request: Request, context: { params: Promise<{ pdbId: string }> }) {
  const { pdbId } = await context.params
  const cleanId = (pdbId ?? "").trim().toUpperCase()
  const url = new URL(request.url)
  const chains = url.searchParams.getAll("chain").map((c) => c.trim()).filter(Boolean)

  if (cleanId === "LATS1_AF" || cleanId.startsWith("AF-")) {
    try {
      const modelId = cleanId === "LATS1_AF" ? "AF-O95835-F1" : cleanId
      let pdb = await getAlphaFoldCoordinates(modelId)
      if (chains.length) pdb = filterPdbChains(pdb, chains)
      return new NextResponse(pdb, {
        headers: {
          "Content-Type": "chemical/x-pdb",
          "Cache-Control": "private, max-age=3600",
        },
      })
    } catch {
      return NextResponse.json({ error: "unavailable" }, { status: 503 })
    }
  }
  try {
    const id = assertPdbId(cleanId)
    let pdb = await getRcsbCoordinates(id)
    if (chains.length) pdb = filterPdbChains(pdb, chains)
    return new NextResponse(pdb, {
      headers: {
        "Content-Type": "chemical/x-pdb",
        "Cache-Control": "private, max-age=3600",
      },
    })
  } catch {
    return NextResponse.json({ error: "unavailable" }, { status: 503 })
  }
}
