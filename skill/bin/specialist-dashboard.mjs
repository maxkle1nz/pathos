const style = `
*{box-sizing:border-box}body{margin:0;background:#f4f4ee;color:#182d2a;font:16px/1.45 system-ui,sans-serif}
main{max-width:1180px;margin:auto;padding:32px clamp(16px,4vw,56px)}header,footer,.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap;justify-content:space-between}
header{border-bottom:2px solid;padding-bottom:16px}header strong,.label,dt,th{font:700 12px/1.5 system-ui,sans-serif;letter-spacing:.09em;text-transform:uppercase}
header strong{letter-spacing:.16em}header span{color:#006653}h1,h2{font:normal 36px/1.12 Georgia,serif;letter-spacing:-.03em;margin:0}
h1{font-size:clamp(35px,5vw,62px);margin:6px 0}h2{font-size:29px;margin:32px 0 14px}
p,dl,dd{margin:0}small,.muted,footer{color:#4b605c;font-size:14px}small{display:block}code{font:14px/1.55 ui-monospace,monospace}
.intro{margin:24px 0}.hero,.grid{display:grid;gap:12px;grid-template-columns:repeat(2,minmax(0,1fr))}
.hero{background:#123e38;color:white;padding:24px;border-radius:8px}.hero small{color:#def3ed}.hero .label{color:#a1edd4}
.value{display:block;font-size:clamp(25px,3vw,38px);font-weight:600;letter-spacing:-.03em;margin:4px 0;font-variant-numeric:tabular-nums}
.metrics{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px;margin-top:12px}
.metrics div,article,.table{background:#fff;border:1px solid #d6dcd5;border-radius:7px}.metrics div,article{padding:16px}
dd{font-size:26px;font-weight:600}dt{color:#4b605c}article .row{margin-bottom:8px}article p{font-size:15px}
.tag{background:#dff2e9;color:#075646;border-radius:4px;padding:3px 9px;font-weight:600;font-size:13px}.warn{background:#ffedca;color:#734400}
.table{overflow:hidden}table{width:100%;border-collapse:collapse;text-align:left;table-layout:fixed;font-variant-numeric:tabular-nums}
th,td{padding:13px 12px;vertical-align:top;border-bottom:1px solid #e0e5df}th{background:#e5ebe6}td{font-size:15px}tr:last-child td{border:0}
main *{overflow-wrap:anywhere;min-width:0}.note{margin-top:15px}footer{margin-top:30px;padding-top:14px;border-top:1px solid #9dafa7}
@media(max-width:820px){.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.metrics div:last-child{grid-column:1/-1}
.table{background:none;border:none}table,tbody,tr,td{display:block}thead{position:absolute;clip-path:inset(100%);width:1px;height:1px;overflow:hidden}
tr{background:white;margin-bottom:10px;border:1px solid #d6dcd5;border-radius:7px}td{display:grid;grid-template-columns:32% 1fr;gap:8px;padding:10px}
td:before{content:attr(data-label);font-weight:600;color:#4b605c}tr:last-child td{border-bottom:1px solid #e0e5df}tr td:last-child{border:none}}
@media(max-width:620px){.grid,.hero{grid-template-columns:1fr}.hero{padding:16px}.hero>div+div{border-top:1px solid #53847a;padding-top:12px}}
@media print{body{background:white}main{padding:0}article,tr,.hero{break-inside:avoid}.hero{color:black;background:white;border:1px solid}.hero small,.hero .label{color:black}}
`;

const escape = v => String(v ?? "—").replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[ch]);
const num = n => Number.isSafeInteger(n) && n>=0 ? n.toLocaleString("pt-BR") : "—";
const usd = n => Number.isFinite(n) && n>=0 ? "US$ "+n.toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:8}) : "—";
const labels = new Map(Object.entries({
  valid:"Válida",stale:"Desatualizada",missing:"Ausente",blocked:"Bloqueada",active:"Ativo",inactive:"Inativo",sleeping:"Em repouso",retired:"Aposentado",
  sending:"Em envio",reserved:"Reservado",unknown:"Incerto",observed:"Medido",done:"Concluído",cancelled:"Cancelado",
  coordinator:"Coordenação",worker:"Execução",review:"Revisão",retry:"Nova tentativa",compact:"Compactação",index:"Índice",
  LOCAL_ONLY:"Coordenação local",LOCAL_READ:"Leitura local",DONE:"Concluído",accepted:"Aceita",reverted:"Revertida",pending:"Pendente",rejected:"Rejeitada"
}));
const label = key => escape(labels.get(key) ?? key);
const pair = (a,b) => a+"<small>"+b+"</small>";
const empty = text => '<p class="muted">'+text+'</p>';
const tag = (v,warn) => '<span class="tag'+(warn?' warn':'')+'">'+label(v)+'</span>';

