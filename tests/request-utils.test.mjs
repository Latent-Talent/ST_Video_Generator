import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareVideoPromptRequest, collectChatImages} from '../request-utils.mjs';
const marker='[STVG:unique]';
const image=url=>({type:'image_url', image_url:{url}});
const text=text=>({type:'text',text});
const request=()=>({type:'quiet',seed:12,messages:[{role:'user',content:[text('History'),image('newest')]},{role:'system',content:`Create prompt\n${marker}`} ]});
test('selected older image is the only image and seed is omitted',()=>{
    const r=request(); assert.equal(prepareVideoPromptRequest(r,marker,'selected-old'),true);
    assert.equal('seed' in r,false);
    assert.equal(r.messages[0].content,'History'); assert.equal(r.messages[1].content,'Create prompt');
    assert.deepEqual(r.messages.flatMap(m=>Array.isArray(m.content)?m.content.filter(p=>p.type==='image_url'):[]),[image('selected-old')]);
});
test('None means no images even with multimodal history',()=>{
    const r=request(); assert.equal(prepareVideoPromptRequest(r,marker,null),true); assert.equal(r.messages.length,2); assert.equal(r.messages[0].content,'History');
});
test('unrelated generation is not changed',()=>{
    const r=request();r.type='normal';const original=structuredClone(r);assert.equal(prepareVideoPromptRequest(r,marker,'old'),false);assert.deepEqual(r,original);
    r.type='quiet';const unrelated=structuredClone(r);assert.equal(prepareVideoPromptRequest(r,'different','old'),false);assert.deepEqual(r,unrelated);
});
test('marker is also detected in text parts',()=>{
    const r=request();r.messages[1].content=[text(`Create prompt ${marker}`),image('wrong')];assert.equal(prepareVideoPromptRequest(r,marker,'right'),true);assert.equal(r.messages[1].content,'Create prompt');
});
test('latest duplicate and active swipe are preferred',()=>{
    const chat=[{mes:'one',extra:{media:[{type:'image',url:'a'}]}},{mes:'two',extra:{media:[{type:'image',url:'a'},{type:'image',url:'b'}],media_index:0}}];
    const images=collectChatImages(chat,x=>x);assert.deepEqual(images.map(i=>i.url),['b','a']);assert.equal(images.at(-1).messageId,1);
});
test('legacy and markdown images are included; videos are not',()=>{
    const chat=[{mes:'![x](c)',extra:{image:'b'}},{mes:'video',extra:{media:[{url:'video.mp4',type:'video'}]}}];assert.deepEqual(collectChatImages(chat,x=>x).map(i=>i.url),['b','c']);
});
