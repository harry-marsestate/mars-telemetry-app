import * as THREE from 'three';
import {OrbitControls} from './vendor/OrbitControls.js';
import {METERS_PER_PIXEL as M,outer,divisions,blocks,creek,pond,roads,buildings,inside,relief,features} from './geometry.js';
import {blockRecords,blockElevationRange} from './records.js';
import {terrainMeta,elevation} from './terrain-data.js';

const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const viewport=$('#viewport'), status=$('#message');
const previewMode=document.body.classList.contains('atlas-preview');
let previewRotating=!matchMedia('(prefers-reduced-motion: reduce)').matches,previewVisible=true;
let selected='estate', view='iso', reliefFactor=1, autoOrbit=false, tourIndex=-1;
let renderer,scene,camera,controls,root;
const groups={}, pickables=[], blockMaterials={}, labelNodes=[], reliefGeometries=[];
let archiveReady=false;
const color={green:0xd69b58,amber:0xffbc68,cyan:0xe7d5ad,white:0xffe1ac};
const layerFor={east:'rows',west:'rows',south:'rows',creek:'water',access:'roads',upper:'buildings',lower:'buildings',parcels:'parcels'};
blockRecords.forEach(r=>layerFor[r.id]='rows');
const world=(p,offset=0)=>new THREE.Vector3((p[0]-865)*M,relief(...p)+offset,(p[1]-730)*M);
const say=s=>{status.textContent=s;};

