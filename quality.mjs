import {setTimeout as delay} from 'node:timers/promises';

// Pick from the variants the player offers. Some channels only have the source stream.
export function chooseHeight(heights) {
  const valid=heights.filter(n=>Number.isInteger(n) && n>=100 && n<=8640);
  const low=valid.filter(n=>n<=360);
  return low.length ? Math.max(...low) : valid.length ? Math.min(...valid) : null;
}

// Playwright runs this function in the document of a managed stream.
// Recheck the player, channel and document whenever the menu updates.
export function menuStep({platform,name,epoch,step,height}) {
  const twitch=platform==='twitch';
  const origins=twitch?['https://twitch.tv','https://www.twitch.tv']:['https://kick.com','https://www.kick.com'];
  const stop={code:'stop'};
  if((!twitch && platform!=='kick') || !origins.includes(location.origin) ||
      location.pathname.toLowerCase().replace(/\/$/,'')!=='/'+name || performance.timeOrigin!==epoch) return stop;
  const shown=e=>e && e.getClientRects().length && !e.disabled && !e.closest('[inert],[hidden],[aria-hidden=true],[aria-disabled=true]') &&
    e.checkVisibility?.({checkVisibilityCSS:true})!==false;
  const all=(root,selector)=>[...root.querySelectorAll(selector)].filter(shown);
  const player=document.querySelector(twitch?'[data-a-target="video-player"]':'#injected-channel-player');
  if(!shown(player)) return stop;
  const video=player.querySelector('video');
  if(!video || video.paused || video.ended || video.error || video.readyState<2 ||
    all(document,'dialog[open],[role="dialog"],[aria-modal="true"],#onetrust-banner-sdk,[data-a-target="consent-banner"],[data-a-target="content-classification-gate-overlay-start-watching-button"]').length ||
    all(player,'button[data-testid="mature"],[data-a-target="video-ad-label"],[data-a-target="video-ad-countdown"],[data-test-selector="ad-banner-default-text"]').length) return stop;
  const text=e=>(e.innerText||e.textContent||'').trim().replace(/\s+/g,' ');
  const matchesGear=e=>{
    if(twitch) return e.getAttribute('data-a-target')==='player-settings-button';
    const icon=e.querySelector('svg[data-ds-icon]')?.getAttribute('data-ds-icon')||'';
    const title=e.getAttribute('aria-label')||e.title||'';
    return /^(?:(?:video|player)[-_ ]?)?(?:settings?|gear|cog)(?:[-_ ]?(?:fill|filled|solid|icon|button))?$/i.test(icon) ||
      /^(?:impostazioni(?: (?:video|lettore))?|(?:player |video )?settings)$/i.test(title) ||
      /^(?:player-)?settings(?:-button)?$/i.test(e.getAttribute('data-testid')||'');
  };
  const gears=all(player,'button,[role="button"]').filter(matchesGear);
  const gear=gears.length===1?gears[0]:null;
  const clickable='button,[role="menuitem"],[role="menuitemradio"],[role="radio"],[role="option"],[role="button"],[data-slot="dropdown-menu-item"],[data-radix-collection-item]';
  const quality=/^(?:qualità|quality|video quality|qualità video)(?:\s*(?:auto(?:matica)?|\d{3,4}p(?:\d{1,3})?(?:\s*\((?:source|fonte)\))?))?$/i;
  const label=/^(\d{3,4})p(?:\s*\d{1,3})?(?:\s*\((?:source|fonte|origine|originale)\))?$/i;
  const leaves=nodes=>nodes.filter(n=>!nodes.some(other=>other!==n&&n.contains(other)));
  const menus=all(document,'[role="menu"],[role="listbox"],[data-radix-popper-content-wrapper]');
  const header=twitch?document.querySelector('[role="menu"] #active-settings-menu-header'):null;
  const roots=twitch?menus.filter(m=>m.contains(header)||m.querySelector('[data-a-target="player-settings-menu-item-quality"]')):
    [player,...menus.filter(m=>!player.contains(m)&&gear?.getAttribute('aria-controls')===m.id)];
  const buttons=[...new Set(roots.flatMap(root=>all(root,clickable)))];
  let items=twitch?buttons.filter(e=>e.getAttribute('data-a-target')==='player-settings-menu-item-quality'):
    leaves(buttons.filter(e=>quality.test(text(e))));
  if(!twitch && !items.length && step!=='reveal' && step!=='open') {
    items=leaves(all(player,'div,span').filter(e=>quality.test(text(e))));
  }
  const resolutionRows=leaves(buttons.filter(e=>label.test(text(e)) && (!twitch||e.getAttribute('role')==='menuitemradio')));
  const kickChoices=!twitch && step!=='open' && step!=='reveal' && !resolutionRows.length ?
    leaves(all(player,'div,span').filter(e=>label.test(text(e)))):[];
  const qualityOpen=twitch?shown(header)&&/^(?:qualità video|video quality|quality|qualità)$/i.test(text(header)):
    roots.some(r=>/(?:qualità|quality)/i.test(text(r))) && (resolutionRows.length>0 || kickChoices.length>1);
  const click=(button,code)=>{
    if(!shown(button)||button.closest('a[href],form')||typeof button.click!=='function')return stop;
    if(!twitch && button===gear && ['closed','open'].includes(button.getAttribute('data-state')) && button.getAttribute('aria-haspopup')==='menu') {
      button.dispatchEvent(new PointerEvent('pointerdown',{button:0,pointerType:'mouse',bubbles:true,cancelable:true}));
    }else button.click();
    return {code};
  };
  if((step==='reveal'||step==='open') && (qualityOpen||items.length||gear?.getAttribute('aria-expanded')==='true'||
    menus.some(m=>player.contains(m)||m.contains(header)||m.getAttribute('role')==='menu')))return {code:'busy'};
  if(step==='reveal') {
    const r=player.getBoundingClientRect();
    return {code:'move',x:Math.round(r.left+r.width*.73),y:Math.round(r.top+r.height*.81)};
  }
  if(step==='open') {
    return gear ? click(gear,'opened') : {code:'gear'};
  }
  if(step==='close') {
    if(gear && (gear.getAttribute('aria-expanded')==='true'||qualityOpen||items.length)) return click(gear,'closed');
    return stop;
  }
  if(step==='quality' && !qualityOpen && items.length===1) return click(items[0],'submenu');
  if(!qualityOpen) return {code:'wait'};
  const options=resolutionRows.length?resolutionRows:kickChoices;
  if(!options.length) return {code:'wait'};
  const resolution=e=>Number(label.exec(text(e))[1]);
  const heights=options.map(resolution);
  if(step!=='select') return {code:'choices',heights};
  const targets=options.filter(e=>resolution(e)===height);
  const target=targets.find(e=>text(e).toLowerCase()===height+'p')||targets[0];
  if(!target) return stop;
  const radio=target.querySelector('input[type="radio"]');
  if(radio?.checked||target.getAttribute('aria-checked')==='true'||target.getAttribute('aria-selected')==='true'||
     target.querySelector('svg[data-ds-icon="Check"]'))return {code:'already'};
  if(twitch && radio) {
    if(radio.disabled||radio.getAttribute('aria-disabled')==='true'||target.closest('a[href]'))return stop;
    radio.click();
    return {code:'selected'};
  }
  return click(target,'selected');
}

