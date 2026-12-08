// A theatrical local boot sequence. It performs no system or network operations.
export function startupMarkup(){
 return `<main class="computer-startup" aria-label="Mars Estate telemetry startup">
  <div class="computer-console-label">SYSTEM CONSOLE / STDOUT</div>
  <div class="computer-log" data-boot-log aria-hidden="true"></div>
  <span class="sr-only" role="status" aria-live="polite" data-boot-status>Boot sequence running. Press Enter to skip.</span>
  <form id="terminal-entry" action="#vineyard" method="get"><button type="submit" class="terminal-enter computer-enter" autofocus aria-label="Enter Mars Estate telemetry"><span class="computer-prompt">MARS:~#</span> <span data-boot-entry>PRESS ENTER TO SKIP BOOT</span> <span class="computer-caret" aria-hidden="true">█</span></button></form>
 </main>`;
}

const stages=[
 {name:'POWER-ON SELF TEST',check:'kernel',command:'firmware.post --diagnostics --verbose',lines:[
  ['cmd','root@mars:~# firmware.post --diagnostics --verbose'],
  ['info','MARS SYSTEMS BIOS v02.06 / AMBER ARCHITECTURE'],
  ['dim','Copyright (c) Mars Estate · Estate Computing Division'],
  ['dim','CPU0: archive virtual processor / instruction set AMB-64'],
  ['info','ACPI: boot vector mapped at 0x0000FF00'],
  ['dim','memtest: 0x00000000 → 0x0003FFFF  [pattern: AA55]'],
  ['dim','memtest: 0x00040000 → 0x0007FFFF  [pattern: 55AA]'],
  ['info','checksum: 7a2f:09bc:ff10:001d / verification complete'],
  ['ok','[  OK  ] Memory pages verified. No allocation faults.'],
  ['ok','[  OK  ] Interrupt table registered / console tty0 attached.'],
  ['code','kernel.init({ profile: "amber", mode: "archive" });'],
  ['ok','[  OK  ] Kernel handoff complete.']
 ]},
 {name:'MOUNTING ARCHIVE',check:'filesystem',command:'mount /dev/estate0 /archive --read-only',lines:[
  ['cmd','root@mars:~# mount /dev/estate0 /archive --read-only'],
  ['info','VFS: locating estate archive / volume MARS_02'],
  ['dim','superblock 0x0080 · blocksize 4096 · journal clean'],
  ['code','const archive = await estate.mount({ access: "read" });'],
  ['dim','resolve /archive/plantings .......... records.js'],
  ['dim','resolve /archive/topography ......... terrain-data.js'],
  ['dim','resolve /archive/vintages ........... vintages.js'],
  ['info','index: terrain reference summary'],
  ['info','index: planting record summary'],
  ['ok','[  OK  ] Archive mounted. Source references indexed.']
 ]},
 {name:'RECONSTRUCTING FIELD',check:'terrain',command:'field.load --terrain usgs-2023 --scale 1:1',lines:[
  ['cmd','root@mars:~# field.load --terrain usgs-2023 --scale 1:1'],
  ['code','import { elevation, terrainMeta } from "./terrain-data.js";'],
  ['code','for (const vertex of terrain.mesh.vertices) {'],
  ['code','    vertex.z = elevation(vertex.x, vertex.y);'],
  ['code','    normals.recalculate(vertex, { smooth: true });'],
  ['code','}'],
  ['dim','buffer: position → normal → index → contour'],
  ['dim','transform: local grid → estate coordinates'],
  ['info','terrain source: USGS 2023 / vertical scale 1.00×'],
  ['info','reference check: Albion survey / SEP 2024'],
  ['ok','[  OK  ] Field geometry indexed. Atlas module registered.']
 ]},
 {name:'INDEXING PLANTING RECORDS',check:'records',command:'archive.index --dataset plantings --strict',lines:[
  ['cmd','root@mars:~# archive.index --dataset plantings --strict'],
  ['code','const registry = records.map(block => ({'],
  ['code','    id: block.id, variety: block.variety,'],
  ['code','    clone: block.clone, rootstock: block.rootstock'],
  ['code','}));'],
  ['dim','MRS-1A .... Cabernet Sauvignon ...... INDEXED'],
  ['dim','MRS-1B .... Cabernet Sauvignon ...... INDEXED'],
  ['dim','MRS-1C .... Cabernet Franc .......... INDEXED'],
  ['dim','MRS-1D .... Petit Verdot ............ INDEXED'],
  ['dim','MRS-2 ..... Cabernet Sauvignon ...... INDEXED'],
  ['dim','MRS-3 ..... Cabernet Sauvignon ...... INDEXED'],
  ['info','06 blocks / 7.35 recorded acres / source 10 MAR 2025'],
  ['note','[ NOTE ] Historical record differences preserved.'],
  ['ok','[  OK  ] Planting registry indexed.']
 ]},
 {name:'STARTING ESTATE SHELL',check:'shell',command:'systemctl start mars-archive.target',lines:[
  ['cmd','root@mars:~# systemctl start mars-archive.target'],
  ['code','await Promise.all([vineyard.init(), winery.init(), chat.init()]);'],
  ['info','telemetry.adapter .... OFFLINE / sample archive only'],
  ['info','cellar.adapter ....... PENDING / preview environment'],
  ['info','assistant.mode ....... SCRIPTED / local page session'],
  ['ok','[  OK  ] Vintage comparison interface registered.'],
  ['ok','[  OK  ] Source library attached.'],
  ['ok','[  OK  ] Estate shell ready on tty0.'],
  ['cmd','root@mars:~# exec /usr/estate/amber --interactive'],
  ['ready','BOOT COMPLETE. WELCOME TO THE ESTATE.']
 ]}
];

