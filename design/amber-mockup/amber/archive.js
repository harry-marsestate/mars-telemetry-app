import {signinMarkup, bindSignin} from './signin.js?v=2';
import {accountMarkup, accountDialog, bindAccount} from './account.js?v=signin-1';
import {seasonMarkup, bindSeason} from './season.js?v=1';
import {wineryMarkup, bindWinery} from './winery.js?v=unified-titles-1';
import {startupMarkup, startStartup} from './startup.js?v=signin-1';
import {selector as vintageSelector, chart as vintageChart, cards as vintageCards, bindChart, climateMode, yearLabel, labour as labourComparison} from './vintages.js?v=copy-1';
import {blockRecords as records} from '../vineyard-3d/records.js';
const app=document.querySelector('#app');
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const state={page:'startup',block:'estate',years:['2026'],period:'5D',metric:'Air temperature',stage:0,sample:false,messages:[],previewRotating:!matchMedia('(prefers-reduced-motion: reduce)').matches};
const pages=['vineyard','winery','chat'];

const selected=()=>records.find(r=>r.id===state.block);
const blockLabel=()=>selected()?.label||'Whole estate';
const badge=(text,dim=false)=>`<span class="badge ${dim?'dim':''}">${text}</span>`;
const mark=()=>`<a class="brand" href="?concept=amber" aria-label="Mars Telemetry sign in">Mars Telemetry</a>`;
function boot(){return startupMarkup();}

let sidebarCollapsed=false;
try{sidebarCollapsed=localStorage.getItem('mars-sidebar-collapsed')==='true';}catch{}
function navIcon(page){
 const shapes={
  vineyard:'<path d="M12 7V4m0 1c1-3 4-3 6-2-1 3-3 4-6 2Z"/><circle cx="8" cy="9" r="2.5"/><circle cx="13" cy="9" r="2.5"/><circle cx="18" cy="9" r="2.5"/><circle cx="10.5" cy="13.5" r="2.5"/><circle cx="15.5" cy="13.5" r="2.5"/><circle cx="13" cy="18" r="2.5"/>',
  winery:'<path d="M7 3h10c4 5 4 13 0 18H7C3 16 3 8 7 3Z"/><path d="M5 7h14M5 17h14M9 3c-2 6-2 12 0 18M15 3c2 6 2 12 0 18"/><circle cx="12" cy="12" r="1"/>',
  chat:'<path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-6 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/><path d="M7 9h10M7 13h7"/>'
 };
 return `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${shapes[page]}</svg>`;
}
function shell(){return `<a class="skip-link" href="#main-content">Skip to dashboard content</a><div class="platform ${sidebarCollapsed?'rail-collapsed':''} ${state.page==='atlas'?'atlas-mode':state.page==='chat'?'chat-mode':''}"><aside class="rail"><button class="rail-toggle" aria-label="${sidebarCollapsed?'Expand sidebar':'Collapse sidebar'}" aria-expanded="${!sidebarCollapsed}" aria-controls="rail-navigation" title="${sidebarCollapsed?'Expand sidebar':'Collapse sidebar'}">${sidebarCollapsed?'☰':'‹'}</button>${mark()}<nav id="rail-navigation" aria-label="Main navigation">${pages.map(p=>`<a href="#${p}" aria-label="${p==='chat'?'Ask Mars':p}" title="${p==='chat'?'Ask Mars':p}" ${(state.page===p||(state.page==='atlas'&&p==='vineyard'))?'aria-current="page"':''}>${navIcon(p)}<span class="nav-label">${p==='chat'?'ASK MARS':p.toUpperCase()}</span><b>↗</b></a>`).join('')}</nav>${accountMarkup()}</aside><div class="workspace"><main id="main-content" tabindex="-1">${state.page==='vineyard'?vineyard():state.page==='atlas'?atlas():state.page==='winery'?winery():chat()}</main><footer class="platform-footer"><span>MARS ESTATE / HOWELL MOUNTAIN</span><span>ARCHIVE 02</span></footer></div></div>`}
function heading(kicker,title,desc,tools=''){return `<div class="page-heading"><div>${kicker?`<div class="eyebrow">${kicker}</div>`:''}<h1>${title}</h1>${desc?`<p>${desc}</p>`:''}</div><div class="heading-actions">${tools}</div></div>`}
function vineyard(){return `${heading('','Vineyard','',vintageSelector(state))}${seasonMarkup()}<section class="atlas-section atlas-preview-section" aria-labelledby="atlas-title"><div class="section-header"><div><h2 id="atlas-title">01 / FIELD ATLAS</h2></div><a class="explore-atlas" href="#atlas">EXPLORE ATLAS <span>↗</span></a></div><iframe id="atlas-preview" title="Rotating vineyard overview; use Explore atlas for interactive controls" src="vineyard-3d/?embed=archive&preview=1" tabindex="-1" loading="eager"></iframe></section><section class="telemetry-section" id="climate-signals"><div class="section-header"><h2>02 / CLIMATE SIGNALS</h2><span id="climate-status" class="badge ${climateMode(state)==='LIVE'?'is-live':''}">${climateMode(state)}</span></div><div class="metric-row">${vintageCards(state)}</div><div class="chart-controls"><div><label for="metric">READING</label><select id="metric">${['Air temperature','Growing degree days','Soil moisture','Soil temperature','Humidity','VPD','Diurnal range','Precipitation','Reference ET','Wind speed','Solar & UV'].map(m=>`<option ${state.metric===m?'selected':''}>${m}</option>`).join('')}</select></div><div class="periods" aria-label="Chart range">${['1D','5D','30D','1Y'].map(p=>`<button data-period="${p}" aria-pressed="${p===state.period}">${p}</button>`).join('')}</div></div><div id="climate-chart">${chart()}</div><div class="chart-foot"><span id="climate-foot-label">${climateMode(state)} / ${yearLabel(state)} / ${state.period}</span><button data-ask="Explain ${state.metric.toLowerCase()} and its source">EXPLAIN THIS READING ↗</button></div></section>${labourComparison(state)}`}
function atlas(){return `<section class="atlas-section dedicated-atlas" aria-labelledby="atlas-title"><div class="atlas-toolbar"><a class="back-dashboard" href="#vineyard" aria-label="Back to vineyard dashboard">← DASHBOARD</a><h2 id="atlas-title">FIELD ATLAS</h2></div><iframe id="estate-atlas" title="Interactive Mars Estate vineyard atlas and block inspector" src="vineyard-3d/?embed=archive&view=full&layout=layers-controls-1" loading="eager"></iframe></section>`;}

