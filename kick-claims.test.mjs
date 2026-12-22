import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {readKickClaims} from './kick-rewards.mjs';

const url='https://kick.com/drops/campaigns';
const summer={key:'some-id',category:'Example Game (Demo)',title:'Summer Drop',
  start:Date.UTC(2026,10,18,2),end:Date.UTC(2026,11,31,15)};
const header='Drop e ricompense\nCampagne\nProssimamente\nRiscattato\nScaduto\nRicompense';
const card=[summer.category,'1 drop attivo','Watch to redeem',summer.title,
  '18 nov 2026, 02:00 - 31 dic 2026, 15:00','Partecipa','Ricompense disponibili',
  'Distintivo','SummerBadge','Riscattato','Maggiori dettagli'].join('\n');
const italian=header+'\n'+card;
const english=['Drops & Rewards','Campaigns','Upcoming','Claimed','Expired','Rewards',
  summer.category,'1 active drop','Watch to redeem',summer.title,
  'Nov 18, 2026, 2:00 AM – Dec 31, 2026, 3:00 PM','Participate','Available Rewards',
  'Badge','SummerBadge','Claimed','More details'].join('\n');

// In-memory campaign text only. No credentials, claims or network requests.
function fixture(innerText,{failed=false,redirect,main=true}={}) {
  const visits=[];
  return {
    visits,
    async goto(href) { visits.push(href); return {ok:()=>!failed}; },
    url() { return redirect??visits.at(-1); },
    async waitForTimeout() {},
    async evaluate(fn,arg) {
      const location=new URL(this.url());
      const body={innerText,querySelectorAll:()=>[],closest:()=>null,getClientRects:()=>[{}]};
      const document={location,body,querySelectorAll:()=>[],
        querySelector:s=>main&&s.includes('main')?body:null};
      body.ownerDocument=document;
      return structuredClone(runInNewContext('('+fn.toString()+')(arg)',
        {document,location,arg,URL},{timeout:1000}));
    },
  };
}

test('Kick checks campaign claims in English and Italian without any interaction',async()=>{
  for(const [text,main] of [[italian,true],[english,false]]) {
    const page=fixture(text,{main});
    assert.deepEqual(await readKickClaims(page,[summer]),new Set([summer.key]));
    assert.deepEqual(page.visits,[url]);
  }
});

test('The Claimed tab and Claim button do not prove a claim',async()=>{
  for(const text of [header+'\n'+card.replace('Riscattato','Riscatta'),
    english.replace('SummerBadge\nClaimed','SummerBadge\nClaim')]) {
    assert.deepEqual(await readKickClaims(fixture(text),[summer]),new Set());
  }
});

test('Completed watch time requires a matching claim next to the percentage',async()=>{
  for(const [text,marker,done] of [[italian,'Riscattato','Riscattata'],[english,'Claimed','Redeemed']]) {
    const read=state=>readKickClaims(fixture(text.replace('SummerBadge\n'+marker,'SummerBadge\n'+state)),[summer]);
    for(const state of ['100%\n'+marker,done+'\n100 %','100% · '+done,marker+' 100%'])
      assert.deepEqual(await read(state),new Set([summer.key]),state);
    for(const state of ['100%','100%\nClaim','100 %\nRiscatta','99%\n'+marker])
      assert.deepEqual(await read(state),new Set(),state);
  }
});

test('A claim on one reward does not remove priority for an unfinished reward',async()=>{
  const first='100%\nRiscattato';
  const read=(a,b)=>readKickClaims(fixture(header+'\n'+card.replace('Riscattato',
    a+'\nDistintivo\nWinterK\n'+b)),[summer]);
  for(const pending of ['30%','100%','Riscatta','Guarda 20 minuti'])
    assert.deepEqual(await read(first,pending),new Set(),pending);
  assert.deepEqual(await read(first,'Riscattato\n100%'),new Set([summer.key]));
  assert.deepEqual(await read('Riscattato','100%'),new Set());
});

test('Claims remain tied to their own campaign cards',async()=>{
  const other={...summer,title:'Winter Drop',key:'winter'};
  const page=fixture([header,card.replace('Riscattato','Riscatta'),
    card.replace(summer.title,other.title).replace('SummerBadge','WinterK')].join('\n'));
  assert.deepEqual(await readKickClaims(page,[summer,other]),new Set([other.key]));
});

test('A claim must match the category, title and both dates',async()=>{
  for(const patch of [{category:'Special Events'},{title:'Summer Drop 2'},
    {start:summer.start-60000},{end:summer.end+60000}]) {
    const result=await readKickClaims(fixture(italian),[{...summer,...patch}]);
    assert.ok(result===null || (result instanceof Set && result.size===0));
  }
});

test('Unreadable, unavailable or redirected campaign pages cannot confirm claims',async()=>{
  for(const page of [fixture('Caricamento…'),fixture(italian,{failed:true}),
    fixture(italian,{redirect:'https://kick.com/login'}),fixture(italian,{redirect:'https://example.org/drops/campaigns'})]) {
    assert.equal(await readKickClaims(page,[summer]),null);
  }
});