export function startStartup(root,onReady){
 const motion=matchMedia('(prefers-reduced-motion: reduce)');
 const timers=new Set();
 let disposed=false,generation=0;
 const find=s=>root.querySelector(s);
 const log=find('[data-boot-log]');
 const later=(fn,ms)=>{const token=generation;const id=setTimeout(()=>{timers.delete(id);if(!disposed&&token===generation&&root.isConnected)fn();},ms);timers.add(id);};
 const cancel=()=>{generation++;for(const id of timers)clearTimeout(id);timers.clear();};
 let start=0;
 function append([kind,text]){
  const line=document.createElement('div');line.className='computer-logline '+kind;
  const stamp=document.createElement('span');stamp.className='computer-timestamp';stamp.textContent='['+((performance.now()-start)/1000).toFixed(3).padStart(8,'0')+']';
  const content=document.createElement('span');content.textContent=text;
  line.append(stamp,content);log.append(line);
  log.scrollTop=log.scrollHeight;
 }
 function ready(){
  root.dataset.ready='true';
  find('[data-boot-status]').textContent='System ready. Welcome to the estate.';
  find('[data-boot-entry]').textContent=onReady?'OPENING VINEYARD…':'PRESS ENTER TO BEGIN';
  if(onReady)later(onReady,800);
 }
 function run(){
  cancel();start=performance.now();log.replaceChildren();root.dataset.ready='false';
  find('[data-boot-entry]').textContent='PRESS ENTER TO SKIP BOOT';
  find('[data-boot-status]').textContent='Boot sequence running. Press Enter to skip.';
  if(motion.matches){stages.forEach(stage=>stage.lines.forEach(append));ready();return;}
  function stageAt(index){
   const stage=stages[index];if(!stage){ready();return;}
   let lineIndex=0;
   function burst(){
    const count=lineIndex===0?1:1+Math.floor(Math.random()*4);
    for(let i=0;i<count&&lineIndex<stage.lines.length;i++)append(stage.lines[lineIndex++]);
    if(lineIndex<stage.lines.length)later(burst,lineIndex===1?220+Math.random()*200:35+Math.random()*100);
    else later(()=>stageAt(index+1),index===1?750:260+Math.random()*280);
   }
   burst();
  }
  later(()=>stageAt(0),280);
 }
 const onMotion=()=>{if(motion.matches)run();};motion.addEventListener('change',onMotion);
 run();
 return ()=>{disposed=true;cancel();motion.removeEventListener('change',onMotion);};
}
