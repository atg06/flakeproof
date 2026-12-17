// OZ-006 HTML reporter: single self-contained file, no external requests.
// All dynamic text is escaped server-side; client JS only sorts/filters existing DOM.
import { lookupQuarantine, plural, sortTests, pct, toDate, normalizeInput, emptyMessage } from './common.js';

const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
const jsonForScript = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

export const DEFAULT_TOP = 500;

const CSS = `
:root{--bg:#f6f8fa;--card:#fff;--fg:#1f2328;--muted:#656d76;--line:#d0d7de;--accent:#0969da;--pass:#2da44e;--fail:#cf222e;--retry:#e8820c;--skip:#9aa4ae;--flaky:#bf8700;--soft:#f0f3f6}
@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--card:#161b22;--fg:#e6edf3;--muted:#8b949e;--line:#30363d;--accent:#58a6ff;--pass:#3fb950;--fail:#f85149;--retry:#f0883e;--skip:#6e7681;--flaky:#d29922;--soft:#1c2128}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1180px;margin:0 auto;padding:28px 20px 60px}
header h1{margin:0;font-size:24px;letter-spacing:-.01em}
header p{margin:4px 0 20px;color:var(--muted)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin-bottom:22px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px}
.card b{display:block;font-size:26px;line-height:1.1}
.card span{color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.04em}
.card.flaky b{color:var(--flaky)}.card.broken b{color:var(--fail)}.card.stable b{color:var(--pass)}
.bar{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:12px}
.bar input,.bar select{background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:8px;padding:7px 10px;font:inherit}
.bar input{flex:1;min-width:200px}
.count{color:var(--muted);margin-left:auto}
.wrap{background:var(--card);border:1px solid var(--line);border-radius:10px;overflow:hidden}
table{width:100%;border-collapse:collapse}
th,td{padding:9px 12px;text-align:left;border-bottom:1px solid var(--line);vertical-align:middle}
th{background:var(--soft);font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);cursor:pointer;user-select:none;white-space:nowrap}
th[aria-sort=ascending]::after{content:" \\25B2"}th[aria-sort=descending]::after{content:" \\25BC"}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
tr.row:hover{background:var(--soft)}
tr.row{cursor:pointer}
tr.detail td{background:var(--soft);padding:14px 18px}
tr[hidden]{display:none}
.id{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px;word-break:break-all}
.badge{display:inline-block;border-radius:999px;padding:1px 9px;font-size:12px;font-weight:600;border:1px solid currentColor}
.b-flaky{color:var(--flaky)}.b-broken{color:var(--fail)}.b-stable{color:var(--pass)}.b-skipped,.b-insufficient{color:var(--muted)}
.q{margin-left:6px;font-size:11px;color:var(--accent);border:1px solid var(--accent);border-radius:4px;padding:0 5px}
.q.exp{color:var(--fail);border-color:var(--fail)}
.tl{display:flex;gap:2px;flex-wrap:nowrap}
.tl i{width:8px;height:14px;border-radius:2px;display:block}
.tl .passed{background:var(--pass)}.tl .failed{background:var(--fail)}.tl .retried{background:var(--retry)}.tl .skipped{background:var(--skip)}
.score{display:inline-block;min-width:34px;text-align:center;border-radius:6px;padding:1px 6px;font-weight:700;background:var(--soft)}
.hint{color:var(--muted)}
details{margin:6px 0;border:1px solid var(--line);border-radius:8px;background:var(--card);padding:8px 12px}
summary{cursor:pointer;font-weight:600}
pre{margin:8px 0 0;white-space:pre-wrap;word-break:break-word;font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;color:var(--muted)}
.advice{margin:8px 0 0;padding:8px 10px;border-left:3px solid var(--accent);background:var(--soft);border-radius:4px}
.empty{padding:40px;text-align:center;color:var(--muted)}
.meta{margin:0 0 8px;color:var(--muted);font-size:13px}
footer{margin-top:22px;color:var(--muted);font-size:12px;text-align:center}
.legend{display:flex;gap:14px;color:var(--muted);font-size:12px;margin:10px 2px}
.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px;vertical-align:-1px}
@media (max-width:720px){.hide-s{display:none}}
`;

