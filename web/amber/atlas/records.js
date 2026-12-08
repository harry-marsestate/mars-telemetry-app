import {blocks,features,inside} from './geometry.js';
import {elevation} from './terrain-data.js';

export const recordDate='10 MAR 2025';
// Approximate subdivisions transferred from the dated Silverado layout. These
// coordinates describe map traces; the recorded acreage is not calculated here.
function clip(poly,a,b,keep){const cross=p=>(b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0]),sign=Math.sign(cross(keep)),out=[];for(let i=0;i<poly.length;i++){const p=poly[i],q=poly[(i+1)%poly.length],u=cross(p)*sign,v=cross(q)*sign;if(u>=0)out.push(p);if((u>=0)!==(v>=0)){const t=u/(u-v);out.push([p[0]+t*(q[0]-p[0]),p[1]+t*(q[1]-p[1])])}}return out}
const east=blocks[0].polygon,west=blocks[1].polygon;
const dc=[[1149,423],[945,706]],cb=[[1200,423],[944,779]],ab=[[1046,635],[1160,704]];
const d=clip(east,...dc,[1000,580]),c=clip(clip(east,...dc,[1100,580]),...cb,[1080,550]),cab=clip(east,...cb,[1220,530]);
const south=[[377,997],[480,991],[592,978],[614,946],[646,932],[682,941],[709,966],[762,977],[836,985],[897,1008],[844,1080],[816,1084],[746,1067],[698,1049],[651,1046],[615,1068],[592,1115],[521,1138],[374,1102]];
export const blockRecords=[
 {id:'mrs1a',label:'MRS-1A',variety:'Cabernet Sauvignon',clone:'30',rootstock:'110R',spacing:[7,4],acres:1.12,rows:'1–27',anchor:[1043,805],polygon:clip(cab,...ab,[1030,820]),color:0xffbc68,position:'Southern portion of the eastern planting',history:'',source:'mrs1'},
 {id:'mrs1b',label:'MRS-1B',variety:'Cabernet Sauvignon',clone:'30',rootstock:'110R',spacing:[7,4],acres:.98,rows:'5–27',anchor:[1160,555],polygon:clip(cab,...ab,[1190,530]),color:0xffbc68,position:'Northeastern portion of the eastern planting',history:'',source:'mrs1'},
 {id:'mrs1c',label:'MRS-1C',variety:'Cabernet Franc',clone:'214',rootstock:'110R',spacing:[7,4],acres:.60,rows:'28–35',anchor:[1055,603],polygon:c,color:0xe78f4b,position:'Central western strip of the eastern planting',history:'',source:'mrs1'},
 {id:'mrs1d',label:'MRS-1D',variety:'Petit Verdot',clone:'1058',rootstock:'110R',spacing:[7,4],acres:.29,rows:'36–41',anchor:[1005,585],polygon:d,color:0xffdc9d,position:'Northwestern strip of the eastern planting',history:'',source:'mrs1'},
 {id:'mrs2',label:'MRS-2',variety:'Cabernet Sauvignon',clone:'337 & 7',rootstock:'101-14',spacing:[8,5],acres:2.91,rows:'1–78',anchor:[650,865],polygon:west,color:0xffbc68,position:'Western planting',history:'',source:'mrs23',planted:'2001 (2024 report)'},
 {id:'mrs3',label:'MRS-3',variety:'Cabernet Sauvignon',clone:'169',rootstock:'110R',spacing:[8,3],acres:1.45,rows:'1–68',anchor:[523,1046],polygon:south,color:0xffbc68,position:'Southern planting; spans two parcels',history:'',source:'mrs3',planted:'2014 (2024 reports)'}
];
blocks.splice(0,blocks.length,...blockRecords.map(r=>({...r,name:r.label,direction:r.id==='mrs2'?[.47,-.883]:r.id==='mrs3'?[.43,-.903]:[Math.sin(35*Math.PI/180),-Math.cos(35*Math.PI/180)]})));
const featureData=r=>({code:r.label+' / LAYOUT RECORD · '+recordDate,name:r.label,text:r.variety,anchor:r.anchor,record:r,facts:[['Recorded area',r.acres.toFixed(2)+' acres'],['Clone',r.clone],['Rootstock',r.rootstock],['Spacing',r.spacing.join(' × ')+' ft'],['Rows in record',r.rows],['Position',r.position],...(r.planted?[['Planting year',r.planted]]:[]) ]});
blockRecords.forEach(r=>features[r.id]=featureData(r));
features.estate={code:'MRS / THREE BLOCKS · SIX PLANTING UNITS',name:'The estate, in detail.',text:'The March 2025 Silverado layout records three blocks (Block 1, Block 2, Block 3), with Block 1 divided into four sub-blocks (MRS-1A to 1D): six planting units across 7.35 recorded acres. Select a block to inspect its variety, clone, rootstock and planting records.',facts:[['Recorded vineyard area','7.35 acres · sum of the 2025 block table'],['Varieties','Cabernet Sauvignon · Cabernet Franc · Petit Verdot'],['Ground surface','USGS 2023 lidar-derived terrain']],anchor:[865,730]};
features.east={code:'MRS-1 / FOUR SUB-BLOCKS',name:'MRS-1 planting',text:'MRS-1A and 1B are Cabernet Sauvignon; 1C is Cabernet Franc; 1D is Petit Verdot in the March 2025 layout. The four recorded areas total 2.99 acres.',facts:[['Blocks','MRS-1A · 1B · 1C · 1D'],['Area','2.99 recorded acres'],['Rootstock','110R in all four 2025 entries'],['Spacing','7 × 4 ft in the 2025 layout']],anchor:[1091,680]};
features.west=features.mrs2;features.south=features.mrs3;
/* AMBER: residence names/facts from the survey removed; see the override below */
features.creek.text='The mapped Burton Creek alignment occupies the wooded northwest ravine. Its surrounding landform now follows USGS lidar-derived elevations. Flow and water depth are not represented.';features.creek.facts[2]=['Landform','USGS 2023 ground surface'];
features.upper.anchor=[1317,450];features.lower.anchor=[657,1100];