function chart(){return vintageChart(state)}
function winery(){return wineryMarkup();}

function response(q){const lower=q.toLowerCase();const match=lower.match(/mrs[\s-]*([123])\s*([abcd])?/i);const rec=match?records.find(r=>r.id===`mrs${match[1]}${match[2]||''}`):selected();if(/winery|cellar|ferment|barrel|blend|bottl/.test(lower))return {text:'Inventory and harvest receipts are an InnoVint snapshot captured on 14 November 2026 via Mars Telemetry. Environmental readings are simulated. Live updates and laboratory results are not connected.',links:[],action:'winery'};if(/soil|moisture|temperature|humidity|climate|weather|gdd|vpd|wind|solar|precip|reading/.test(lower))return {text:'Climate readings are simulated and estate-wide. Vintage comparisons align the same calendar dates; measured historical data is not connected.',links:[]};if(/grade|elevation|terrain|higher|lower|slope/.test(lower))return {text:'The atlas uses USGS 2023 lidar-derived ground elevations at 1× vertical scale by default. The southern residence is higher than the northeastern residence. Your September 2024 Albion survey provides the reference check. Open Grade Profile in the vineyard to inspect the straight terrain section; it is not the road grade. Block boundaries, individual rows and building volumes remain approximate.',links:[['Albion survey','survey-2024.pdf']],action:'grade'};if(/compar.*vintage|vintage.*compar/.test(lower))return {text:'Vintage comparisons use simulated readings aligned to the same calendar dates. Planting records remain dated 10 March 2025; the season timeline stays on the 2027 vintage.',links:[]};if(/dorman|season|bud|harvest/.test(lower))return {text:'The 2027 timeline uses calendar estimates for each growing phase. Its 15 September 2027 harvest target is a placeholder, not a confirmed picking date.',links:[]};if(rec&&(/block|clone|rootstock|variet|plant|acre|row|spacing|mrs|tell|detail|record/.test(lower)))return {text:`${rec.label} is recorded as ${rec.acres.toFixed(2)} acres of ${rec.variety}, clone ${rec.clone}, on ${rec.rootstock} rootstock in the 10 March 2025 Silverado layout. Spacing: ${rec.spacing.join(' × ')} ft. Recorded rows: ${rec.rows}.${rec.planted?' Planting year: '+rec.planted+'.':''}\n\n${rec.history}`,links:[['2025 block layout','layout-2025.pdf']],block:rec.id};if(/block|variet|acres|register|rootstock|source|records/.test(lower))return {text:'The March 2025 layout records six blocks totaling 7.35 acres. MRS-1A and MRS-1B are Cabernet Sauvignon; MRS-1C is Cabernet Franc; MRS-1D is Petit Verdot; MRS-2 and MRS-3 are Cabernet Sauvignon. These are dated records, not a live field inventory. MRS-3’s rootstock differs between the 2024 and 2025 records. Select a block for its detailed entry.',links:[['2025 block layout','layout-2025.pdf']],action:'vineyard'};return {text:'Ask about a vineyard block, terrain, climate readings or winery inventory.',links:[]};}
function chat(){const rec=selected();return `<div class="chat-layout"><section class="conversation" aria-label="Ask Mars"><button class="new-conversation" data-clear>＋ NEW CONVERSATION</button><div class="messages" aria-live="polite" aria-relevant="additions"><article class="message assistant"><div class="speaker">MARS <span>ARCHIVE / 02</span></div><h2>Ask Mars</h2>${state.messages.length?'':`<div class="chat-suggestions" aria-label="Suggested questions">${[rec?'Tell me about '+rec.label:'Summarize the vineyard blocks','Which residence is higher?','Explain the soil moisture reading','What does the winery show?'].map(q=>`<button data-ask="${esc(q)}">${q}<span aria-hidden="true">↗</span></button>`).join('')}</div>`}</article>${state.messages.map(m=>`<article class="message ${m.role}"><div class="speaker">${m.role==='user'?'YOU':'MARS'} <span>${esc(m.context||'ARCHIVE / RECORD PREVIEW')}</span></div><p>${esc(m.text).replaceAll('\n','<br>')}</p>${m.links?.length?`<div class="reply-sources">${m.links.map(([label])=>`<span>${esc(label)}</span>`).join('')}</div>`:''}${m.block?`<button class="text-action" data-reply-block="${m.block}">VIEW ${records.find(r=>r.id===m.block).label} IN ATLAS ↗</button>`:m.action?`<button class="text-action" data-reply-action="${m.action}">${m.action==='grade'?'OPEN GRADE PROFILE':'OPEN '+m.action.toUpperCase()} ↗</button>`:''}</article>`).join('')}</div><form id="chat-form"><label class="sr-only" for="chat-input">Ask the archive</label><span aria-hidden="true">MARS:/ASK &gt;</span><input id="chat-input" placeholder="Ask about a block, the terrain, the wine…" autocomplete="off" maxlength="1500" required><button class="solid" type="submit">SEND ↵</button></form><div class="chat-foot">SCRIPTED PREVIEW · NO LIVE CONNECTION</div></section></div>`}
function library(){return `<dialog id="library" aria-labelledby="library-title"><div class="dialog-heading"><div><div class="eyebrow">AMBER ARCHIVE / SOURCE LIBRARY</div><h2 id="library-title">Sources</h2></div><button data-close-library aria-label="Close source library">✕</button></div><p>Original source files are not published here because they contain private property information.</p><div class="library-grid"><section><span class="eyebrow">01 / PLANTINGS</span><h3>Six recorded blocks</h3><p>The 10 March 2025 Silverado layout supplies block names, varieties, clones, rootstocks, spacing, acreage and row ranges.</p></section><section><span class="eyebrow">02 / GROUND</span><h3>Terrain & topography</h3><p>USGS 2023 lidar-derived terrain, checked against the September 2024 Albion survey. Default vertical scale is 1×; traced boundaries and row positions remain approximate.</p></section><section><span class="eyebrow">03 / HISTORICAL RECORDS</span><h3>Record differences</h3><p>MRS-3 lists 110R in 2025 and 101-14 in 2024. Earlier MRS-1 labels differ from the four-part 2025 layout. </p></section><section><span class="eyebrow">04 / PLATFORM PREVIEW</span><h3>Connection status</h3><p>Winery inventory and harvest receipts are a captured Mars Telemetry snapshot. Environmental readings and climate charts are simulated. Chat replies are scripted from the archive; no live AI or telemetry is connected.</p><a href="#vineyard" data-library-return>RETURN TO VINEYARD ↗</a></section></div></dialog>`}
let previewObserver=null,previewInView=true,stopStartup=null,stopSignin=null;
function render(){stopSignin?.();stopSignin=null;stopStartup?.();stopStartup=null;previewObserver?.disconnect();document.title=`Mars Telemetry — Amber Archive${['startup','signin'].includes(state.page)?'':' / '+state.page.charAt(0).toUpperCase()+state.page.slice(1)}`;app.innerHTML=(state.page==='signin'?signinMarkup():state.page==='startup'?boot():shell())+library()+accountDialog();bind();}
function navigate(page){if(state.page===page){render();return}location.hash=page;}
function openAtlas(action){const frame=$('#estate-atlas');if(frame){frame.contentWindow.postMessage({type:'mars-archive-command',action},location.origin);frame.scrollIntoView({block:'start',behavior:'instant'});}else{pendingAtlas=action;navigate('atlas')}}
let pendingAtlas=null;
function ask(question){const q=question.trim();if(!q)return;const a=response(q);if(a.block)state.block=a.block;state.messages.push({role:'user',text:q,context:blockLabel()},{role:'assistant',...a,context:'RECORD PREVIEW / '+blockLabel()});if(state.page==='chat'){render();$('#chat-input').focus();$('.messages').scrollTop=$('.messages').scrollHeight;}else navigate('chat');}
function bind(){
 if(state.page==='signin')stopSignin=bindSignin(()=>navigate('startup'));
 bindAccount();
 bindSeason();
 if(state.page==='winery')bindWinery();
 $('.rail-toggle')?.addEventListener('click',()=>{
  sidebarCollapsed=!sidebarCollapsed;
  $('.platform').classList.toggle('rail-collapsed',sidebarCollapsed);
  const button=$('.rail-toggle');button.textContent=sidebarCollapsed?'☰':'‹';
  button.setAttribute('aria-expanded',String(!sidebarCollapsed));
  button.setAttribute('aria-label',sidebarCollapsed?'Expand sidebar':'Collapse sidebar');button.title=button.getAttribute('aria-label');
  try{localStorage.setItem('mars-sidebar-collapsed',String(sidebarCollapsed));}catch{}
 });
 if(state.page==='startup')stopStartup=startStartup($('.computer-startup'),()=>navigate('vineyard'));
 const preview=$('#atlas-preview');
 if(preview){
   previewInView=true;
   previewObserver=new IntersectionObserver(entries=>{previewInView=entries[0].isIntersecting;preview.contentWindow.postMessage({type:'mars-archive-command',action:'preview-visible',visible:previewInView},location.origin);},{threshold:0});previewObserver.observe(preview);
 }

 $('.skip-link')?.addEventListener('click',e=>{e.preventDefault();$('#main-content').focus();$('#main-content').scrollIntoView({block:'start'});});
 $('#terminal-entry')?.addEventListener('submit',e=>{e.preventDefault();navigate('vineyard');});
 $$('[data-library]').forEach(b=>b.onclick=()=>$('#library').showModal());$('[data-close-library]').onclick=()=>$('#library').close();$('[data-library-return]').onclick=()=>$('#library').close();
 $$('[data-atlas]').forEach(b=>b.onclick=()=>{openAtlas(b.dataset.atlas);$('.atlas-tools')?.removeAttribute('open');});
 $('[data-block-chat]')?.addEventListener('click',()=>ask(selected()?'Tell me about '+selected().label:'Summarize the vineyard blocks'));
 bindVintages(); bindChart(state);
 $('#metric')?.addEventListener('change',e=>{state.metric=e.target.value;refreshClimate();});
 $$('[data-period]').forEach(b=>b.onclick=()=>{state.period=b.dataset.period;refreshClimate()});
 $$('[data-ask]').forEach(b=>b.onclick=()=>ask(b.dataset.ask));
 $('#chat-block')?.addEventListener('change',e=>{state.block=e.target.value;render();$('#chat-block').focus();});
 $('[data-view-block]')?.addEventListener('click',()=>navigate('atlas'));
 $('[data-clear]')?.addEventListener('click',()=>{state.messages=[];render();$('#chat-input').focus();});
 $('#chat-form')?.addEventListener('submit',e=>{e.preventDefault();ask($('#chat-input').value);});
 $$('[data-reply-block]').forEach(b=>b.onclick=()=>{state.block=b.dataset.replyBlock;navigate('atlas');});
 $$('[data-reply-action]').forEach(b=>b.onclick=()=>b.dataset.replyAction==='grade'?openAtlas('grade'):navigate(b.dataset.replyAction));
}
function bindVintages(){
 const picker=$('#vintage-picker'); if(!picker)return;
 picker.onkeydown=e=>{if(e.key==='Escape'){picker.open=false;picker.querySelector('summary').focus();}};
 picker.querySelectorAll('input').forEach(input=>input.onchange=()=>{
   if(input.checked)state.years.push(input.value);
   else if(state.years.length>1)state.years=state.years.filter(y=>y!==input.value);
   else input.checked=true;
   $('#vintage-selection').textContent=yearLabel(state);
   picker.querySelectorAll('input').forEach(i=>i.disabled=state.years.length===1&&i.checked);
   $('[data-climate-jump]').textContent=state.years.length>1?'VIEW COMPARISON ↓':'VIEW CLIMATE SIGNALS ↓';
   refreshClimate();
 });
 picker.querySelectorAll('input').forEach(i=>i.disabled=state.years.length===1&&i.checked);
 $('[data-climate-jump]').onclick=e=>{e.preventDefault();picker.open=false;$('.telemetry-section').scrollIntoView({behavior:'smooth',block:'start'});};
}
document.addEventListener('click',e=>{const picker=$('#vintage-picker');if(picker&&!picker.contains(e.target))picker.open=false;});
function refreshClimate(){const temp=document.createElement('div');temp.innerHTML=vineyard();$('.telemetry-section').replaceWith(temp.querySelector('.telemetry-section'));$('.labour').replaceWith(temp.querySelector('.labour'));$$('[data-period]').forEach(b=>b.onclick=()=>{state.period=b.dataset.period;refreshClimate();});$('#metric').onchange=e=>{state.metric=e.target.value;refreshClimate();};$('.chart-foot [data-ask]').onclick=e=>ask(e.currentTarget.dataset.ask);bindChart(state);}
window.addEventListener('message',e=>{
 const frame=$('#estate-atlas')||$('#atlas-preview');if(!frame||e.source!==frame.contentWindow||e.origin!==location.origin)return;
 const d=e.data,isPreview=frame.id==='atlas-preview';
 if(d?.type==='mars-atlas-ready'){
   if(isPreview){frame.contentWindow.postMessage({type:'mars-archive-command',action:'preview-rotation',rotating:state.previewRotating},location.origin);frame.contentWindow.postMessage({type:'mars-archive-command',action:'preview-visible',visible:previewInView},location.origin);}
   else{frame.contentWindow.postMessage({type:'mars-archive-command',action:'select',id:state.block},location.origin);if(pendingAtlas){frame.contentWindow.postMessage({type:'mars-archive-command',action:pendingAtlas},location.origin);pendingAtlas=null;}}
 }
 if(isPreview&&d?.type==='mars-atlas-height'&&Number.isFinite(d.height)){frame.style.height=Math.max(isPreview?320:500,Math.min(4000,d.height))+'px';}
 if(!isPreview&&d?.type==='mars-atlas-selection'){state.block=records.some(r=>r.id===d.id)?d.id:'estate';}
 if(!isPreview&&d?.type==='mars-atlas-ask'){ask(selected()?'Tell me about '+selected().label:'Summarize the vineyard blocks');}
});
function route(){const page=location.hash.slice(1);state.page=[...pages,'atlas','startup'].includes(page)?page:'signin';if(state.page==='signin')state.messages=[];render();requestAnimationFrame(()=>{window.scrollTo({top:0,left:0,behavior:'instant'});if(state.page==='startup')$('.terminal-enter')?.focus({preventScroll:true});});if(state.page==='chat'&&state.messages.length){$('.messages').scrollTop=$('.messages').scrollHeight;}}
window.addEventListener('hashchange',route);
window.addEventListener('focus',()=>{if(state.page==='startup')$('.terminal-enter')?.focus({preventScroll:true});});
window.addEventListener('keydown',e=>{if(state.page==='startup'&&(e.key==='Enter'||e.key==='Return'||e.code==='Enter'||e.code==='NumpadEnter')){e.preventDefault();e.stopPropagation();navigate('vineyard');}},true);
route();
