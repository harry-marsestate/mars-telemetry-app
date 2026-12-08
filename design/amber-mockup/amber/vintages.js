// Design samples only. Replace this adapter with dated observations when connected.
export const vintages = [
  {year:'2022',color:'#d87832',dash:'',note:'hot, compressed harvest'},
  {year:'2023',color:'#ffe3ad',dash:'8 5',note:'cool, long hang time'},
  {year:'2024',color:'#cba46e',dash:'2 5',note:'textbook, even ripening'},
  {year:'2025',color:'#ffcc50',dash:'12 4 2 4',note:'warm, early veraison'},
  {year:'2026',color:'#ffad66',dash:'',note:'current vintage'}
];
export const metrics = {
  'Air temperature':{unit:'°F',base:62,amp:13,delta:2.7,digits:1},
  'Growing degree days':{unit:'°F·d',base:3400,amp:0,delta:100,digits:0},
  'Soil moisture':{unit:'% VWC',base:26,amp:4,delta:-1.4,digits:1},
  'Soil temperature':{unit:'°F',base:60,amp:7,delta:1.5,digits:1},
  'Humidity':{unit:'%',base:58,amp:18,delta:-3,digits:0},
  'VPD':{unit:'kPa',base:1.1,amp:.5,delta:.12,digits:2},
  'Diurnal range':{unit:'°F',base:25,amp:6,delta:1.2,digits:1},
  'Precipitation':{unit:'in / day',base:0,amp:.18,delta:0,digits:2},
  'Reference ET':{unit:'in / day',base:.13,amp:.05,delta:.007,digits:2},
  'Wind speed':{unit:'mph',base:8,amp:5,delta:.4,digits:1},
  'Solar & UV':{unit:'W/m²',base:500,amp:400,delta:30,digits:0}
};
const previewNow = new Date();
const previewDay = Math.floor((Date.UTC(previewNow.getFullYear(),previewNow.getMonth(),previewNow.getDate())-Date.UTC(previewNow.getFullYear(),0,1))/86400000)+1;
const currentVintage = vintages.at(-1).year;
export function climateMode(state){
 return state.years.length>1?'COMPARING VINTAGES':state.years[0]!==currentVintage?'HISTORICAL':'LIVE';
}
const selected = state => vintages.filter(v=>state.years.includes(v.year));
export const yearLabel = state => [...state.years].sort().join(' + ');
export function swatch(v){return `<svg class="vintage-swatch" viewBox="0 0 28 8" aria-hidden="true"><path d="M0 4H28" stroke="${v.color}" stroke-width="2" stroke-dasharray="${v.dash}"/></svg>`;}
export function selector(state){return `<div class="vintage-control"><span class="eyebrow" id="vintage-label">VINTAGES / COMPARE</span><details id="vintage-picker"><summary aria-labelledby="vintage-label vintage-selection"><span id="vintage-selection">${yearLabel(state)}</span><span aria-hidden="true">▾</span></summary><fieldset><legend>Select one or more vintages</legend>${vintages.map(v=>`<label><input type="checkbox" aria-label="Vintage ${v.year}" value="${v.year}" ${state.years.includes(v.year)?'checked':''}>${swatch(v)}<span><b>${v.year}</b>${v.year===currentVintage?'<small>Current vintage</small>':''}</span></label>`).join('')}<p>Simulated climate data</p></fieldset></details><a class="comparison-jump" href="#climate-signals" data-climate-jump>VIEW ${state.years.length>1?'COMPARISON':'CLIMATE SIGNALS'} ↓</a></div>`;}
function value(metric,year,day,hour=12){
  const m=metrics[metric], i=+year-2022, offset=[1.3,-1.5,0,.8,.5][i];
  const season=Math.sin((day-100)/365*Math.PI*2), weather=Math.sin(day*.41+i*.8)*.65+Math.cos(day*.17+i)*.35;
  const daily=Math.sin((hour-8)/24*Math.PI*2);
  if(metric==='Growing degree days')return (m.base+offset*180)*Math.pow(Math.max(0,Math.min(1,(day-90)/214)),1.2);
  if(metric==='Precipitation')return Math.max(0,(Math.sin(day*.7+i)*.6+Math.cos(day*.21+i)*.4-.62)*1.1);
  if(metric==='Solar & UV')return Math.max(0,Math.sin((hour-6)/12*Math.PI))*(650+season*220+offset*25+weather*80);
  const reverse=['Humidity','Soil moisture'].includes(metric)?-1:1;
  return Math.max(0,m.base+offset*m.delta+m.amp*(season*.45+weather*.35+daily*.55)*reverse);
}
export function series(state,metric=state.metric){
  // Common month/day domain; every vintage is aligned to the same calendar window.
  const count=state.period==='1D'?24:state.period==='5D'?120:state.period==='30D'?30:previewDay;
  return selected(state).map(v=>({...v,points:Array.from({length:count},(_,i)=>{
    const hourly=['1D','5D'].includes(state.period);
    const hourOffset=previewNow.getHours()-(count-1-i);
    const day=hourly?previewDay+Math.floor(hourOffset/24):previewDay-(count-1-i);
    const hour=hourly?((hourOffset%24)+24)%24:previewNow.getHours();
    return {day,hour,value:value(metric,v.year,day,hour)};
  })}));
}