const JS = `
(function(){
  var tbody=document.getElementById('tbody');if(!tbody)return;
  var q=document.getElementById('q'),st=document.getElementById('st'),cnt=document.getElementById('cnt');
  var heads=document.querySelectorAll('th[data-k]');
  function rows(){return Array.prototype.slice.call(tbody.querySelectorAll('tr.row'));}
  function filter(){
    var s=(q.value||'').toLowerCase(),f=st.value,n=0;
    rows().forEach(function(r){
      var ok=(!f||r.dataset.status===f)&&(!s||r.dataset.search.indexOf(s)>-1);
      r.hidden=!ok;if(ok)n++;
      var d=r.nextElementSibling;if(d&&d.classList.contains('detail')&&!ok)d.hidden=true;
    });
    var total=parseInt(cnt.dataset.total,10)||rows().length;
    cnt.textContent=n+' / '+rows().length+' tests'+(total>rows().length?' (of '+total+' total)':'');
  }
  function sortBy(th){
    var k=th.dataset.k,t=th.dataset.t,asc=th.getAttribute('aria-sort')!=='ascending';
    heads.forEach(function(h){h.removeAttribute('aria-sort');});
    th.setAttribute('aria-sort',asc?'ascending':'descending');
    var rs=rows();
    rs.sort(function(a,b){
      var x=a.dataset[k],y=b.dataset[k],c;
      if(t==='n'){c=(parseFloat(x)||0)-(parseFloat(y)||0);}else{c=x<y?-1:x>y?1:0;}
      return asc?c:-c;
    });
    rs.forEach(function(r){var d=r.nextElementSibling;var det=d&&d.classList.contains('detail')?d:null;tbody.appendChild(r);if(det)tbody.appendChild(det);});
  }
  heads.forEach(function(h){h.addEventListener('click',function(){sortBy(h);});});
  tbody.addEventListener('click',function(e){
    var tr=e.target.closest('tr.row');if(!tr||e.target.closest('summary'))return;
    var d=tr.nextElementSibling;if(d&&d.classList.contains('detail'))d.hidden=!d.hidden;
  });
  q.addEventListener('input',filter);st.addEventListener('change',filter);filter();
})();
`;

/**
 * @param {{tests:object[], summary:object}} data
 * @param {{quarantine?:object|null, now?:any, top?:number, hintAdvice?:Record<string,string>}} [opts]
 */
