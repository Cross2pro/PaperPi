export interface VectorTemplate {
  id: string;
  name: string;
  description: string;
  svg: string;
}

export const VECTOR_TEMPLATES: VectorTemplate[] = [
  {
    id: "architecture",
    name: "Architecture Diagram",
    description: "Multi-stage neural architecture with semantic blocks & routing arrows",
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 760 360" width="760" height="360">
  <defs>
    <marker id="arrow-ink" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="#4A4741"/>
    </marker>
    <marker id="arrow-indigo" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="#2B4C7E"/>
    </marker>
  </defs>

  <rect id="artboard-bg" data-label="Background" x="0" y="0" width="760" height="360" fill="#FFFFFF"/>

  <g id="input-tokens" data-label="Input Sequence">
    <rect x="34" y="132" width="126" height="92" rx="8" fill="#F9F8F6" stroke="#D6D3CC" stroke-width="1.5"/>
    <text x="97" y="168" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="13" font-weight="600" fill="#1A1A1A">Input KV Cache</text>
    <text x="97" y="188" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="11" fill="#6B6862">N = 256k tokens</text>
    <text x="97" y="206" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="11" fill="#6B6862">Block size B = 64</text>
  </g>

  <g id="block-summarizer" data-label="Block Summarizer">
    <rect x="214" y="72" width="160" height="84" rx="8" fill="#EEF3F9" stroke="#2B4C7E" stroke-width="1.5"/>
    <text x="294" y="106" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="13" font-weight="600" fill="#2B4C7E">Hierarchical Summary</text>
    <text x="294" y="126" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="11" fill="#4A5568">Mean + Max Key Pool</text>
    <text x="294" y="142" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="10.5" fill="#2B4C7E">O(log n) tree levels</text>
  </g>

  <g id="routing-gate" data-label="Top-k Routing Gate">
    <rect x="214" y="202" width="160" height="84" rx="8" fill="#FEF6E7" stroke="#9A5B13" stroke-width="1.5"/>
    <text x="294" y="236" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="13" font-weight="600" fill="#9A5B13">Routing Gate</text>
    <text x="294" y="256" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="11" fill="#6B532A">Query-Block Affinity</text>
    <text x="294" y="272" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="10.5" fill="#9A5B13">Top-k Straight-Through</text>
  </g>

  <g id="sparse-kernel" data-label="Sparse Attention Kernel">
    <rect x="434" y="132" width="164" height="92" rx="8" fill="#ECFDF3" stroke="#166534" stroke-width="1.5"/>
    <text x="516" y="168" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="13" font-weight="600" fill="#166534">SparseRoute Kernel</text>
    <text x="516" y="188" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="11" fill="#2E5B3E">Exact Flash Block Attn</text>
    <text x="516" y="206" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="11" fill="#166534">O(n log n) FLOPs</text>
  </g>

  <g id="output-proj" data-label="Output Projection">
    <rect x="640" y="146" width="90" height="64" rx="8" fill="#FFFFFF" stroke="#1A1A1A" stroke-width="1.5"/>
    <text x="685" y="176" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="12.5" font-weight="600" fill="#1A1A1A">Output</text>
    <text x="685" y="194" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="11" fill="#6B6862">A(Q, K_S, V_S)</text>
  </g>

  <g id="connectors" data-label="Routing Edges">
    <path d="M 160 156 L 210 116" fill="none" stroke="#2B4C7E" stroke-width="1.6" marker-end="url(#arrow-indigo)"/>
    <path d="M 160 196 L 210 240" fill="none" stroke="#4A4741" stroke-width="1.6" marker-end="url(#arrow-ink)"/>
    <path d="M 294 156 L 294 198" fill="none" stroke="#2B4C7E" stroke-width="1.6" stroke-dasharray="4 3" marker-end="url(#arrow-indigo)"/>
    <path d="M 374 116 L 430 158" fill="none" stroke="#2B4C7E" stroke-width="1.6" marker-end="url(#arrow-indigo)"/>
    <path d="M 374 240 L 430 198" fill="none" stroke="#4A4741" stroke-width="1.6" marker-end="url(#arrow-ink)"/>
    <path d="M 598 178 L 636 178" fill="none" stroke="#4A4741" stroke-width="1.6" marker-end="url(#arrow-ink)"/>
  </g>
</svg>`,
  },
  {
    id: "pipeline",
    name: "Research Pipeline",
    description: "Clean 4-step horizontal pipeline with skip connection",
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 740 240" width="740" height="240">
  <defs>
    <marker id="pipe-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="#2B4C7E"/>
    </marker>
  </defs>
  <rect id="bg" data-label="Canvas" x="0" y="0" width="740" height="240" fill="#FFFFFF"/>
  <g id="stage-1" data-label="Stage 1: Ingestion">
    <rect x="30" y="72" width="136" height="72" rx="8" fill="#F9F8F6" stroke="#D6D3CC" stroke-width="1.5"/>
    <text x="98" y="104" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="13" font-weight="600" fill="#1A1A1A">1. Encode</text>
    <text x="98" y="124" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="11" fill="#6B6862">Token Embeddings</text>
  </g>
  <g id="stage-2" data-label="Stage 2: Filter">
    <rect x="206" y="72" width="136" height="72" rx="8" fill="#EEF3F9" stroke="#2B4C7E" stroke-width="1.5"/>
    <text x="274" y="104" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="13" font-weight="600" fill="#2B4C7E">2. Select</text>
    <text x="274" y="124" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="11" fill="#4A5568">Salient Blocks</text>
  </g>
  <g id="stage-3" data-label="Stage 3: Compute">
    <rect x="382" y="72" width="136" height="72" rx="8" fill="#ECFDF3" stroke="#166534" stroke-width="1.5"/>
    <text x="450" y="104" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="13" font-weight="600" fill="#166534">3. Attend</text>
    <text x="450" y="124" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="11" fill="#2E5B3E">Exact Sub-Blocks</text>
  </g>
  <g id="stage-4" data-label="Stage 4: Aggregate">
    <rect x="558" y="72" width="146" height="72" rx="8" fill="#FFFFFF" stroke="#1A1A1A" stroke-width="1.5"/>
    <text x="631" y="104" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="13" font-weight="600" fill="#1A1A1A">4. Output</text>
    <text x="631" y="124" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="11" fill="#6B6862">Norm + Residual</text>
  </g>
  <g id="edges" data-label="Pipeline Arrows">
    <line x1="166" y1="108" x2="202" y2="108" stroke="#2B4C7E" stroke-width="1.6" marker-end="url(#pipe-arrow)"/>
    <line x1="342" y1="108" x2="378" y2="108" stroke="#2B4C7E" stroke-width="1.6" marker-end="url(#pipe-arrow)"/>
    <line x1="518" y1="108" x2="554" y2="108" stroke="#2B4C7E" stroke-width="1.6" marker-end="url(#pipe-arrow)"/>
    <path d="M 98 144 Q 364 206 631 148" fill="none" stroke="#9A5B13" stroke-width="1.4" stroke-dasharray="4 3" marker-end="url(#pipe-arrow)"/>
    <text x="364" y="198" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="11" fill="#9A5B13">Residual Skip Connection</text>
  </g>
</svg>`,
  },
  {
    id: "chart",
    name: "Benchmark Bar Chart",
    description: "Clean vector bar chart comparing throughput & accuracy",
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 340" width="640" height="340">
  <rect id="bg" data-label="Background" x="0" y="0" width="640" height="340" fill="#FFFFFF"/>
  <g id="chart-title" data-label="Title & Legend">
    <text x="64" y="34" font-family="Inter, Helvetica, sans-serif" font-size="14" font-weight="600" fill="#1A1A1A">Prefill Throughput Speedup at 256k Context</text>
    <rect x="430" y="22" width="12" height="12" rx="2" fill="#CBD5E1"/>
    <text x="448" y="32" font-family="Inter, Helvetica, sans-serif" font-size="11" fill="#6B6862">Baseline</text>
    <rect x="516" y="22" width="12" height="12" rx="2" fill="#2B4C7E"/>
    <text x="534" y="32" font-family="Inter, Helvetica, sans-serif" font-size="11" fill="#1A1A1A">SparseRoute</text>
  </g>
  <g id="axes" data-label="Grid & Axes">
    <line x1="64" y1="276" x2="590" y2="276" stroke="#1A1A1A" stroke-width="1.2"/>
    <line x1="64" y1="68" x2="64" y2="276" stroke="#1A1A1A" stroke-width="1.2"/>
    <line x1="64" y1="224" x2="590" y2="224" stroke="#E7E5E0" stroke-width="1"/>
    <line x1="64" y1="172" x2="590" y2="172" stroke="#E7E5E0" stroke-width="1"/>
    <line x1="64" y1="120" x2="590" y2="120" stroke="#E7E5E0" stroke-width="1"/>
    <text x="54" y="280" text-anchor="end" font-family="JetBrains Mono, monospace" font-size="10.5" fill="#6B6862">0x</text>
    <text x="54" y="228" text-anchor="end" font-family="JetBrains Mono, monospace" font-size="10.5" fill="#6B6862">1x</text>
    <text x="54" y="176" text-anchor="end" font-family="JetBrains Mono, monospace" font-size="10.5" fill="#6B6862">2x</text>
    <text x="54" y="124" text-anchor="end" font-family="JetBrains Mono, monospace" font-size="10.5" fill="#6B6862">3x</text>
  </g>
  <g id="bars-group-1" data-label="64k Bars">
    <rect x="116" y="224" width="38" height="52" rx="3" fill="#CBD5E1"/>
    <rect x="160" y="172" width="38" height="104" rx="3" fill="#2B4C7E"/>
    <text x="179" y="164" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="11" font-weight="600" fill="#2B4C7E">2.0x</text>
    <text x="157" y="298" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="12" fill="#1A1A1A">64k</text>
  </g>
  <g id="bars-group-2" data-label="128k Bars">
    <rect x="276" y="224" width="38" height="52" rx="3" fill="#CBD5E1"/>
    <rect x="320" y="125" width="38" height="151" rx="3" fill="#2B4C7E"/>
    <text x="339" y="117" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="11" font-weight="600" fill="#2B4C7E">2.9x</text>
    <text x="317" y="298" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="12" fill="#1A1A1A">128k</text>
  </g>
  <g id="bars-group-3" data-label="256k Bars">
    <rect x="436" y="224" width="38" height="52" rx="3" fill="#CBD5E1"/>
    <rect x="480" y="79" width="38" height="197" rx="3" fill="#2B4C7E"/>
    <text x="499" y="71" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="11" font-weight="600" fill="#2B4C7E">3.8x</text>
    <text x="477" y="298" text-anchor="middle" font-family="Inter, Helvetica, sans-serif" font-size="12" fill="#1A1A1A">256k</text>
  </g>
</svg>`,
  },
];