function selectFeature(id,focus=false){
  id=({west:'mrs2',south:'mrs3','mrs-1a':'mrs1a','mrs-1b':'mrs1b','mrs-1c':'mrs1c','mrs-1d':'mrs1d','mrs-2':'mrs2','mrs-3':'mrs3'})[id]||id;
  if(!features[id])return;
  selected=id;$('#feature').value=id;
  const drawer=$('.atlas-inspector');
  if(drawer){$('#atlas-selection-label').textContent=id==='estate'?'Whole estate':features[id].name;if(archiveReady&&id!=='estate')drawer.open=true;}

  const f=features[id], info=$('#feature-info');info.replaceChildren();
  const code=document.createElement('div');code.className='feature-code';code.textContent=tourIndex>=0?'FIELD WALK':f.record?f.record.label:f.code;
  const title=document.createElement('h1');title.textContent=f.name;
  const body=document.createElement('p');body.textContent=tourIndex>=0?(f.record?f.record.variety:'Explore '+f.name.toLowerCase()+'.'):f.text;
  const dl=document.createElement('dl');dl.className='facts'+(f.record?' block-facts':'');
  for(const [key,value]of f.facts.filter(([key])=>tourIndex<0||['Recorded area','Clone','Spacing','Position'].includes(key))){const row=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=key;dd.textContent=key==='Rootstock'&&f.record?.conflict?'Unconfirmed':value;row.append(dt,dd);dl.append(row)}
  info.append(code,title,body,dl);
  if(f.record&&tourIndex<0){
    const r=f.record,range=blockElevationRange(r),terrain=document.createElement('p');terrain.className='terrain-record';terrain.textContent=`Ground model: about ${range[0].toLocaleString()}–${range[1].toLocaleString()} ft NAVD88. Approximate range from sampled terrain, not a surveyed block statistic.`;info.append(terrain);

  }
  $$('[data-record]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.record===id)));
  for(const [key,mat]of Object.entries(blockMaterials)){mat.color.setHex(key===id?0x96602c:0x44301a)}
  labelNodes.forEach(({id:labelId,node})=>node.setAttribute('aria-pressed',String(id===labelId)));
  if(focus)focusFeature(id);
  if(archiveReady)parent.postMessage({type:"mars-atlas-selection",id},location.origin);
}

function openDialog(id){$(id).showModal()}
for(const [button,dialog]of [['source-open','source-dialog'],['notes-open','notes-dialog'],['help-open','help-dialog'],['records-open','records-dialog'],['grade-open','grade-dialog']])$('#'+button).onclick=()=>openDialog('#'+dialog);
$$('[data-close]').forEach(b=>b.onclick=()=>b.closest('dialog').close());
$$('dialog').forEach(d=>d.addEventListener('click',e=>{if(e.target===d){const r=d.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close()}}));
$('#feature').onchange=e=>selectFeature(e.target.value);

const featureMenu=$('#feature');featureMenu.innerHTML='<option value="estate">Whole estate</option><optgroup label="All Blocks">'+blockRecords.map(r=>`<option value="${r.id}">${r.label} · ${r.variety}</option>`).join('')+'</optgroup><optgroup label="Landscape"><option value="creek">Burton Creek</option><option value="access">Access road</option><option value="upper">Northeast residence</option><option value="lower">Southern residence</option><option value="parcels">Parcel boundaries</option></optgroup>';
if($('#block-strip'))$('#block-strip').innerHTML=blockRecords.map(r=>`<button data-record="${r.id}" aria-pressed="false"><strong>${r.label}</strong><span>${r.acres.toFixed(2)} AC</span><small>${r.variety}</small></button>`).join('');
$$('[data-record]').forEach(b=>b.onclick=()=>selectFeature(b.dataset.record,true));
$('#records-body').innerHTML=blockRecords.map(r=>`<tr><th><button data-select-record="${r.id}">${r.label} ↗</button></th><td>${r.variety}</td><td>${r.clone}</td><td>${r.rootstock}${r.conflict?' *':''}</td><td>${r.spacing.join(' × ')} ft</td><td>${r.acres.toFixed(2)}</td><td>${r.rows}</td></tr>`).join('');
$$('[data-select-record]').forEach(b=>b.onclick=()=>{$('#records-dialog').close();selectFeature(b.dataset.selectRecord,true)});
buildGradeProfile();selectFeature('estate');


function buildGradeProfile(){
  const a=features.lower.anchor,b=features.upper.anchor,total=Math.hypot(b[0]-a[0],b[1]-a[1])*M/.3048,samples=[];
  for(let i=0;i<=100;i++){const t=i/100,x=a[0]+(b[0]-a[0])*t,y=a[1]+(b[1]-a[1])*t;samples.push(elevation(x,y)/.3048)}
  const low=Math.floor(Math.min(...samples)/10)*10,high=Math.ceil(Math.max(...samples)/10)*10,width=900,height=300,pad=90,x=i=>pad+i/100*(width-pad*2),y=z=>height-45-(z-low)/(high-low)*(height-85),svg=$('#grade-chart'),ns='http://www.w3.org/2000/svg';
  function add(tag,attrs,text){const e=document.createElementNS(ns,tag);Object.entries(attrs).forEach(([k,v])=>e.setAttribute(k,v));if(text)e.textContent=text;svg.append(e);return e}
  for(let z=low;z<=high;z+=10){add('line',{x1:pad,x2:width-pad,y1:y(z),y2:y(z),stroke:'#65431f','stroke-width':1});add('text',{x:pad-10,y:y(z)+4,fill:'#c89c6c','text-anchor':'end','font-size':12},z.toLocaleString()+' ft')}
  const path=samples.map((z,i)=>(i?'L':'M')+x(i)+','+y(z)).join(' ');add('path',{d:path+' L'+x(100)+','+y(low)+' L'+x(0)+','+y(low)+' Z',fill:'#ffad5014'});add('path',{d:path,fill:'none',stroke:'#ffb95f','stroke-width':3});
  for(const i of[0,25,50,75,100])add('text',{x:x(i),y:height-13,fill:'#c89c6c','text-anchor':'middle','font-size':12},Math.round(total*i/100)+' ft');
  add('circle',{cx:x(0),cy:y(samples[0]),r:5,fill:'#ffe1ac'});add('circle',{cx:x(100),cy:y(samples[100]),r:5,fill:'#ffe1ac'});
  $('#grade-summary').textContent=`At the sampled points, the southern residence ground is about ${Math.round(samples[0]).toLocaleString()} ft and the northeast residence ground about ${Math.round(samples[100]).toLocaleString()} ft—a difference of about ${Math.round(samples[0])-Math.round(samples[100])} ft. The section crosses the central road and eastern planting.`;
  $('#grade-distance').textContent=`STRAIGHT SECTION / ${Math.round(total).toLocaleString()} FT / USGS NAVD88`;
}

function lineGeometry(vertices){const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));return geometry}
function segments(group,vertices,c,opacity=1){const mesh=new THREE.LineSegments(lineGeometry(vertices),new THREE.LineBasicMaterial({color:c,transparent:opacity<1,opacity}));group.add(mesh);return mesh}
function sampledPath(path,closed=false,step=5){const result=[];for(let i=0;i<path.length-(closed?0:1);i++){const a=path[i],b=path[(i+1)%path.length],n=Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/step);for(let j=0;j<n;j++)result.push([a[0]+(b[0]-a[0])*j/n,a[1]+(b[1]-a[1])*j/n])}result.push(closed?path[0]:path.at(-1));return result}
function pathLine(group,path,c,offset=1,closed=false,opacity=1){const points=sampledPath(path,closed).map(p=>world(p,offset)),geo=new THREE.BufferGeometry().setFromPoints(points),line=new THREE.Line(geo,new THREE.LineBasicMaterial({color:c,transparent:opacity<1,opacity}));group.add(line);return line}
function polygonMesh(poly,material,offset=1){
  const triangles=THREE.ShapeUtils.triangulateShape(poly.map(p=>new THREE.Vector2(...p)),[]),vertices=[];
  function triangle(a,b,c,depth=0){const ab=Math.hypot(a[0]-b[0],a[1]-b[1]),bc=Math.hypot(c[0]-b[0],c[1]-b[1]),ca=Math.hypot(a[0]-c[0],a[1]-c[1]);if(Math.max(ab,bc,ca)>24&&depth<10){const mid=(p,q)=>[(p[0]+q[0])/2,(p[1]+q[1])/2];if(ab>=bc&&ab>=ca){const m=mid(a,b);triangle(a,m,c,depth+1);triangle(m,b,c,depth+1)}else if(bc>=ca){const m=mid(b,c);triangle(a,b,m,depth+1);triangle(a,m,c,depth+1)}else{const m=mid(c,a);triangle(a,b,m,depth+1);triangle(m,b,c,depth+1)}}else{for(const p of[a,b,c])vertices.push(...world(p,offset).toArray())}}
  triangles.forEach(t=>triangle(...t.map(i=>poly[i])));
  const mesh=new THREE.Mesh(lineGeometry(vertices),material);return mesh;
}
function createTerrain(){
  const nx=192,nz=144,x0=49,x1=1630,z0=146,z1=1310,vertices=[],indices=[],wire=[];
  for(let j=0;j<=nz;j++)for(let i=0;i<=nx;i++){const p=[x0+(x1-x0)*i/nx,z0+(z1-z0)*j/nz];vertices.push(...world(p).toArray());if(i<nx&&j<nz){const a=j*(nx+1)+i;indices.push(a,a+nx+1,a+1,a+1,a+nx+1,a+nx+2)}}
  const geo=lineGeometry(vertices);geo.setIndex(indices);
  groups.terrain.add(new THREE.Mesh(geo,new THREE.MeshBasicMaterial({color:0x20150c,side:THREE.DoubleSide,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1})));
  for(let j=0;j<=nz;j++)for(let i=0;i<=nx;i++){const a=(j*(nx+1)+i)*3;if(i<nx)wire.push(...vertices.slice(a,a+3),...vertices.slice(a+3,a+6));if(j<nz){const b=a+(nx+1)*3;wire.push(...vertices.slice(a,a+3),...vertices.slice(b,b+3))}}
  segments(groups.terrain,wire,0x93652e,.22);
  const boundary=sampledPath([[x0,z0],[x1,z0],[x1,z1],[x0,z1]],true,20),sides=[],ribs=[];
  for(let i=0;i<boundary.length-1;i++){const a=world(boundary[i]),b=world(boundary[i+1]),c=a.clone().setY(-58),d=b.clone().setY(-58);sides.push(...a.toArray(),...c.toArray(),...b.toArray(),...b.toArray(),...c.toArray(),...d.toArray());ribs.push(...a.toArray(),...c.toArray(),...c.toArray(),...d.toArray())}
  groups.terrain.add(new THREE.Mesh(lineGeometry(sides),new THREE.MeshBasicMaterial({color:0x120c08,side:THREE.DoubleSide})));
  segments(groups.terrain,ribs,0x82552b,.38);pathLine(groups.terrain,[[x0,z0],[x1,z0],[x1,z1],[x0,z1]],0xbe8743,.5,true,.6);
  // Five-foot contours are generated from the USGS ground surface, not copied survey linework.
  const contourLines=[];
  for(let level=1800*.3048-600;level<=2180*.3048-600;level+=5*.3048)for(let j=0;j<nz;j++)for(let i=0;i<nx;i++){
    const x=x0+(x1-x0)*i/nx,z=z0+(z1-z0)*j/nz,dx=(x1-x0)/nx,dz=(z1-z0)/nz,p=[[x,z],[x+dx,z],[x+dx,z+dz],[x,z+dz]],hits=[];
    for(let e=0;e<4;e++){const a=p[e],b=p[(e+1)%4],ha=relief(...a),hb=relief(...b);if((ha<level)!==(hb<level)){const t=(level-ha)/(hb-ha);hits.push(new THREE.Vector3((a[0]+t*(b[0]-a[0])-865)*M,level+.25,(a[1]+t*(b[1]-a[1])-730)*M))}}
    for(let k=0;k+1<hits.length;k+=2)contourLines.push(...hits[k].toArray(),...hits[k+1].toArray());
  }
  segments(groups.contours,contourLines,0xe3a251,.47);
}
function createVineyards(){
  for(const block of blocks){
    const mat=new THREE.MeshBasicMaterial({color:0x44301a,side:THREE.DoubleSide});blockMaterials[block.id]=mat;
    const mesh=polygonMesh(block.polygon,mat,.65);mesh.userData.feature=block.id;groups.rows.add(mesh);pickables.push(mesh);
    pathLine(groups.rows,block.polygon,block.color,1.1,true,.95);
    const rows=[],posts=[],dir=new THREE.Vector2(...block.direction).normalize(),normal=new THREE.Vector2(-dir.y,dir.x),center=block.anchor;
    for(let offset=-800;offset<=800;offset+=block.spacing[0]*.3048/M){let prev=null;for(let along=-850;along<=850;along+=4){const p=[center[0]+normal.x*offset+dir.x*along,center[1]+normal.y*offset+dir.y*along];if(inside(...p,block.polygon)){const a=world(p,1.5);if(prev)rows.push(...prev.toArray(),...a.toArray());if(along%32===0)posts.push(...world(p,.8).toArray(),...world(p,2.3).toArray());prev=a}else prev=null}}
    segments(groups.rows,rows,block.color,.85);segments(groups.rows,posts,0xe6a556,.55);
  }
}
function createRoads(){
  roads.forEach((road,index)=>{
    const curve=new THREE.CatmullRomCurve3(road.map(p=>new THREE.Vector3(p[0],0,p[1]))),points=curve.getPoints(Math.max(40,Math.round(curve.getLength()/5))),verts=[],left=[],right=[];
    points.forEach((p,i)=>{const tangent=curve.getTangent(i/(points.length-1)),n=new THREE.Vector2(-tangent.z,tangent.x).normalize().multiplyScalar(index<2?7:3);left.push([p.x+n.x,p.z+n.y]);right.push([p.x-n.x,p.z-n.y])});
    for(let i=0;i<points.length-1;i++){for(const p of[left[i],left[i+1],right[i],right[i],left[i+1],right[i+1]])verts.push(...world(p,1.15).toArray())}
    const mesh=new THREE.Mesh(lineGeometry(verts),new THREE.MeshBasicMaterial({color:index<2?0x64513b:0x3b2b1c,side:THREE.DoubleSide}));mesh.userData.feature='access';groups.roads.add(mesh);pickables.push(mesh);pathLine(groups.roads,left,0xcdb58b,1.4,false,.57);pathLine(groups.roads,right,0xcdb58b,1.4,false,.57);
  });
}
function createBuildings(){
  buildings.forEach(b=>{const avg=b.polygon.reduce((s,p)=>s+relief(...p),0)/b.polygon.length,points=b.polygon.map(p=>world(p).setY(avg)),vertices=[],edges=[];
    for(let i=0;i<4;i++){const a=points[i],c=points[(i+1)%4],at=a.clone().setY(avg+b.height),ct=c.clone().setY(avg+b.height);vertices.push(...a.toArray(),...c.toArray(),...at.toArray(),...at.toArray(),...c.toArray(),...ct.toArray());edges.push(...a.toArray(),...at.toArray(),...at.toArray(),...ct.toArray())}
    const tops=points.map(p=>p.clone().setY(avg+b.height));vertices.push(...tops[0].toArray(),...tops[1].toArray(),...tops[2].toArray(),...tops[0].toArray(),...tops[2].toArray(),...tops[3].toArray());
    const mesh=new THREE.Mesh(lineGeometry(vertices),new THREE.MeshBasicMaterial({color:0x8a6b45,side:THREE.DoubleSide}));mesh.userData.feature=b.id;groups.buildings.add(mesh);pickables.push(mesh);segments(groups.buildings,edges,color.white,.94);
    const ridgeA=tops[0].clone().lerp(tops[1],.5).add(new THREE.Vector3(0,2,0)),ridgeB=tops[2].clone().lerp(tops[3],.5).add(new THREE.Vector3(0,2,0));segments(groups.buildings,[...tops[0].toArray(),...ridgeA.toArray(),...tops[1].toArray(),...ridgeA.toArray(),...ridgeA.toArray(),...ridgeB.toArray(),...tops[2].toArray(),...ridgeB.toArray(),...tops[3].toArray(),...ridgeB.toArray()],color.white,.85);
  });
}
function createWater(){
  const line=pathLine(groups.water,creek,color.cyan,2.3,false,1);line.userData.feature='creek';pickables.push(line);
  const waterMesh=polygonMesh(pond,new THREE.MeshBasicMaterial({color:0x57452b,side:THREE.DoubleSide}),1.4);groups.water.add(waterMesh);pathLine(groups.water,pond,color.cyan,1.6,true,.9);
}
function createWoodland(){
  let seed=1984;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)|0;return(seed>>>0)/4294967296};
  const verts=[],roadPoints=roads.flatMap(p=>sampledPath(p,false,15));
  for(let i=0;i<1750;i++){const x=230+random()*1340,y=210+random()*1020;if(!inside(x,y,outer)||blocks.some(b=>inside(x,y,b.polygon)))continue;if(roadPoints.some(p=>Math.hypot(x-p[0],y-p[1])<22)||buildings.some(b=>Math.hypot(x-b.polygon[0][0],y-b.polygon[0][1])<65))continue;
    if(random()>.37)continue;const base=world([x,y],1),h=5+random()*8,r=2.5+random()*3,tip=base.clone().add(new THREE.Vector3(0,h,0)),ring=[];
    for(let j=0;j<5;j++){const a=j*Math.PI*2/5;ring.push(base.clone().add(new THREE.Vector3(Math.cos(a)*r,h*.25,Math.sin(a)*r)))}
    verts.push(...base.toArray(),...tip.toArray());for(let j=0;j<5;j++)verts.push(...ring[j].toArray(),...ring[(j+1)%5].toArray(),...ring[j].toArray(),...tip.toArray());
  }
  segments(groups.woodland,verts,0xaa7338,.40);
}
function createParcels(){pathLine(groups.parcels,outer,color.white,2.7,true,.95);divisions.forEach(p=>pathLine(groups.parcels,p,color.white,2.7,false,.78))}
function createLabels(){
  const leaders=document.createElementNS('http://www.w3.org/2000/svg','svg');leaders.classList.add('label-leaders');$('#labels').append(leaders);
  for(const id of[...blockRecords.map(r=>r.id),'creek','upper','lower']){const node=document.createElement('button');node.className='label';node.dataset.id=id;node.textContent=features[id].name.toUpperCase();node.setAttribute('aria-label','Inspect '+features[id].name);node.setAttribute('aria-pressed','false');node.onclick=()=>selectFeature(id);$('#labels').append(node);const leader=document.createElementNS('http://www.w3.org/2000/svg','line');leader.setAttribute('stroke',id==='creek'?'#e7d5ad':'#d49b5d');leader.setAttribute('stroke-opacity','.5');leaders.append(leader);labelNodes.push({id,node,leader,anchor:world(features[id].anchor,id==='upper'||id==='lower'?17:5)})}
}
function updateLabels(){
  const width=viewport.clientWidth,height=viewport.clientHeight,placed=[];
  const entries=[...labelNodes].sort((a,b)=>(b.id===selected)-(a.id===selected));
  for(const entry of entries){
    const p=entry.anchor.clone();const ground=relief(...features[entry.id].anchor);p.y=ground*reliefFactor+(entry.anchor.y-ground);p.project(camera);
    const layer=groups[layerFor[entry.id]],visible=(!['creek','upper','lower'].includes(entry.id)||selected===entry.id)&&$('#label-toggle').checked&&layer?.visible&&p.z<1&&p.z>-1&&Math.abs(p.x)<.94&&Math.abs(p.y)<.92;
    entry.node.hidden=!visible;entry.leader.style.display=visible?'':'none';if(!visible)continue;
    const ax=(p.x+1)/2*width,ay=(-p.y+1)/2*height,w=entry.node.offsetWidth,h=entry.node.offsetHeight;
    let chosen;
    for(const [dx,dy]of [[0,-15],[0,-52],[0,45],[-60,-35],[60,-35],[0,-90],[0,80],[-110,0],[110,0]]){
      const x=THREE.MathUtils.clamp(ax+dx,w/2+18,width-w/2-18),y=THREE.MathUtils.clamp(ay+dy,h+18,height-18),box={left:x-w/2-5,right:x+w/2+5,top:y-h-5,bottom:y+5};
      if(!placed.some(q=>box.left<q.right&&box.right>q.left&&box.top<q.bottom&&box.bottom>q.top)){chosen={x,y,box};break}
    }
    if(!chosen){entry.node.hidden=true;entry.leader.style.display='none';continue}
    placed.push(chosen.box);entry.node.style.left=chosen.x+'px';entry.node.style.top=chosen.y+'px';
    entry.leader.setAttribute('x1',ax);entry.leader.setAttribute('y1',ay);entry.leader.setAttribute('x2',chosen.x);entry.leader.setAttribute('y2',chosen.y>ay?chosen.y-h:chosen.y);
  }
  const angle=Math.atan2(camera.position.x-controls.target.x,camera.position.z-controls.target.z);$('#compass-arrow').style.transform=`rotate(${-angle*180/Math.PI}deg)`;
  $('#camera-readout').textContent=`AZ ${((angle*180/Math.PI+360)%360).toFixed(0).padStart(3,'0')}° / ZOOM ${camera.zoom.toFixed(2)}×`;
}
function fitZoom(){const width=viewport.clientWidth,height=viewport.clientHeight;return Math.min(width/760,(height-(document.body.classList.contains("archive-embed")?60:0))/610)*600/height*(document.body.classList.contains("archive-full")?1:document.body.classList.contains("archive-embed")?1.18:1)}
function moveCamera(position,target,zoom){if(!camera)return;autoOrbit=false;controls.autoRotate=false;$('#orbit').setAttribute('aria-pressed','false');camera.position.copy(position);controls.target.copy(target);camera.zoom=zoom;camera.updateProjectionMatrix();controls.update();}
function setView(id,instant=false){if(!camera)return;view=id;const poses={iso:[480,790,760],plan:[0,1100,11.01],south:[0,440,1000],east:[1000,440,0]},target=new THREE.Vector3(-10,document.body.classList.contains("archive-embed")?-10:30,0);moveCamera(new THREE.Vector3(...poses[id]).add(target),target,fitZoom(),instant);$$('[data-view]').forEach(b=>{b.classList.toggle('selected',b.dataset.view===id);b.setAttribute('aria-pressed',String(b.dataset.view===id))});$('#view-status').textContent=(id==='iso'?'ISOMETRIC':id.toUpperCase())+' · USGS GROUND / '+reliefFactor.toFixed(1)+'×';}
function focusFeature(id){if(!camera)return;if(id==='estate'||id==='parcels'){setView('iso');say('Showing the complete estate and its parcel framework.');return}const layer=layerFor[id];if(layer&&!groups[layer].visible)setLayer(layer,true);const target=world(features[id].anchor);target.y*=reliefFactor;const offset=camera.position.clone().sub(controls.target);moveCamera(target.clone().add(offset),target,fitZoom()*(id==='upper'||id==='lower'?3:1.7));say('Focused on '+features[id].name+'. Drag to inspect from another angle.');}
function freeView(){view='free';$('#view-status').textContent='FREE ORBIT · USGS GROUND / '+reliefFactor.toFixed(1)+'×';$$('[data-view]').forEach(b=>{b.classList.remove('selected');b.setAttribute('aria-pressed','false')})}
function rotateCamera(angle,tilt=0){if(!camera)return;freeView();autoOrbit=false;$('#orbit').setAttribute('aria-pressed','false');const spherical=new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));spherical.theta+=angle;spherical.phi=THREE.MathUtils.clamp(spherical.phi+tilt,.03,1.46);camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(spherical));controls.update();}
function zoomCamera(factor){if(!camera)return;camera.zoom=THREE.MathUtils.clamp(camera.zoom*factor,.25,7);camera.updateProjectionMatrix();}
function reset(){endTour(false);reliefFactor=1;$('#relief').value='1';$('#relief-value').textContent='1.0×';applyRelief(1);Object.keys(groups).forEach(k=>setLayer(k,true));$('#label-toggle').checked=true;$('#glow-toggle').checked=true;viewport.classList.add('glow');selectFeature('estate');setView('iso');say('Estate overview restored. All layers visible.');}
function setLayer(name,on){if(!groups[name])return false;groups[name].visible=on;const input=$(`[data-layer="${name}"]`);if(input)input.checked=on;return true}
$$('[data-view]').forEach(b=>b.onclick=()=>setView(b.dataset.view));
$('#rotate-left').onclick=()=>rotateCamera(-Math.PI/12);$('#rotate-right').onclick=()=>rotateCamera(Math.PI/12);
$('#zoom-in').onclick=()=>zoomCamera(1.2);$('#zoom-out').onclick=()=>zoomCamera(1/1.2);$('#reset').onclick=reset;
$('#orbit').onclick=()=>{if(!camera)return;autoOrbit=!autoOrbit;if(autoOrbit)freeView();$('#orbit').setAttribute('aria-pressed',String(autoOrbit));say(autoOrbit?'Automatic orbit on. Drag or press AUTO ORBIT again to stop.':'Automatic orbit stopped.');};
$$('[data-layer]').forEach(input=>input.onchange=()=>setLayer(input.dataset.layer,input.checked));
$('#glow-toggle').onchange=e=>viewport.classList.toggle('glow',e.target.checked);viewport.classList.add('glow');
function prepareRelief(){const seen=new Set();root.traverse(o=>{if(!o.geometry||seen.has(o.geometry))return;seen.add(o.geometry);const geometry=o.geometry,position=geometry.getAttribute('position'),base=new Float32Array(position.count),offset=new Float32Array(position.count);for(let i=0;i<position.count;i++){const y=position.getY(i);base[i]=y===-58?0:relief(position.getX(i)/M+865,position.getZ(i)/M+730);offset[i]=y-base[i]}reliefGeometries.push({geometry,position,base,offset})})}
function applyRelief(factor){reliefFactor=factor;for(const {geometry,position,base,offset}of reliefGeometries){for(let i=0;i<position.count;i++)position.setY(i,base[i]*factor+offset[i]);position.needsUpdate=true;geometry.computeBoundingSphere()}}
$('#relief').oninput=e=>{applyRelief(Number(e.target.value));$('#relief-value').textContent=reliefFactor.toFixed(1)+'×';$('#view-status').textContent=(view==='iso'?'ISOMETRIC':view.toUpperCase())+' · USGS GROUND / '+reliefFactor.toFixed(1)+'×';};
const tour=[
  ['estate','Explore three vineyard blocks (Block 1, Block 2, Block 3) across 7.35 acres; Block 1 is divided into four sub-blocks (MRS-1A to 1D), six planting units in total. This walk follows the plantings, residences and creek through the landscape.'],
  ['mrs1a','MRS-1A covers 1.12 acres of Cabernet Sauvignon in the southern portion of the eastern planting.'],
  ['mrs1b','MRS-1B covers 0.98 acres of Cabernet Sauvignon in the northeastern portion of the eastern planting.'],
  ['mrs1c','MRS-1C is a narrow, 0.60-acre strip of Cabernet Franc along the central western edge of the eastern planting.'],
  ['mrs1d','MRS-1D is a 0.29-acre strip of Petit Verdot at the northwestern edge of the eastern planting.'],
  ['mrs2','MRS-2 is the largest block: 2.91 acres of Cabernet Sauvignon in the western planting.'],
  ['mrs3','MRS-3 covers 1.45 acres of Cabernet Sauvignon in the southern planting.'],
  ['lower','The southern residence sits higher on the hillside than the northeastern residence. Look across the slopes to see how the buildings and vineyard fit into the terrain.'],
  ['creek','Burton Creek runs through the wooded ravine in the northwest. Follow the low ground to see how the creek shapes the landscape.']
];
function endTour(restoreFocus=true){tourIndex=-1;$('#tour-box').hidden=true;$('#tour').hidden=false;selectFeature(selected);if(restoreFocus)$('#tour').focus();}
function showTour(index){const starting=tourIndex<0;tourIndex=THREE.MathUtils.clamp(index,0,tour.length-1);$('#tour-box').hidden=false;$('#tour').hidden=true;$('#tour-count').textContent=`FIELD WALK / ${tourIndex+1} OF ${tour.length}`;$('#tour-text').textContent=tour[tourIndex][1];$('#tour-prev').disabled=tourIndex===0;$('#tour-next').textContent=tourIndex===tour.length-1?'FINISH ✓':'NEXT →';selectFeature(tour[tourIndex][0],true);if(starting)$('#tour-next').focus()}
$('#tour').onclick=()=>showTour(0);$('#tour-prev').onclick=()=>showTour(tourIndex-1);$('#tour-next').onclick=()=>{if(tourIndex===tour.length-1){endTour();say('Field walk complete. Continue exploring the estate.')}else showTour(tourIndex+1)};$('#tour-end').onclick=()=>{endTour();say('Guided tour closed.');};
function exportImage(){if(!renderer)return;renderer.render(scene,camera);const c=document.createElement('canvas'),w=renderer.domElement.width,h=renderer.domElement.height;c.width=w;c.height=h+120;const ctx=c.getContext('2d');ctx.fillStyle='#100b07';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(renderer.domElement,0,60);const ratio=w/viewport.clientWidth;for(const entry of labelNodes){if(entry.node.hidden)continue;const x=parseFloat(entry.node.style.left)*ratio,y=parseFloat(entry.node.style.top)*ratio+60,bw=entry.node.offsetWidth*ratio,bh=entry.node.offsetHeight*ratio;ctx.strokeStyle='#bd8a4d';ctx.lineWidth=ratio*.7;ctx.beginPath();ctx.moveTo(Number(entry.leader.getAttribute('x1'))*ratio,Number(entry.leader.getAttribute('y1'))*ratio+60);ctx.lineTo(Number(entry.leader.getAttribute('x2'))*ratio,Number(entry.leader.getAttribute('y2'))*ratio+60);ctx.stroke();ctx.fillStyle='#170e08';ctx.fillRect(x-bw/2,y-bh,bw,bh);ctx.strokeRect(x-bw/2,y-bh,bw,bh);ctx.fillStyle=entry.id==='creek'?'#e7d5ad':'#ffbc68';ctx.font=(9*ratio)+'px monospace';ctx.textAlign='center';ctx.fillText(entry.node.textContent,x,y-bh/2+3*ratio)}ctx.textAlign='left';ctx.fillStyle='#ffbc68';ctx.font='20px monospace';ctx.fillText('MARS ESTATE / FIELD ATLAS',24,36);ctx.font='12px monospace';ctx.fillStyle='#e9b876';ctx.fillText('USGS 2023 GROUND / BLOCK RECORDS MAR 2025 / VERTICAL SCALE '+reliefFactor.toFixed(1)+'x',24,h+88);ctx.fillText('References: USGS 3DEP · Silverado Farming',24,h+108);c.toBlob(blob=>{if(!blob){say('The image could not be saved. Please try again.');return}const a=document.createElement('a'),url=URL.createObjectURL(blob);a.href=url;a.download='mars-estate-field-model.png';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);say('Image saved with source credit and model-accuracy note.');},'image/png');}
$('#export').onclick=exportImage;