// Use Node timers so background tab throttling does not slow down menu handling.
export async function setQuality(page,params,current,wait=delay) {
  const run=(step,height)=>current()?page.evaluate(menuStep,{...params,step,height}):{code:'stop'};
  let opened=false;
  try {
    const pos=await run('reveal');
    if(pos.code!=='move'||!current())return {code:pos.code};
    try {await page.mouse.move(pos.x,pos.y);} catch {}
    await wait(140);
    const first=await run('open');
    if(first.code!=='opened')return first;
    opened=true;
    let stage='quality';
    for(let i=0;i<8;i++){
      await wait(135);
      const menu=await run(stage);
      if(menu.code==='submenu'){stage='options';continue;}
      if(menu.code==='wait')continue;
      if(menu.code!=='choices')return menu;
      const height=chooseHeight(menu.heights);
      if(!height)return {code:'missing'};
      const choice=await run('select',height);
      if(!['selected','already'].includes(choice.code))return {code:'missing'};
      await wait(175);
      return {code:choice.code,height};
    }
    return {code:stage};
  }catch{return {code:'unavailable'};}
  finally{
    if(opened)try{await run('close');}catch{}
  }
}

// Limit retries and verify the actual video height on subsequent playback checks.
// When a fallback resolution is stable, check for 360p again after ten minutes.
export async function checkQuality(page,health,params,current,apply=setQuality) {
  const {epoch,measured}=params;
  if(!Number.isInteger(measured)||measured<1||measured>8640||!Number.isFinite(epoch)||
     !['twitch','kick'].includes(params.platform)||!current())return;
  const now=Date.now();
  if(health.quality?.epoch!==epoch)health.quality={epoch,initial:measured,attempts:0,next:0};
  const q=health.quality;
  if(measured===360) {
    q.code='ok';q.next=0;q.attempts=0;q.height=360;
  }else if(q.height!==360 && measured===q.height && q.retry>now){
    q.code='fallback';q.next=q.retry;
  }else if(!q.busy && (now>=q.next||q.code==='fallback'&&q.height!==measured)){
    q.busy=true;
    try {
      const result=await apply(page,params,current);
      if(!current()||health.quality!==q)return;
      q.code=result.code;
      q.height=result.height;
      q.retry=now+600000;
      q.attempts++;
      q.next=now+(q.attempts<3?30000:300000);
      if(q.height===measured){q.code='fallback';q.next=q.retry;q.attempts=0;}
    }finally{q.busy=false;}
  }
  return {height:measured,initial:q.initial,choice:q.height,code:q.code};
}
