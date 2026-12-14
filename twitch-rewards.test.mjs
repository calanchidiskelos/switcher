import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {twitchRewards} from './twitch-rewards.mjs';

const origin = 'https://www.twitch.tv';
const pathname = '/directory/category/example-game';
const game = 'Example Game';
const visible = {closest:()=>null,getClientRects:()=>[{}],checkVisibility:()=>true};
function article(name, textContent, options={}) {
  const link={...visible,origin,pathname:'/'+name,...options.link};
  const card={...visible,querySelectorAll(selector){
    if(selector.includes('preview-card-channel-link')) return options.links || [link];
    if(selector.includes('button.tw-tag')) return options.noTag ? [] :
      [{...visible,textContent,closest:s=>s==='article'?card:null,...options.tag}];
    return [];
  }};
  return card;
}
function fixture(articles, location={origin,pathname}) {
  const destinations=[];
  return {
    destinations,
    async goto(url){destinations.push(url);return {ok:()=>true}},
    async waitForSelector(){},
    async evaluate(fn,params){
      const document={querySelectorAll:selector=>selector.includes('article')?articles:[]};
      return runInNewContext('('+fn.toString()+')(params)',{document,location,params},{timeout:1000});
    }
  };
}
test('Twitch · the official directory matches exact tags in Helix order without opening channels',async()=>{
  const page=fixture([article('other','DropsEnabled'),article('TWO','Drop abilitati'),
    article('one','DropsEnabled'),article('three','Drops Enabled')]);
  assert.deepEqual(await twitchRewards(page,game,['ONE','two','one','three']),['one','two','three']);
  assert.deepEqual(page.destinations,[origin+pathname+'?tl=DropsEnabled']);
});
test('Twitch · ignores titles and similar, hidden, ambiguous or unrelated tags',async()=>{
  const page=fixture([article('one','DropsEnabled',{noTag:true}),article('two','Drops'),
    article('three','DropsEnabledNow'),article('four','DropsEnabled',{tag:{checkVisibility:()=>false}}),
    article('five','DropsEnabled',{tag:{closest:()=>null}}),
    article('six','DropsEnabled',{links:[]}),article('seven','DropsEnabled',{link:{origin:'https://example.org'}}),
    article('eight/videos','DropsEnabled')]);
  assert.deepEqual(await twitchRewards(page,game,['one','two','three','four','five','six','seven','eight']),[]);
});
test('Twitch · no candidates without verified cards, including redirects and errors',async()=>{
  for(const page of [fixture([]),fixture([article('one','DropsEnabled')],{origin,pathname:'/directory/all'}),
    fixture([article('one','DropsEnabled')],{origin:'https://example.org',pathname}),
    {goto:async()=>{throw Error('offline')}},
    {...fixture([article('one','DropsEnabled')]),goto:async()=>({ok:()=>false})},
    {...fixture([article('one','DropsEnabled')]),waitForSelector:async()=>{throw Error('timeout')}}]){
    assert.deepEqual(await twitchRewards(page,game,['one']),[]);
  }
});
test('Twitch · invalid input and empty lists skip navigation',async()=>{
  const page=fixture([]);
  for(const category of ['',null,'../one','https://example.org','one?tl=two']){
    assert.deepEqual(await twitchRewards(page,category,['one']),[]);
  }
  assert.deepEqual(await twitchRewards(page,game,[]),[]);
  assert.deepEqual(page.destinations,[]);
});
test('Twitch Gaming · restricts the participants link to the Twitch directory',async()=>{
  const page=fixture([article('one','DropsEnabled')]);
  for(const url of ['https://example.net'+pathname,'https://www.twitch.tv/settings','/directory/category/example?token=x']){
    assert.deepEqual(await twitchRewards(page,game,['one'],url),[]);
  }
  assert.equal(page.destinations.length,0);
  assert.deepEqual(await twitchRewards(page,game,['one'],pathname+'?tl=DropsEnabled'),['one']);
});
