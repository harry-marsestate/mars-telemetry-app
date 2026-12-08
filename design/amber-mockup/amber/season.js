// Calendar-based planning display, independent of telemetry vintage comparisons.
export const seasonVintage = 2027;
const dayMs=86400000;
const stages=[
 {name:'Dormancy',label:'NOV — MAR',start:Date.UTC(2026,10,1)},
 {name:'Budburst',label:'APR',start:Date.UTC(2027,3,1)},
 {name:'Growth',label:'MAY',start:Date.UTC(2027,4,1)},
 {name:'Flowering',label:'JUN',start:Date.UTC(2027,5,1)},
 {name:'Veraison',label:'JUL — AUG',start:Date.UTC(2027,6,1)},
 {name:'Harvest',label:'SEP — OCT',start:Date.UTC(2027,8,1)}
];
const cycleEnd=Date.UTC(2027,10,1);
// Projected design target; replace when the estate supplies its 2027 picking plan.
const harvestTarget=Date.UTC(2027,8,15);
export function seasonStatus(now=new Date()){
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Singapore',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
 const get=type=>Number(parts.find(p=>p.type===type).value);
 const today=Date.UTC(get('year'),get('month')-1,get('day'));
 const index=Math.max(0,stages.findLastIndex(s=>today>=s.start));
 const complete=today>=cycleEnd;
 return {today,index,complete,phase:complete?'Cycle complete':today<stages[0].start?'Upcoming season':stages[index].name,days:Math.max(0,Math.ceil((harvestTarget-today)/dayMs)),targetPassed:today>=harvestTarget,progress:Math.max(0,Math.min(100,(today-stages[0].start)/(cycleEnd-stages[0].start)*100))};
}
export function seasonMarkup(now=new Date()){
 const s=seasonStatus(now);
 return `<section class="season-overview" aria-label="2027 vintage annual cycle"><div class="season-summary"><div class="season-identity"><span class="eyebrow">THE GROWING SEASON / 2027 VINTAGE</span><h2>${s.phase}<span class="season-now">${s.complete?'COMPLETE':'NOW'}</span></h2></div><div class="season-countdown">${s.targetPassed?`<strong>${s.complete?'2027':'Harvest'}</strong><span>${s.complete?'VINTAGE COMPLETE':'PROJECTED WINDOW'}</span>`:`<strong>${s.days}<small>days</small></strong><span>TO PROJECTED HARVEST</span>`}<small>15 SEP 2027 · ESTIMATE</small></div></div><div class="season-cycle"><div class="season-progress" aria-hidden="true"><i style="width:${s.progress}%"></i><b style="left:${s.progress}%"></b></div><ol>${stages.map((stage,i)=>`<li class="${i===s.index&&!s.complete?'is-current':''}" ${i===s.index&&!s.complete?'aria-current="step"':''} style="flex:${((stages[i+1]?.start??cycleEnd)-stage.start)/dayMs}"><span>${stage.name}</span><small>${stage.label}</small></li>`).join('')}</ol></div></section>`;
}
let refreshTimer;
export function bindSeason(){
 clearInterval(refreshTimer);
 const section=document.querySelector('.season-overview');
 if(!section)return;
 refreshTimer=setInterval(()=>{const current=document.querySelector('.season-overview');if(current)current.outerHTML=seasonMarkup();},60000);
}
