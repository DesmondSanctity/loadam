/**
 * Inline scripts. The page reads fine without them: every endpoint row and
 * detail is in the HTML. With them you get the theme toggle, run switcher,
 * endpoint filter/search/sort, expandable rows, tooltips and downloads.
 */

/** Runs in <head> so the saved theme applies before first paint. */
export const HEAD_SCRIPT = `<script>(function(){var r=document.documentElement;r.classList.add('js');try{var t=localStorage.getItem('loadam-theme');if(t==='light'||t==='dark')r.setAttribute('data-theme',t)}catch(e){}})();</script>`;

export const BODY_SCRIPT = `<script>(function(){
var d=document,root=d.documentElement,report=d.querySelector('.report');
function $$(s,el){return Array.prototype.slice.call((el||d).querySelectorAll(s))}

/* theme */
var tt=d.querySelector('[data-theme-toggle]');
if(tt)tt.addEventListener('click',function(){
  var cur=root.getAttribute('data-theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');
  var next=cur==='dark'?'light':'dark';root.setAttribute('data-theme',next);
  try{localStorage.setItem('loadam-theme',next)}catch(e){}
});

/* runs */
function activeRun(){return report.getAttribute('data-active-run')||''}
$$('[data-run-tab]').forEach(function(b){b.addEventListener('click',function(){
  report.setAttribute('data-active-run',b.getAttribute('data-run-tab'));
  $$('[data-run-tab]').forEach(function(x){x.setAttribute('aria-selected',String(x===b))});
  if(sortKey==='p95'||sortKey==='reqs')sortRows();
})});

/* endpoints */
var table=d.querySelector('.ep-table');
var rows=table?$$('.ep-row',table):[];
var filter='all',query='',sortKey='result',sortDir=1;
rows.forEach(function(r){
  var det=r.nextElementSibling;if(det)det.hidden=true;
  function toggle(){var open=r.getAttribute('aria-expanded')!=='true';setOpen(r,open)}
  r.addEventListener('click',function(e){if(e.target.closest('a'))return;toggle()});
  r.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();toggle()}});
});
function setOpen(r,open){r.setAttribute('aria-expanded',String(open));var det=r.nextElementSibling;if(det)det.hidden=!open||r.hidden}
var PAGE=10,page=0;
var pager=d.querySelector('.pager'),info=pager&&pager.querySelector('.pager-info'),btns=pager&&pager.querySelector('.pager-btns');
function matches(r){
  if(filter!=='all'&&r.getAttribute('data-state')!==filter)return false;
  if(!query)return true;
  var key=r.getAttribute('data-key'),terms=query.split(/\\s+/);
  for(var i=0;i<terms.length;i++)if(key.indexOf(terms[i])<0)return false;
  return true;
}
/* Rows in their current (sorted) order that pass the filter and search. */
function matching(){return table?$$('.ep-row',table).filter(matches):[]}
function apply(){
  var list=matching(),pages=Math.max(1,Math.ceil(list.length/PAGE));
  if(page>=pages)page=pages-1;
  var from=page*PAGE,to=from+PAGE;
  rows.forEach(function(r){r.hidden=true});
  list.forEach(function(r,i){if(i>=from&&i<to)r.hidden=false});
  rows.forEach(function(r){setOpen(r,r.getAttribute('aria-expanded')==='true')});
  var empty=d.querySelector('.empty');if(empty)empty.hidden=list.length>0;
  renderPager(list.length,pages,from);
}
function renderPager(n,pages,from){
  if(!pager)return;
  var narrowed=filter!=='all'||!!query;
  pager.hidden=n===0||(pages<2&&!narrowed);
  info.textContent=pages>1?'Showing '+(from+1)+'–'+Math.min(from+PAGE,n)+' of '+n+(narrowed?' matching':''):n+' of '+rows.length+' endpoints';
  btns.innerHTML='';
  if(pages<2)return;
  function btn(label,to,opts){
    var b=d.createElement('button');b.type='button';b.className='pg'+(opts&&opts.cur?' cur':'');b.textContent=label;
    if(opts&&opts.aria)b.setAttribute('aria-label',opts.aria);
    if(opts&&opts.cur)b.setAttribute('aria-current','page');
    b.disabled=to<0||to>=pages;
    b.addEventListener('click',function(){page=to;apply();var t=d.getElementById('endpoints');if(t&&t.getBoundingClientRect().top<0)t.scrollIntoView()});
    btns.appendChild(b);
  }
  function gap(){var s=d.createElement('span');s.className='pg-gap';s.textContent='…';btns.appendChild(s)}
  btn('‹',page-1,{aria:'Previous page'});
  var shown={};[0,pages-1,page-1,page,page+1].forEach(function(p){if(p>=0&&p<pages)shown[p]=1});
  if(page<=2)[1,2,3].forEach(function(p){if(p<pages)shown[p]=1});
  if(page>=pages-3)[pages-2,pages-3,pages-4].forEach(function(p){if(p>=0)shown[p]=1});
  var last=-1;
  for(var p=0;p<pages;p++){if(!shown[p])continue;if(p>last+1)gap();btn(String(p+1),p,{cur:p===page,aria:'Page '+(p+1)});last=p}
  btn('›',page+1,{aria:'Next page'});
}
/* Show a row wherever it is: clear what hides it and turn to its page. */
function reveal(r){
  if(!matches(r)){
    filter='all';query='';if(search)search.value='';
    $$('[data-filter]').forEach(function(x){x.setAttribute('aria-pressed',String(x.getAttribute('data-filter')==='all'))});
  }
  var i=matching().indexOf(r);if(i>=0)page=Math.floor(i/PAGE);
  apply();setOpen(r,true);
}
$$('[data-filter]').forEach(function(b){b.addEventListener('click',function(){
  filter=b.getAttribute('data-filter');
  $$('[data-filter]').forEach(function(x){x.setAttribute('aria-pressed',String(x===b))});page=0;apply();
})});
var search=d.querySelector('[data-ep-search]');
if(search){
  search.addEventListener('input',function(){query=search.value.trim().toLowerCase();page=0;apply()});
  search.addEventListener('keydown',function(e){if(e.key==='Escape'&&search.value){search.value='';query='';page=0;apply()}});
}
function firstRun(){var el=d.querySelector('[data-run]');return el?el.getAttribute('data-run'):''}
function val(r,k){
  if(k==='path')return r.getAttribute('data-path');
  if(k==='result')return parseFloat(r.getAttribute('data-rank'))*10-parseFloat(r.getAttribute('data-rate'));
  var run=activeRun()||firstRun();var n=parseFloat(r.getAttribute('data-'+k+'-'+run));return isNaN(n)?-1:n;
}
function sortRows(){
  if(!table)return;var body=table.tBodies[0];
  var order=rows.map(function(r,i){return {r:r,i:i,v:val(r,sortKey)}});
  order.sort(function(a,b){
    if(typeof a.v==='string')return sortDir*a.v.localeCompare(b.v)||a.i-b.i;
    if(sortKey!=='result'&&(a.v<0||b.v<0))return (a.v<0)-(b.v<0)||a.i-b.i;
    return sortDir*(a.v-b.v)||a.i-b.i;
  });
  order.forEach(function(o){var det=o.r.nextElementSibling;body.appendChild(o.r);if(det)body.appendChild(det)});
  $$('th',table).forEach(function(th){var b=th.querySelector('[data-sort]');
    if(b&&b.getAttribute('data-sort')===sortKey)th.setAttribute('aria-sort',sortDir>0?'ascending':'descending');else th.removeAttribute('aria-sort')});
  var sel=d.querySelector('[data-ep-sort-select]');if(sel)sel.value=sortKey;
  page=0;apply();
}
var DEFAULT_DIR={path:1,result:1,p95:-1,reqs:-1};
$$('[data-sort]').forEach(function(b){b.addEventListener('click',function(){
  var k=b.getAttribute('data-sort');sortDir=k===sortKey?-sortDir:DEFAULT_DIR[k];sortKey=k;sortRows();
})});
var sel=d.querySelector('[data-ep-sort-select]');
if(sel)sel.addEventListener('change',function(){sortKey=sel.value;sortDir=DEFAULT_DIR[sortKey];sortRows()});
if(table)sortRows();
$$('[data-open-endpoint]').forEach(function(a){a.addEventListener('click',function(){
  var r=d.getElementById(a.getAttribute('data-open-endpoint'));if(r)reveal(r);
})});
function fromHash(){var r=location.hash&&d.getElementById(location.hash.slice(1));if(r&&r.classList&&r.classList.contains('ep-row')){reveal(r);r.scrollIntoView()}}
addEventListener('hashchange',fromHash);fromHash();

/* tooltip */
var tip=d.createElement('div');tip.className='tip';tip.hidden=true;tip.setAttribute('role','tooltip');d.body.appendChild(tip);
d.addEventListener('mousemove',function(e){
  var t=e.target.closest&&e.target.closest('[data-tip]');
  if(!t){tip.hidden=true;return}
  tip.textContent=t.getAttribute('data-tip');tip.hidden=false;
  var x=Math.min(Math.max(e.clientX,tip.offsetWidth/2+8),innerWidth-tip.offsetWidth/2-8);
  tip.style.left=x+'px';tip.style.top=e.clientY+'px';
});
d.addEventListener('scroll',function(){tip.hidden=true},true);

/* downloads */
var el=d.getElementById('loadam-data'),data={};
try{data=JSON.parse(el.textContent||'{}')}catch(e){}
var name=(data.meta&&data.meta.id)||'loadam-report';
function dl(blob,filename){var u=URL.createObjectURL(blob),a=d.createElement('a');a.href=u;a.download=filename;d.body.appendChild(a);a.click();a.remove();setTimeout(function(){URL.revokeObjectURL(u)},1000)}
var bH=d.querySelector('[data-loadam-download="html"]');
if(bH)bH.addEventListener('click',function(){var c=root.cloneNode(true),t=c.querySelector('.tip');if(t)t.parentNode.removeChild(t);dl(new Blob(['<!doctype html>\\n'+c.outerHTML],{type:'text/html'}),name+'.html')});
var bJ=d.querySelector('[data-loadam-download="json"]');
if(bJ)bJ.addEventListener('click',function(){dl(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),name+'.json')});
var bP=d.querySelector('[data-loadam-print]');
if(bP)bP.addEventListener('click',function(){window.print()});
})();</script>`;