export function render(data, opts = {}) {
  const { tests, summary } = normalizeInput(data);
  const now = toDate(opts.now);
  const advice = opts.hintAdvice && typeof opts.hintAdvice === 'object' ? opts.hintAdvice : {};
  const sorted = sortTests(tests);
  // flaky/broken rows are never cut; only the tail (stable/insufficient/skipped) is limited to `top` rows
  const top = Number.isFinite(opts.top) && opts.top > 0 ? opts.top : DEFAULT_TOP;
  const list = sorted.filter((t, i) => i < top || t.status === 'flaky' || t.status === 'broken');
  const omitted = sorted.length - list.length;

  const rowsHtml = list.map((t) => {
    const q = lookupQuarantine(opts.quarantine, t.id, now);
    const sigs = Array.isArray(t.signatures) ? t.signatures : [];
    const hint = (sigs[0] && sigs[0].hint) || '';
    const tl = (Array.isArray(t.timeline) ? t.timeline : []).slice(-50)
      .map((p) => { const s = ['passed', 'failed', 'retried', 'skipped'].includes(p.status) ? p.status : 'skipped';
        return `<i class="${s}" title="${esc(s)}${p.at ? ' ' + esc(p.at) : ''}${p.commit ? ' @' + esc(String(p.commit).slice(0, 8)) : ''}"></i>`; }).join('');
    const badge = q.quarantined ? (q.expired ? '<span class="q exp">quarantine expired</span>' : '<span class="q">quarantined</span>') : '';
    const sigHtml = sigs.map((s) => {
      const adv = s.hint && advice[s.hint] ? `<div class="advice"><b>${esc(s.hint)}:</b> ${esc(advice[s.hint])}</div>` : '';
      return `<details><summary>${esc(s.count)}x ${s.hint ? `<span class="hint">[${esc(s.hint)}]</span> ` : ''}${esc(String(s.sample || s.normalized || '').slice(0, 120))}</summary>` +
        `<pre>${esc(s.sample)}</pre>${s.normalized && s.normalized !== s.sample ? `<pre>normalized: ${esc(s.normalized)}</pre>` : ''}<pre>fingerprint: ${esc(s.fingerprint)}</pre>${adv}</details>`;
    }).join('');
    const qInfo = q.entry ? `<p class="meta">Quarantine: ${esc(q.entry.reason || 'no reason given')}${q.entry.expires ? ', expires ' + esc(q.entry.expires) : ''}${q.entry.owner ? ', owner ' + esc(q.entry.owner) : ''}${q.entry.issue ? ', ' + esc(q.entry.issue) : ''}</p>` : '';
    const search = `${t.id} ${t.file || ''} ${hint}`.toLowerCase();
    const ci = Array.isArray(t.failRateCI) ? ` (95% CI ${pct(t.failRateCI[0])} to ${pct(t.failRateCI[1])})` : '';
    return `<tr class="row" data-status="${esc(t.status)}" data-search="${esc(search)}" data-score="${esc(t.flakeScore ?? 0)}" data-failrate="${esc(t.failRate ?? 0)}" data-runs="${esc(t.runs ?? 0)}" data-flips="${esc(t.flips ?? 0)}" data-id="${esc(t.id)}" data-hint="${esc(hint)}" data-statusk="${esc(t.status)}">` +
      `<td><span class="badge b-${esc(t.status)}">${esc(t.status)}</span></td>` +
      `<td class="num"><span class="score">${esc(t.flakeScore ?? 0)}</span></td>` +
      `<td class="num">${esc(pct(t.failRate))}</td><td class="num hide-s">${esc(t.runs)}</td><td class="num hide-s">${esc(t.flips)}</td>` +
      `<td class="id">${esc(t.id)}${badge}</td><td class="hint hide-s">${esc(hint)}</td><td><div class="tl">${tl}</div></td></tr>` +
      `<tr class="detail" hidden><td colspan="8">${qInfo}<p class="meta">${t.file ? 'File: ' + esc(t.file) + '. ' : ''}${t.owner ? 'Owner: ' + esc(t.owner) + '. ' : ''}${esc(t.passed)} passed, ${esc(t.failed)} failed, ${esc(t.retriedPass)} retried-then-passed, ${esc(t.skipped)} skipped; fail rate ${esc(pct(t.failRate))}${esc(ci)}; last seen ${esc(t.lastSeen || 'n/a')} (${esc(t.lastStatus || 'n/a')}).</p>` +
      (sigHtml || '<p class="meta">No failure signatures recorded.</p>') + `</td></tr>`;
  }).join('\n');

  const card = (cls, n, label) => `<div class="card ${cls}"><b>${esc(n ?? 0)}</b><span>${esc(label)}</span></div>`;
  const range = summary.from && summary.to ? `${esc(String(summary.from).slice(0, 10))} to ${esc(String(summary.to).slice(0, 10))}` : '';
  const empty = !tests.some((t) => t.status === 'flaky' || t.status === 'broken');
  const payload = { version: 1, generatedAt: now.toISOString(), summary, tests: sorted.map((t) => ({ id: t.id, status: t.status, flakeScore: t.flakeScore, failRate: t.failRate })) };

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><title>flakeproof report</title>
<style>${CSS}</style></head><body><main>
<header><h1>flakeproof report</h1><p>${esc(plural(summary.runs ?? 0, 'run'))}${summary.commits ? `, ${esc(plural(summary.commits, 'commit'))}` : ''}${range ? `, ${range}` : ''}. Generated ${esc(now.toISOString())}.</p></header>
<section class="cards">${card('', summary.tests ?? tests.length, 'Tests')}${card('flaky', summary.flaky, 'Flaky')}${card('broken', summary.broken, 'Broken')}${card('stable', summary.stable, 'Stable')}${card('', summary.insufficient, 'Insufficient')}${card('', summary.skipped, 'Skipped')}</section>
${empty ? `<div class="card empty">${esc(emptyMessage(summary))}.</div>` : ''}
<div class="bar"><input id="q" type="search" placeholder="Search tests, files, hints" aria-label="Search"><select id="st" aria-label="Status filter"><option value="">All statuses</option><option value="flaky">Flaky</option><option value="broken">Broken</option><option value="stable">Stable</option><option value="insufficient">Insufficient</option><option value="skipped">Skipped</option></select><span class="count" id="cnt" data-total="${esc(sorted.length)}"></span></div>
${omitted > 0 ? `<p class="meta" id="omitted">showing ${esc(list.length)} of ${esc(sorted.length)} tests - use --top to show all</p>` : ''}
<div class="wrap"><table><thead><tr>
<th data-k="statusk" data-t="s">Status</th><th class="num" data-k="score" data-t="n">Score</th><th class="num" data-k="failrate" data-t="n">Fail %</th><th class="num hide-s" data-k="runs" data-t="n">Runs</th><th class="num hide-s" data-k="flips" data-t="n">Flips</th><th data-k="id" data-t="s">Test</th><th class="hide-s" data-k="hint" data-t="s">Hint</th><th>Timeline</th></tr></thead>
<tbody id="tbody">
${rowsHtml}
</tbody></table></div>
<div class="legend"><span><i style="background:var(--pass)"></i>passed</span><span><i style="background:var(--fail)"></i>failed</span><span><i style="background:var(--retry)"></i>retried then passed</span><span><i style="background:var(--skip)"></i>skipped</span></div>
<footer>Generated by flakeproof. Self-contained report, no external requests.</footer>
<script type="application/json" id="fp-data">${jsonForScript(payload)}</script>
<script>${JS}</script>
</main></body></html>
`;
}