function nodeTable(nodes){
  if(!nodes.length)return empty("Nenhuma operação registrada nesta missão.");
  const fields=["Operação","Destino","Estado","Tokens","US$ eq.","Contexto"];
  const rows=nodes.map(n=>{
    const cells=[
      pair('<b>'+escape(n.id)+'</b>',escape(n.area)+" · "+label(n.kind)),
      n.finalState==="LOCAL_READ" ? pair("N1ND","Local") : n.finalState==="LOCAL_ONLY" ? pair("PATHOS","Local") : pair(escape(n.model),escape(n.client)+" / "+escape(n.account)),
      pair(label(n.state),[n.finalState?label(n.finalState):"",n.draft?"Proposta "+label(n.draft):""].filter(Boolean).join(" · ")),
      num(n.tokens),usd(n.costUsd),pair(num(n.context),n.compacted===true?"Compactado":n.compacted===false?"Sem compactação":"")
    ];
    return '<tr>'+cells.map((cell,i)=>'<td data-label="'+fields[i]+'"><div>'+cell+'</div></td>').join("")+'</tr>';
  });
  return '<div class="table"><table aria-label="Operações da missão"><thead><tr>'+fields.map(f=>'<th scope="col">'+f+'</th>').join("")+'</tr></thead><tbody>'+rows.join("")+'</tbody></table></div>';
}

export function renderDashboard(data){
  const {areas=[],nodes=[],limits=[]}=data;
  const s=data.summary??{};
  const when=new Date(data.asOf);
  const stamp=Number.isFinite(when.getTime())?when.toLocaleString("pt-BR",{timeZone:"UTC"})+" UTC":"Data indisponível";
  const measures=[["Leituras locais",data.localReads],["Mensagens pendentes",data.pendingMessages],["Alertas",data.alerts+(data.unsettledReads??0)],["Reservas abertas",data.openClaims],["Congeladas",data.frozenClaims]];
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PATHOS Specialist · ${escape(data.mission)}</title><style>${style}</style></head>
<body><main>
<header><strong>PATHOS <span>Specialist</span></strong><span>${data.lab===true?"Laboratório · ":""}${data.origins?.includes("unclassified")?"Origem não confirmada · ":""}Instantâneo · ${stamp}</span></header>
<section class="intro"><div class="label">Projeto · ${escape(data.project)}</div><h1>${escape(data.mission)}</h1><p class="muted">Acompanhamento da missão</p></section>
<section class="hero" aria-label="Consumo">
<div><span class="label">Custo equivalente em USD · ${s.complete===true?"medido":"parcial"}</span><span class="value">${usd(s.knownUsd)}</span><small>Operações sem preço · ${num(s.missingUsd)}</small></div>
<div><span class="label">Tokens medidos</span><span class="value">${num(s.knownTokens)}</span><small>Reservados · ${num(s.reserved)} &nbsp; Operações sem contagem · ${num(s.missingTokens)}</small></div>
</section>
<dl class="metrics">${measures.map(([k,v])=>'<div><dt>'+k+'</dt><dd>'+num(v)+'</dd></div>').join("")}</dl>
<p class="muted note">Economia líquida e adoção espontânea sem comprovação. O custo equivalente cobre o uso de modelos registrado na missão.</p>
<h2>Especialistas</h2>
${areas.length?'<div class="grid">'+areas.map(a=>'<article><div class="row"><strong>'+escape(a.area)+'</strong>'+tag(a.state,a.state!=="active")+'</div><p>Versão '+num(a.version)+' · Prova '+tag(a.proof,a.proof!=="valid")+'</p></article>').join("")+'</div>':empty("Nenhum especialista identificado.")}
<h2>Operações</h2>
${nodeTable(nodes)}
<h2>Limites por escopo</h2>
${limits.length?'<div class="grid">'+limits.map(l=>'<article><div class="row"><code>'+escape(l.scope)+'</code></div><p>Tokens · '+num(l.usedTokens)+' de '+num(l.tokens)+'</p><p>Chamadas · '+num(l.usedCalls)+' de '+num(l.calls)+'</p></article>').join("")+'</div>':empty("Nenhum limite disponível.")}
<footer><span>Valores ausentes aparecem como traço.</span><span>Gere outro instantâneo para atualizar os dados.</span></footer>
</main></body></html>`;
}