export function blockElevationRange(record){if(record.elevationRange)return record.elevationRange;let lo=Infinity,hi=-Infinity;const xs=record.polygon.map(p=>p[0]),ys=record.polygon.map(p=>p[1]);for(let y=Math.min(...ys);y<=Math.max(...ys);y+=6)for(let x=Math.min(...xs);x<=Math.max(...xs);x+=6){if(!inside(x,y,record.polygon))continue;const z=elevation(x,y);lo=Math.min(lo,z);hi=Math.max(hi,z)}for(const p of record.polygon){const z=elevation(...p);lo=Math.min(lo,z);hi=Math.max(hi,z)}return record.elevationRange=[Math.floor(lo/.3048/5)*5,Math.ceil(hi/.3048/5)*5]}

/* AMBER: our data wins (DATA RULE 2; AMBER-CHANGES.md). The mockup's facts
   stay where we have nothing to compare (variety, clone, rootstock, spacing,
   sub-block acres, position); rows and planting year are ours, at block
   level and labelled with the block. Lookups use the atlas record id and our
   durable block id, never a display label. No sensor or climate values. */
import {blockForAtlasId} from './blocks-config.js';
for(const r of blockRecords){
  const b=blockForAtlasId(r.id); if(!b)continue;
  r.rows=`${b.ours.rows} (${b.block})`; r.planted=b.plantedShown; r.blockId=b.id;
  const f=features[r.id];
  f.facts=f.facts.filter(([k])=>k!=='Planting year').map(([k,v])=>k==='Rows in record'?['Rows in record',r.rows]:[k,v]);
  f.facts.push(['Planting year',`${b.plantedShown} (${b.block})`]);
}
for(const id of ['upper','lower']){features[id].name=id==='upper'?'Upper buildings':'Lower buildings';features[id].text='Buildings are shown for orientation; volumes are illustrative.';features[id].facts=[['Ground','USGS bare-earth terrain'],['Volumes','Building heights remain illustrative']];}
features.creek.facts=features.creek.facts.filter(([k])=>k!=='Source');
features.parcels.text='Approximate outline, for orientation only.';features.parcels.facts=[];
