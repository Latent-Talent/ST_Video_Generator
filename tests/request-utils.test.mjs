import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareVideoPromptRequest, collectChatImages, saveWorkflowFile} from '../request-utils.mjs';
const marker='[STVG:unique]';
const image=url=>({type:'image_url', image_url:{url}});
const text=text=>({type:'text',text});
const request=()=>({type:'quiet',seed:12,messages:[{role:'user',content:[text('History'),image('newest')]},{role:'system',content:`Create prompt\n${marker}`} ]});
test('selected older image is the only image and a fresh seed replaces the fixed seed',()=>{
    const r=request(); assert.equal(prepareVideoPromptRequest(r,marker,'selected-old',()=>0.5),true);
    assert.equal(r.seed,1073741824);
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

test('workflow save writes raw JSON to the named shared workflow', async () => {
    const draft = '{"1":{"inputs":{"seed":"%seed%"}}}';
    let calls = 0;
    const headers = {'Content-Type':'application/json'};
    await saveWorkflowFile(async (url, options) => {
        calls++;
        assert.equal(url, '/api/sd/comfy/save-workflow');
        assert.equal(options.method, 'POST');
        assert.equal(options.headers, headers);
        assert.deepEqual(JSON.parse(options.body), {file_name:'video.json', workflow:draft});
        return {ok:true};
    }, headers, 'video.json', draft);
    assert.equal(calls,1);
});
test('invalid workflows do not reach the server', async () => {
    const fetcher = () => assert.fail('Unexpected save request');
    for (const draft of ['', '{', 'null', '[]', '42']) await assert.rejects(saveWorkflowFile(fetcher, {}, 'video.json', draft));
    await assert.rejects(saveWorkflowFile(fetcher, {}, '', '{}'));
});
test('workflow save propagates HTTP and transport failures', async () => {
    await assert.rejects(saveWorkflowFile(async () => ({ok:false,text:async()=> 'disk full'}), {}, 'video.json', '{}'), /disk full/);
    await assert.rejects(saveWorkflowFile(async () => {throw new Error('offline');}, {}, 'video.json', '{}'), /offline/);
});

test('each matching video prompt request receives a new nonnegative 31-bit seed',()=>{
    const words=[0, 0.5, 1 - Number.EPSILON];
    const random=()=>words.shift();
    const requests=[request(),request(),request()];
    delete requests[0].seed;
    requests[1].seed=-1;
    for(const r of requests) assert.equal(prepareVideoPromptRequest(r,marker,null,random),true);
    assert.deepEqual(requests.map(r=>r.seed),[0,1073741824,2147483647]);
    for(const r of requests) assert.ok(Number.isInteger(r.seed) && r.seed>=0 && r.seed<=0x7fffffff);
});