export function dateLabel(point,period){const d=new Date(Date.UTC(2025,0,point.day));return d.toLocaleDateString('en-GB',{day:'2-digit',month:'short',timeZone:'UTC'})+(['1D','5D'].includes(period)?` ${String(point.hour).padStart(2,'0')}:00`:'');}
export function format(value,metric){return value.toLocaleString('en-US',{minimumFractionDigits:metrics[metric].digits,maximumFractionDigits:metrics[metric].digits});}
export function cards(state){
 const mode=climateMode(state),points=series(state)[0].points,index=points.length-1,point=points[index];
 return ['Air temperature','Humidity','Growing degree days','Soil moisture','VPD','Diurnal range'].map(metric=>`<div><span>${metric==='Growing degree days'?'GDD TO DATE':metric.toUpperCase()}</span><div class="vintage-card-values">${selected(state).map(v=>`<div style="color:${v.color}">${swatch(v)}<span>${mode==='LIVE'?'NOW':v.year}</span><b>${format(value(metric,v.year,point.day,point.hour),metric)}<small>${metrics[metric].unit}</small></b></div>`).join('')}</div>${mode!=='LIVE'||metric==='Growing degree days'?`<p>${mode==='LIVE'?'':dateLabel(point,state.period)}${metric==='Growing degree days'?(mode==='LIVE'?'':' · ')+'Base 50 °F':''}</p>`:''}</div>`).join('');
}
export function chartGeometry(data,width){
 const values=data.flatMap(s=>s.points.map(p=>p.value));
 const min=Math.min(...values),max=Math.max(...values),pad=Math.max((max-min)*.12,max*.03,.01);
 const lo=Math.max(0,min-pad),hi=max+pad,left=48,right=22;
 return {lo,hi,left,right,x:i=>left+i/(data[0].points.length-1)*(width-left-right),y:v=>210-(v-lo)/(hi-lo)*180};
}
export function chart(state,width=1000){
  const data=series(state),m=metrics[state.metric],{lo,hi,x,y,left,right}=chartGeometry(data,width);
  return `<div class="comparison-caption"><span id="climate-caption">${climateMode(state)} / ${yearLabel(state)}</span><span>${m.unit}${state.metric==='Solar & UV'?' · solar irradiance':''}</span></div><div class="vintage-legend" aria-label="Vintage legend">${data.map(v=>`<span style="color:${v.color}">${swatch(v)}${v.year}</span>`).join('')}</div><div class="climate-plot"><svg tabindex="0" class="vintage-chart" viewBox="0 0 ${width} 250" preserveAspectRatio="none" role="img" aria-label="Illustrative ${state.metric} comparison for vintages ${yearLabel(state)}, aligned to calendar dates. Hover or use the arrow keys to inspect values. Values are design samples, not measured history.">${Array.from({length:5},(_,i)=>{const v=lo+(hi-lo)*i/4;return `<path d="M48 ${y(v)}H${width-22}" stroke="#50341e" stroke-width=".6"/><text x="40" y="${y(v)+4}" text-anchor="end">${format(v,state.metric)}</text>`;}).join('')}${data.map(v=>`<polyline data-vintage="${v.year}" points="${v.points.map((p,i)=>`${x(i).toFixed(2)},${y(p.value).toFixed(2)}`).join(' ')}" fill="none" stroke="${v.color}" stroke-dasharray="${v.dash}" stroke-width="2" vector-effect="non-scaling-stroke"/>`).join('')}${(width<500?[0,.5,1]:[0,.25,.5,.75,1]).map(t=>{const i=Math.round(t*(data[0].points.length-1));return `<text x="${x(i)}" y="240" text-anchor="${t===0?'start':t===1?'end':'middle'}">${dateLabel(data[0].points[i],state.period)}</text>`;}).join('')}<line id="chart-crosshair" x1="${width-22}" x2="${width-22}" y1="25" y2="215" stroke="#f0d5a9" stroke-opacity=".45" stroke-dasharray="3 4"/><g id="chart-markers">${data.map(v=>`<circle data-point-year="${v.year}" r="4" fill="#100b07" stroke="${v.color}" stroke-width="1.8" vector-effect="non-scaling-stroke"/>`).join('')}</g></svg><div id="chart-tooltip" class="chart-tooltip" role="status" hidden></div></div>`;
}
let chartObserver=null,observedChart=null,lastChartWidth=0;
export function bindChart(state){
 const container=document.querySelector('#climate-chart');if(!container)return;
 const style=getComputedStyle(container),width=Math.max(250,container.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight));
 lastChartWidth=width;container.innerHTML=chart(state,width);
 if(observedChart!==container){chartObserver?.disconnect();observedChart=container;chartObserver=new ResizeObserver(()=>{const css=getComputedStyle(container),w=container.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight);if(Math.abs(w-lastChartWidth)>1)bindChart(state);});chartObserver.observe(container);}
 const data=series(state),geometry=chartGeometry(data,width),svg=container.querySelector('.vintage-chart'),tooltip=container.querySelector('#chart-tooltip'),plot=container.querySelector('.climate-plot');
 const line=container.querySelector('#chart-crosshair'),markers=container.querySelector('#chart-markers');
 const mode=climateMode(state),last=data[0].points.length-1;
 let activeIndex=last;
 document.querySelector('#climate-caption').textContent=mode==='LIVE'?'CURRENT CONDITIONS':`${mode} / ${yearLabel(state)} · SAME CALENDAR DATES`;
 function hide(){tooltip.hidden=true;line.style.visibility='hidden';markers.style.visibility='hidden';}
 function inspect(index){
   activeIndex=Math.max(0,Math.min(last,Math.round(index)));
   const point=data[0].points[activeIndex],x=geometry.x(activeIndex);
   tooltip.innerHTML=`<div class="chart-tooltip-date">${dateLabel(point,state.period)}</div>${data.map(v=>`<div class="chart-tooltip-value" style="color:${v.color}">${swatch(v)}<span>${v.year}</span><b>${format(v.points[activeIndex].value,state.metric)} <small>${metrics[state.metric].unit}</small></b></div>`).join('')}`;
   tooltip.hidden=false;line.style.visibility='visible';markers.style.visibility='visible';
   line.setAttribute('x1',x);line.setAttribute('x2',x);
   data.forEach(v=>{const dot=container.querySelector(`[data-point-year="${v.year}"]`);dot.setAttribute('cx',x);dot.setAttribute('cy',geometry.y(v.points[activeIndex].value));});
   const pixelX=x/width*plot.clientWidth,tipWidth=tooltip.offsetWidth;
   tooltip.style.left=`${Math.max(0,Math.min(plot.clientWidth-tipWidth,pixelX+tipWidth+18>plot.clientWidth?pixelX-tipWidth-18:pixelX+18))}px`;
 }
 function inspectPointer(e){const r=svg.getBoundingClientRect();const fraction=((e.clientX-r.left)/r.width*width-geometry.left)/(width-geometry.left-geometry.right);inspect(fraction*last);}
 svg.onpointermove=inspectPointer;
 svg.onpointerdown=inspectPointer;
 svg.onpointerleave=hide;
 svg.onpointercancel=hide;
 svg.onfocus=()=>inspect(last);
 svg.onblur=hide;
 svg.onkeydown=e=>{
   if(e.key==='Escape'){hide();return;}
   if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
   e.preventDefault();inspect(e.key==='Home'?0:e.key==='End'?last:activeIndex+(e.key==='ArrowLeft'?-1:1));
 };
 hide();
}

