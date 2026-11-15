"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { MolecularViewerLoading } from "@/components/study/MolecularViewerLoading"
import { useTheme } from "@/components/theme/ThemeProvider"
import { loadPdbText, peekPdbText } from "@/lib/scientific/pdbClientCache"

type PosePhase = "loading" | "preparing" | "ready" | "error"

/**
 * Docked pose viewer — reuses one 3Dmol iframe shell and the shared PDB client cache.
 * Avoids rebuilding megabyte srcDoc strings on every Protein/Ligand toggle.
 */
export function DockedPoseViewer({
  pdbId,
  pose,
  searchBox,
  chains,
}: {
  pdbId: string
  pose: string
  searchBox?: { centerX: number; centerY: number; centerZ: number; sizeX: number; sizeY: number; sizeZ: number }
  chains?: string[]
}) {
  const { theme } = useTheme()
  const isLight = theme === "light"
  const bg = isLight ? "#f8fafc" : "#080f1c"
  const [error, setError] = useState<string | null>(null)
  const [phase, setPhase] = useState<PosePhase>("loading")
  const [proteinOn, setProteinOn] = useState(true)
  const [ligandOn, setLigandOn] = useState(true)
  const [siteOn, setSiteOn] = useState(false)
  const [retryKey, setRetryKey] = useState(0)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const iframeReadyRef = useRef(false)
  const receptorRef = useRef<string | null>(null)
  const chainKey = (chains ?? []).join(",")

  const postView = useCallback(() => {
    const win = iframeRef.current?.contentWindow
    const receptor = receptorRef.current
    if (!win || !iframeReadyRef.current || !receptor) return
    setPhase((current) => (current === "ready" ? current : "preparing"))
    win.postMessage(
      {
        type: "hepatotea-pose-load",
        receptor,
        pose,
        proteinOn,
        ligandOn,
        siteOn,
        searchBox: siteOn && searchBox ? searchBox : null,
        bg,
      },
      "*",
    )
  }, [pose, proteinOn, ligandOn, siteOn, searchBox, bg])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === "hepatotea-pose-ready") {
        iframeReadyRef.current = true
        if (receptorRef.current) {
          postView()
        }
      }
      if (event.data?.type === "hepatotea-pose-rendered") {
        setPhase("ready")
      }
    }
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [postView])

  useEffect(() => {
    let cancelled = false
    setError(null)
    setPhase("loading")
    const cached = peekPdbText(pdbId, chains)
    if (cached) {
      receptorRef.current = cached
      setPhase("preparing")
    }
    void loadPdbText(pdbId, chains)
      .then((text) => {
        if (cancelled) return
        receptorRef.current = text
        setPhase("preparing")
        postView()
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        setError(reason instanceof Error ? reason.message : "RCSB structure unavailable")
        setPhase("error")
      })
    return () => {
      cancelled = true
    }
  }, [pdbId, chainKey, chains, postView, retryKey])

  useEffect(() => {
    postView()
  }, [postView])

  return (
    <div className="relative">
      <div className="dock-filters" role="group" aria-label="Pose visibility">
        <button type="button" data-on={proteinOn ? "true" : "false"} onClick={() => setProteinOn((value) => !value)}>
          Protein
        </button>
        <button type="button" data-on={ligandOn ? "true" : "false"} onClick={() => setLigandOn((value) => !value)}>
          Ligand
        </button>
        <button
          type="button"
          data-on={siteOn ? "true" : "false"}
          onClick={() => setSiteOn((value) => !value)}
          disabled={!searchBox}
        >
          Binding site
        </button>
      </div>
      <div className="relative" style={{ minHeight: 280 }}>
        {phase === "loading" || phase === "preparing" ? (
          <MolecularViewerLoading
            phase={phase}
            kind="pose"
            fill
            message={phase === "preparing" ? "Preparing 3D visualization…" : "Loading docked pose…"}
            detail={phase === "preparing" ? "Parsing receptor and ligand coordinates." : `Fetching receptor ${pdbId}…`}
          />
        ) : null}
        {phase === "error" ? (
          <MolecularViewerLoading
            phase="error"
            kind="pose"
            fill
            message={error ?? "Could not load this docked pose."}
            onRetry={() => setRetryKey((n) => n + 1)}
          />
        ) : null}
        <iframe
          ref={iframeRef}
          className="dock-pose"
          title="3D docked pose"
          sandbox="allow-scripts"
          srcDoc={poseShellHtml(bg)}
          style={{ opacity: phase === "ready" ? 1 : 0.25, visibility: phase === "error" ? "hidden" : "visible" }}
        />
      </div>
    </div>
  )
}

function poseShellHtml(bg: string): string {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>html,body,#v{margin:0;height:100%;background:${bg}}</style>
<script>window.OffscreenCanvas=undefined;</script>
<script src="https://3dmol.org/build/3Dmol-min.js"></script></head>
<body><div id="v"></div><script>
var viewer=null;
function ensure(){
  if(viewer) return viewer;
  viewer=$3Dmol.createViewer(document.getElementById('v'),{backgroundColor:'${bg}'});
  return viewer;
}
window.addEventListener('message',function(ev){
  var data=ev.data||{};
  if(data.type!=='hepatotea-pose-load') return;
  var v=ensure();
  v.clear();
  if(data.bg) v.setBackgroundColor(data.bg);
  v.addModel(data.receptor,'pdb');
  if(data.proteinOn) v.setStyle({model:0},{cartoon:{color:'spectrum'}});
  else v.setStyle({model:0},{});
  v.addModel(data.pose,'pdbqt');
  if(data.ligandOn) v.setStyle({model:1},{stick:{radius:0.15,colorscheme:'greenCarbon'}});
  else v.setStyle({model:1},{});
  if(data.searchBox){
    var b=data.searchBox;
    v.addBox({center:{x:b.centerX,y:b.centerY,z:b.centerZ},dimensions:{w:b.sizeX,h:b.sizeY,d:b.sizeZ},color:'#c2410c',opacity:0.25});
  }
  v.zoomTo();
  v.render();
  parent.postMessage({type:'hepatotea-pose-rendered'},'*');
});
parent.postMessage({type:'hepatotea-pose-ready'},'*');
</script></body></html>`
}