try{
  scene=new THREE.Scene();root=new THREE.Group();scene.add(root);
  for(const name of['terrain','contours','rows','parcels','woodland','buildings','water','roads']){groups[name]=new THREE.Group();root.add(groups[name])}
  renderer=new THREE.WebGLRenderer({antialias:true,alpha:true,preserveDrawingBuffer:true});renderer.setPixelRatio(Math.min(devicePixelRatio,2));renderer.setClearColor(0x000000,0);renderer.outputColorSpace=THREE.SRGBColorSpace;
  const canvas=renderer.domElement;canvas.tabIndex=0;canvas.setAttribute('role','img');canvas.setAttribute('aria-label','Interactive 3D Mars Estate vineyard. Arrow keys rotate, plus and minus zoom, Home resets. Use the feature menu to inspect plantings.');viewport.prepend(canvas);
  camera=new THREE.OrthographicCamera(-400,400,300,-300,.1,6000);controls=new OrbitControls(camera,canvas);controls.enableDamping=false;controls.dampingFactor=.12;controls.minPolarAngle=.01;controls.maxPolarAngle=1.48;controls.minZoom=.25;controls.maxZoom=7;controls.target.set(-10,30,0);controls.addEventListener('start',()=>{freeView();autoOrbit=false;$('#orbit').setAttribute('aria-pressed','false')});
  createTerrain();createVineyards();createRoads();createBuildings();createWater();createWoodland();createParcels();createLabels();prepareRelief();
  let previousFit=0;
  // Screen density can change independently of CSS size (responsive previews,
  // browser zoom, or moving between displays). Keep the drawing buffer native.
  function syncResolution(){const ratio=Math.min(window.devicePixelRatio||1,2);if(renderer.getPixelRatio()!==ratio)renderer.setPixelRatio(ratio);}
  function resize(){const w=viewport.clientWidth,h=viewport.clientHeight;if(w<200||h<200)return;/* AMBER: a collapsed or hidden viewport must not re-fit (and clamp) the camera */syncResolution();renderer.setSize(w,h);camera.left=-300*w/h;camera.right=300*w/h;camera.top=300;camera.bottom=-300;camera.updateProjectionMatrix();const nextFit=fitZoom();if(!previousFit){setView('iso',true)}else camera.zoom=THREE.MathUtils.clamp(camera.zoom*nextFit/previousFit,.25,7);previousFit=nextFit;camera.updateProjectionMatrix()}
  new ResizeObserver(resize).observe(viewport);resize();
  window.__atlasCamera=()=>({zoom:+camera.zoom.toFixed(4)}); // AMBER: read-only, for the browser check
  const raycaster=new THREE.Raycaster();raycaster.params.Line.threshold=5;let pointerStart;
  canvas.addEventListener('pointerdown',e=>pointerStart=[e.clientX,e.clientY]);canvas.addEventListener('pointerup',e=>{if(!pointerStart||Math.hypot(e.clientX-pointerStart[0],e.clientY-pointerStart[1])>5)return;const r=canvas.getBoundingClientRect();raycaster.setFromCamera(new THREE.Vector2((e.clientX-r.left)/r.width*2-1,-(e.clientY-r.top)/r.height*2+1),camera);const visible=pickables.filter(o=>{for(let p=o;p;p=p.parent)if(!p.visible)return false;return true}),hit=raycaster.intersectObjects(visible,false)[0];if(hit?.object.userData.feature)selectFeature(hit.object.userData.feature)});
  canvas.onkeydown=e=>{if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','+','=','-','Home','Escape'].includes(e.key))e.preventDefault();if(e.key==='ArrowLeft')rotateCamera(-.12);if(e.key==='ArrowRight')rotateCamera(.12);if(e.key==='ArrowUp')rotateCamera(0,-.1);if(e.key==='ArrowDown')rotateCamera(0,.1);if(e.key==='+'||e.key==='=')zoomCamera(1.15);if(e.key==='-')zoomCamera(1/1.15);if(e.key==='Home')reset();if(e.key==='Escape')selectFeature('estate')};
  let last=performance.now();renderer.setAnimationLoop(time=>{const dt=Math.min(.04,(time-last)/1000);last=time;syncResolution();if(document.hidden||(previewMode&&!previewVisible))return;controls.autoRotate=previewMode?previewRotating:autoOrbit;controls.autoRotateSpeed=previewMode?.35:.5;controls.update(dt);renderer.render(scene,camera);updateLabels()});
  $('#loading').hidden=true;say('Field model ready. Drag to orbit, select a planting, or begin the guided tour.');
}catch(error){
  console.error('Field model initialization failed',error);viewport.classList.add('no-gl');$('#loading').hidden=true;
  const fallback=document.createElement('div');fallback.className='fallback';fallback.innerHTML='<h2>The field records are ready.</h2><p>This browser could not initialize the 3D view. You can still inspect the traced features and review the references behind the model.</p><button>VIEW REFERENCES ↗</button>';fallback.querySelector('button').onclick=()=>openDialog('#source-dialog');viewport.append(fallback);say('3D unavailable in this browser. Reference notes and feature descriptions remain available.');$('#export').disabled=true;
}

// Parent communication is restricted to the same-origin Archive frame.
if(document.body.classList.contains('archive-embed')){
  const ask=document.createElement('button');ask.className='atlas-ask';ask.textContent='ASK ABOUT THIS SELECTION ↗';ask.onclick=()=>parent.postMessage({type:'mars-atlas-ask'},location.origin);$('.inspector').append(ask);
  window.addEventListener('message',event=>{
    if(event.origin!==location.origin||event.source!==parent||event.data?.type!=='mars-archive-command')return;
    const {action,id}=event.data;
    if(previewMode){if(action==='preview-rotation')previewRotating=event.data.rotating===true;if(action==='preview-visible')previewVisible=event.data.visible===true;return;}
    if(action==='select'&&features[id])selectFeature(id);
    const dialogs={grade:'#grade-dialog',records:'#records-dialog',source:'#source-dialog',notes:'#notes-dialog',help:'#help-dialog'};
    if(dialogs[action])openDialog(dialogs[action]);
  });
  const reportSize=()=>!document.body.classList.contains('archive-full')&&parent.postMessage({type:'mars-atlas-height',height:Math.ceil(document.body.getBoundingClientRect().height)+2},location.origin);
  new ResizeObserver(reportSize).observe(document.body);
  if(previewMode){if(controls)controls.enabled=false;const canvas=viewport.querySelector('canvas');if(canvas)canvas.tabIndex=-1;$('main').inert=true;}
  archiveReady=true;parent.postMessage({type:'mars-atlas-ready'},location.origin);reportSize();
}
