// Keep all existing model controls and their handlers inside compact disclosures.
if(document.body.classList.contains('archive-full')){
 const main=document.querySelector('main');
 function panel(className,label){const el=document.createElement('details');el.className=className;const summary=document.createElement('summary');summary.textContent=label;el.append(summary);return el;}
 const controls=panel('atlas-control-panel','MAP CONTROLS');
 const controlBody=document.createElement('div');controlBody.className='atlas-control-body';
 document.querySelector('#block-strip')?.remove();
 for(const selector of ['#controls','#message'])controlBody.append(document.querySelector(selector));
 const help=document.querySelector('#help-open');help.textContent='HELP';controlBody.querySelector('.camera-buttons').append(help);
 controls.append(controlBody);main.append(controls);
 const inspector=panel('atlas-inspector','');
 inspector.querySelector('summary').innerHTML='DETAILS <span id="atlas-selection-label">Whole estate</span>';
 inspector.append(document.querySelector('main>aside'));main.append(inspector);
 const layers=document.querySelector('.layers');
 const layersPanel=panel('atlas-layer-panel','LAYERS & VERTICAL SCALE');
 controlBody.insertBefore(layersPanel,document.querySelector('#message'));layersPanel.append(layers);
 const skip=document.querySelector('.skip');skip.addEventListener('click',()=>{controls.open=true;});
 document.addEventListener('keydown',event=>{if(event.key==='Escape'){for(const panel of [inspector,controls]){if(panel.open&&panel.contains(document.activeElement))panel.querySelector('summary').focus();panel.open=false;}}});
}