// Illustrative full-vintage labour totals, not estate work logs.
export const labourSamples={
 '2022':[370,168,176,158,110],
 '2023':[425,192,205,136,142],
 '2024':[382,175,159,148,118],
 '2025':[408,186,164,152,130],
 '2026':[396,181,153,144,124]
};
export function labour(state){
 const years=selected(state),operations=['Canopy management','Animals','Disease control','Harvest','Crop thinning'];
 return `<section class="labour panel"><div class="section-header"><h2>03 / LABOUR BY OPERATION</h2><span class="badge dim">SAMPLE TOTALS</span></div><div class="labour-comparison-caption"><span>${years.length>1?'COMPARING':'VIEWING'} ${yearLabel(state)}</span><span>ANNUAL HOURS</span></div><div class="vintage-legend" aria-label="Labour vintage legend">${years.map(v=>`<span style="color:${v.color}">${swatch(v)}${v.year}</span>`).join('')}</div><div class="labour-comparison-grid">${operations.map((name,index)=>`<section class="labour-operation"><h3>${name}</h3><div class="labour-hour-axis"><span>0</span><span>225</span><span>450 H</span></div>${years.map(v=>`<div class="labour-year" data-labour-year="${v.year}" style="--vintage-color:${v.color}"><span>${v.year}</span><div class="labour-bar" aria-hidden="true"><i style="width:${labourSamples[v.year][index]/450*100}%"></i></div><strong>${labourSamples[v.year][index]} <small>h</small></strong></div>`).join('')}</section>`).join('')}</div></section>`;
}
