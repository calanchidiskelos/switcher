const $=id=>document.getElementById(id);
const paths={
  grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  link:'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  help:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 5 2c-1 1-2 1-2 3M12 17v.2',
  pulse:'M2 12h5l4-9 4 18 3-9h4', arrow:'M4 12h16m-7-7 7 7-7 7',
  external:'M6 18 18 6M7 6h11v11', close:'M5 5l14 14m0-14L5 19',
  award:'M19 9a7 7 0 1 1-14 0 7 7 0 1 1 14 0M8 15 6 22l6-3 6 3-2-7',
  chip:'M5 5h14v14H5z M9 9h6v6H9z M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  window:'M3 4h18v16H3zM3 9h18M6 6.5h.2M9 6.5h.2', play:'M6 4l14 8-14 8z',
  stop:'M5 5h14v14H5z', sliders:'M3 7h6m4 0h8M3 17h10m4 0h4M9 5h4v4H9zM13 15h4v4h-4z',
  twitch:'M4 4h16v12l-4 4H4z M9 9v5m6-5v5',kick:'M5 4v16M19 4 10 12l9 8M5 12h5'
};
function icon(name,size=17){
  const el=document.createElement('i');
  el.setAttribute('aria-hidden','true');
  el.innerHTML='<svg viewBox="0 0 24 24" width="'+size+'" height="'+size+'" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" fill="'+(['play','stop'].includes(name)?'currentColor':'none')+'"><path d="'+paths[name]+'"/></svg>';
  return el;
}
document.querySelectorAll('[data-icon]').forEach(n=>n.replaceWith(icon(n.dataset.icon)));
function wave(index){
  const w=document.createElementNS('http://www.w3.org/2000/svg','svg');
  w.setAttribute('class','wave');w.setAttribute('viewBox','0 0 380 100');
  w.setAttribute('aria-hidden','true');w.setAttribute('preserveAspectRatio','none');
  for(let i=0;i<20;i++) {
    const t=i/19;
    const path=document.createElementNS(w.namespaceURI,'path');
    const d=[
      [87-36*t,45+95*t,83-93*t,60-11*t,21+73*t,8+38*t,54-36*t],
      [52+34*t,138-95*t,4+62*t,38+25*t,90-79*t,97-59*t,14+31*t],
      [37+66*t,95-25*t,108-104*t,55+3*t,8+78*t,97-80*t,6+62*t]
    ][index];
    path.setAttribute('d','M -8 '+d[0]+' C 56 '+d[1]+' 114 '+d[2]+' 180 '+d[3]+' S 296 '+d[4]+' 327 '+d[5]+' Q 354 '+d[6]+' 389 '+(d[6]+12));
    path.setAttribute('fill','none');path.setAttribute('stroke','currentColor');
    path.setAttribute('stroke-width',i===0?2:1.05);path.setAttribute('opacity',1-t*.73);
    w.append(path);
  }
  return w;
}
const names=['Twitch 1','Twitch 2','Kick'];
const cards=names.map((name,i)=>{
  const el=document.createElement('article');
  el.className='slot';
  el.innerHTML='<div class="art"><div class="slot-top"><div class="platform"></div><span class="flag"></span></div><h3></h3></div><div class="detail"><div class="row"><span>Priority list</span><b></b></div><div class="row"><span>Discover</span><b></b></div><div class="row"><span>Video quality</span><b></b></div><p></p><button>Manage channels</button></div>';
  const get=selector=>el.querySelector(selector);
  get('.art').append(wave(i));
  get('.platform').append(icon(i===2?'kick':'twitch',20),name);
  get('button').prepend(icon('sliders'));get('button').setAttribute('aria-label','Manage '+name+' channels');
  get('button').onclick=()=>openEditor(i);
  $('cards').append(el);
  return {title:get('h3'),state:get('.flag'),info:get('p'),values:el.querySelectorAll('b'),button:get('button')};
});
const metrics=['CPU','RAM','Disk'].map(name=>{
  const row=document.createElement('div');row.className='metric';
  row.innerHTML='<span>'+name+'</span><meter min="0" max="100" low="75" high="90" optimum="20" aria-label="'+name+'"></meter><b>–</b>';
  $('metrics').append(row);
  return row;
});
let data,editing,busy=false,sequence=0,toastTimer,network=false;
const fmt=t=>new Date(t).toLocaleTimeString('en-GB',{hour12:false});
const duration=n=>n>=60?Math.floor(n/60)+'m '+n%60+'s':n+'s';
function page(name){
  for(const id of ['streams','connections','activity'])$(id).hidden=name!==id;
  document.querySelectorAll('nav button').forEach(el=>{
    if(el.dataset.tab===name)el.setAttribute('aria-current','page');
    else el.removeAttribute('aria-current');
  });
  window.scrollTo(0,0);
}
document.querySelectorAll('[data-tab]').forEach(el=>{el.onclick=()=>page(el.dataset.tab);});
for(const el of document.querySelectorAll('.close'))el.onclick=()=>el.closest('dialog').close();
$('help').onclick=$('how').onclick=()=>$('guide').showModal();
function toast(note){
  clearTimeout(toastTimer);$('toast').textContent=note;$('toast').hidden=false;
  toastTimer=setTimeout(()=>{$('toast').hidden=true;},4000);
}
function warn(note){$('problem').hidden=!note;$('problem').textContent=note;}
function flag(el,text,good=false){el.className='flag'+(good?' good':'');el.textContent=text;}
async function api(url,body) {
  const options={headers:{'X-StreamTurn':'1'},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(url==='/session'?145000:30000)};
  if(body){options.method='POST';options.headers['Content-Type']='application/json';options.body=JSON.stringify(body);}
  const r=await fetch(url,options);
  const ans=await r.json();
  if(!r.ok)throw Error(ans.error||'Please try again.');
  return ans;
}
function renderCard(slot,i){
  const {title,state,info,values,button}=cards[i], spec=data.settings.slots[i];
  const ready=data.accounts[slot.platform];
  const playing=slot.state==='Playing';
  const lastSkip=slot.confirmations?.at(-1);
  const switching=slot.state==='Confirmation required in browser' && lastSkip?.channel===slot.target &&
    lastSkip?.outcome==='searching';
  const empty=slot.state==='No eligible stream' && !slot.target && lastSkip?.outcome==='empty';
  const failed=slot.error || (!switching && /required|stalled|error #3|recovery/i.test(slot.state));
  const label=!spec.enabled?'Off':!ready?'Not connected':!slot.managed?'Idle':failed?'Check needed':
    switching?'Switching':playing?'Live':slot.state==='Kick resume requested'?'Resuming':
    slot.state==='Paused'?'Paused':slot.target?'Selected':'Waiting';
  flag(state,label,playing);
  if(failed)state.classList.add('bad');
  const next=slot.target||(!spec.enabled?'Disabled':empty?'Waiting for a stream':!spec.channels.length?'No channels yet':'Ready to start');
  if(title.textContent!==next){
    if(slot.target && !data.demo) {
      const link=document.createElement('a');
      link.textContent=slot.target;link.append(icon('external',16));
      link.href=(slot.platform==='twitch'?'https://www.twitch.tv/':'https://kick.com/')+encodeURIComponent(slot.target);
      link.target='_blank';link.rel='noopener noreferrer';
      title.replaceChildren(link);
    } else title.textContent=next;
  }
  const count=spec.channels.length;
  values[0].textContent=count+' channel'+(count===1?'':'s');
  values[1].textContent=spec.fallback===null?'Off':slot.platform==='kick'?spec.fallback:'Twitch Gaming';
  const q=slot.playback?.quality;
  const measured=playing&&slot.managed&&!failed&&slot.target&&Number.isInteger(q?.height)&&q.height>0&&q.height<=8640;
  const fallback=measured&&q.code==='fallback'&&q.height===q.choice;
  values[2].textContent=measured?q.height+'p'+(q.height===360?'':fallback?' · 360p unavailable':' · Target 360p'):'–';
  values[2].title='StreamTurn prefers 360p. This row shows the resolution measured during playback.';
  const origin={priority:'Priority list',shared:'Other list',open:'Random Discover',category:'Category',fallback:'Drops'}[slot.source];
  info.textContent=slot.error || (!spec.enabled?'Enable this slot in settings.':!ready?'Connect '+(i===2?'Kick':'Twitch')+' to start.':
    !slot.managed?(!count && spec.fallback===null?'Add a channel to get started.':data.standby?'Ready for a session.':'Restart to apply slot changes.'):
    switching?'Content prompt. Looking for another stream.':
    empty?'No alternative yet. StreamTurn will check again.':
    playing?(origin||'Live')+' · '+duration(slot.playback?.seconds||0)+' played':slot.state);
  info.className=failed?'bad':'';
  button.disabled=data.busy;
}
function fillEvents(el,items){
  if(el.dataset.key===JSON.stringify(items))return;
  el.dataset.key=JSON.stringify(items);
  el.replaceChildren();
  if(!items.length){
    const empty=document.createElement('li');empty.className='empty';empty.textContent='Channel switches and playback events will appear here.'; el.append(empty);
  }
  for(const item of items){
    const row=document.createElement('li');row.className='event';
    for(const [tag,text] of [['time',fmt(item.time)],['b',item.slot],['span',item.message]]){
      const label=document.createElement(tag);label.textContent=text;row.append(label);
    }
    el.append(row);
  }
}
function drawRewards(gaming,preview) {
  const rewards=gaming?.rewards;
  const known=Number.isInteger(rewards?.total);
  const fraction=known&&rewards.total?rewards.earned/rewards.total:0;
  $('earned').textContent=known?rewards.earned+'/'+rewards.total:'–';
  $('arc').setAttribute('stroke-dasharray',(100*fraction)+' 100');
  $('badges').textContent=known&&rewards.total
    ?(rewards.remaining?rewards.remaining+' reward'+(rewards.remaining===1?'':'s')+' remaining':'All rewards claimed')
    :'Badges and emotes';
  const counts=$('reward-counts');
  counts.hidden=!known;
  counts.textContent=known?'Badges '+gaming.earned+'/'+gaming.total+' · Emotes '+
    (rewards.earned-gaming.earned)+'/'+(rewards.total-gaming.total):'';
  $('badge-info').textContent=preview?'Discover checks watch-time rewards after your priority list.':
    gaming?.message||'Waiting for Discover.';
  const kind=rewards?.kind==='emote'?'Emote':rewards?.kind==='badge'?'Badge':'';
  const detail=$('reward');
  detail.textContent=[kind,rewards?.reward,rewards?.game,Number.isFinite(rewards?.progress)?rewards.progress+'%':''].filter(Boolean).join(' · ');
  detail.hidden=!detail.textContent;
  const pending=$('pending-emotes');
  pending.hidden=!rewards?.pending?.length;
  pending.textContent=pending.hidden?'':'Watch time complete. Check your inventory to claim '+rewards.pending.join(', ')+'.';
}
function draw(){
  const {accounts,slots,health,gaming,events,standby,demo,browserState}=data;
  const connected=accounts.twitch||accounts.kick;
  $('preview').hidden=!demo;$('intro').hidden=connected;
  flag($('server'),'Local server',true);
  $('mode').disabled=!standby||busy||data.busy||demo;
  if(!standby)document.querySelector('[name=visibility][value='+(data.panelOnly?'panel':'tabs')+']').checked=true;
  const running=slots.filter(s=>s.state==='Playing').length;
  $('subtitle').textContent=browserState==='connecting'?'Approve the connection request in Chrome.':
    ['disconnected','error'].includes(browserState)?data.browserMessage:standby?'Three stream slots · Checks every '+data.intervalSeconds+' seconds':
    demo?'Preview running · No real streams open':running+' playing · Last check at '+fmt(data.updatedAt);
  const start=$('start');
  start.disabled=busy||data.busy||!!accounts.pending||!connected;
  start.className=standby?'primary':'stop';
  start.replaceChildren(icon(standby?'play':'stop',14),busy||data.busy?'Please wait':standby?'Start':'Stop');
  slots.forEach(renderCard);
  drawRewards(gaming,standby||demo);
  $('sample').textContent=health?.sampledAt?'Sample at '+fmt(health.sampledAt):demo?'Preview':'Hourly';
  [health?.cpuPercent,health?.memoryPercent,health?.diskPercent].forEach((value,i)=>{
    metrics[i].querySelector('meter').value=value??0;
    metrics[i].querySelector('b').textContent=Number.isFinite(value)?value+'%':'–';
  });
  fillEvents($('latest'),events.slice(0,3));fillEvents($('history'),events);
  for(const platform of ['twitch','kick']) {
    const form=$(platform);
    const saved=accounts[platform];
    flag(form.querySelector('.flag'),demo?'Simulated':saved?'Configured':'Not connected',saved);
    form.querySelector('.forget').hidden=!saved||demo;
    for(const el of form.elements)el.disabled=demo||!standby||busy||data.busy||!!accounts.pending;
  }
  $('account-note').textContent=demo?'Connections are simulated in the preview.':!standby?'Stop monitoring to edit connections.':
    accounts.pending?'Waiting for '+(accounts.pending==='twitch'?'Twitch approval…':'Kick…'):accounts.note;
  if(accounts.pending!=='twitch'){$('code').hidden=true;$('code').querySelector('output').textContent='';}
}
async function refresh(){
  const seq=++sequence;
  try {
    const snapshot=await api('/dashboard');
    if(seq!==sequence)return;
    data=snapshot;
    if(network){network=false;warn('');}
    draw();
  } catch {
    if(seq!==sequence)return;
    network=true;flag($('server'),'Offline');$('start').disabled=true;warn('Local server unavailable. Check the StreamTurn service. Reconnecting…');
  }
}
const form=$('settings');
function category(){ $('category').hidden=editing?.i!==2 || !form.elements.discover.checked;form.elements.category.required=!$('category').hidden; }
form.elements.discover.onchange=category;
function openEditor(i) {
  if(!data)return;
  editing={i,settings:structuredClone(data.settings),revision:data.revision};
  const item=editing.settings.slots[i],f=form.elements;
  $('slot-title').textContent=names[i]+' channels';
  f.enabled.checked=item.enabled;f.enabled.disabled=!data.standby;
  f.channels.value=item.channels.join('\n');
  f.discover.checked=item.fallback!==null;f.category.value=item.fallback||'';
  f.points.checked=item.points;f.declineCookies.checked=item.declineCookies;
  $('options').hidden=i===2;
  $('discover-description').textContent=i===2?'After your list, look for unclaimed watch-time Drops in this category, then try any live channel in the category. If none are available, search all of Kick. Turn off Discover to use your list only.':
    'After your list, look for Twitch Gaming badges and emotes earned by watching, then try the other list and finally a random stream. Turn off Discover to use lists only. Both slots skip channels blocked by a content prompt for one hour.';
  category();$('edit-error').textContent='';$('edit').showModal();f.channels.focus();
}
form.onsubmit=async e=>{
  e.preventDefault();
  const {i,settings,revision}=editing;
  const spec=settings.slots[i],f=form.elements;
  spec.channels=f.channels.value.split(/[\s,;]+/).filter(Boolean);
  spec.enabled=f.enabled.checked;
  spec.fallback=f.discover.checked?(i===2?f.category.value.trim():''):null;
  spec.points=i!==2 && f.points.checked;spec.declineCookies=i!==2 && f.declineCookies.checked;
  const btn=form.querySelector('button.primary');btn.disabled=true;
  try {
    data=await api('/settings',{settings,revision});sequence++;draw();
    $('edit').close();toast(names[i]+' updated');
  }catch(err){$('edit-error').textContent=err.message;}
  finally{btn.disabled=false;}
};
async function mutate(fn) {
  if(busy)return;
  busy=true;warn('');draw();
  try{await fn();}catch(e){warn(e.message);}
  finally{busy=false;await refresh();}
}
const requestSession=action=>mutate(()=>api('/session',{action,panelOnly:document.querySelector('[name=visibility]:checked').value==='panel'}));
$('start').onclick=()=>{
  if(!data.standby)requestSession('stop');
  else if(data.demo)requestSession('start');
  else $('confirm').showModal();
};
$('allow').onclick=()=>{$('confirm').close();requestSession('start');};
for(const id of ['twitch','kick']){
  const account=$(id);
  account.onsubmit=e=>{
    e.preventDefault();if(!data)return;
    const clientId=account.elements.clientId.value.trim();
    const secret=account.elements.secret?.value;
    account.reset();
    mutate(async()=>{
      const answer=await api('/'+id,id==='kick'?{clientId,secret}:{clientId});
      if(answer.code){
        $('code').querySelector('output').textContent=answer.code;
        $('code').hidden=false;
      }else toast('Connection saved');
    });
  };
  account.querySelector('.forget').onclick=()=>{
    if(confirm('Remove saved '+id+' credentials from this computer? To revoke access, also visit the service website.'))
      mutate(()=>api('/forget',{platform:id}));
  };
}
await refresh();
setInterval(refresh,3500);
