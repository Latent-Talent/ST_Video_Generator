import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareVideoPromptRequest, collectChatImages, saveWorkflowFile, excludeGeneratedVideoMessages, lastContextMessageText, firstFramePromptContext, FIRST_FRAME_CONTINUITY} from '../request-utils.mjs';
const marker='[STVG:unique]';
const image=url=>({type:'image_url', image_url:{url}});
const text=text=>({type:'text',text});
const request=()=>({type:'quiet',seed:12,messages:[{role:'user',content:[text('History'),image('newest')]},{role:'system',content:`Create prompt\n${marker}`} ]});
test('selected older image is the only image and the native seed is preserved',()=>{
    const r=request(); assert.equal(prepareVideoPromptRequest(r,marker,'selected-old'),true);
    assert.equal(r.seed,12);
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

test('video prompts preserve all native seed states with and without images',()=>{
    for(const supplied of [undefined,null,0,42,2147483647]) {
        for(const frame of [null,'selected-old']) {
            const r=request();
            if(supplied===undefined) delete r.seed; else r.seed=supplied;
            const hadSeed=Object.prototype.hasOwnProperty.call(r,'seed');
            assert.equal(prepareVideoPromptRequest(r,marker,frame),true);
            assert.equal(Object.prototype.hasOwnProperty.call(r,'seed'),hadSeed);
            assert.equal(r.seed,supplied);
            assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(JSON.stringify(r)),'seed'),hadSeed);
        }
    }
});

test('repair ghosts only extension-generated standalone video results and is idempotent',()=>{
    const ordinary={is_user:false,is_system:false,mes:'Story'};
    const video={is_user:false,is_system:false,mes:'Generated prompt',extra:{stvg_video:true,stvg_video_generation:{prompt:'keep'},media:[{url:'video.mp4',type:'video'}]}};
    const hidden={is_user:false,is_system:true,extra:{stvg_video:true}};
    const upload={is_user:true,is_system:false,extra:{media:[{type:'video'}]}};
    const native={is_user:false,is_system:false,extra:{media:[{type:'video',source:'generated'}]}};
    const legacy={is_user:false,extra:{stvg_video:true}};
    const chat=[ordinary,video,hidden,upload,native,legacy];
    assert.deepEqual(excludeGeneratedVideoMessages(chat),[1,5]);
    assert.deepEqual(chat.map(m=>m.is_system),[false,true,true,false,false,true]);
    assert.equal(video.extra.stvg_video_generation.prompt,'keep');
    assert.equal(video.extra.media[0].url,'video.mp4');
    assert.deepEqual(excludeGeneratedVideoMessages(chat),[]);
});
test('raw last message skips hidden messages and uncorrected generated video results',()=>{
    const chat=[{mes:'Story',is_user:true,is_system:false},{mes:'Excluded',is_system:true},{mes:'Generated prompt',is_user:false,is_system:false,extra:{stvg_video:true}}];
    assert.equal(lastContextMessageText(chat),'Story');
    assert.equal(lastContextMessageText(chat.slice(1)),'');
    assert.equal(lastContextMessageText([]),'');
});

test('additional instructions supplement the mode template in text-only generation', () => {
    const result = firstFramePromptContext('Base instructions', 'selected-frame', false, '  Slow camera pan.\nKeep focus on the subject.  ');
    assert.deepEqual(result, {instruction:'Base instructions\n\nAdditional instructions for this video prompt:\nSlow camera pan.\nKeep focus on the subject.', image:null});
});
test('additional instructions survive frame regeneration without overriding continuity', () => {
    const extra = 'Slow camera pan.';
    for (const frame of ['first-frame','replacement-frame']) {
        const result = firstFramePromptContext('Base instructions', frame, true, extra);
        assert.equal(result.image, frame);
        assert.equal(result.instruction, 'Base instructions\n\nAdditional instructions for this video prompt:\n'+extra+'\n\n'+FIRST_FRAME_CONTINUITY);
    }
});
test('blank instructions preserve the original behavior and do not leak to later requests', () => {
    for (const extra of ['', '  \n\t', undefined, null]) {
        assert.deepEqual(firstFramePromptContext('Base', 'frame', false, extra), {instruction:'Base', image:null});
        assert.deepEqual(firstFramePromptContext('Base', 'frame', true, extra), {instruction:'Base\n\n'+FIRST_FRAME_CONTINUITY, image:'frame'});
    }
    assert.throws(() => firstFramePromptContext('Base', '', true, 'Extra'), /no first-frame/);
});
test('additional instructions reach the outgoing LLM request with or without an image', () => {
    for (const include of [false, true]) {
        const prompt = firstFramePromptContext('Base', 'frame', include, 'Pan left.');
        const r = {type:'quiet', seed:42, messages:[{role:'system',content:prompt.instruction+'\n'+marker}]};
        assert.equal(prepareVideoPromptRequest(r,marker,prompt.image), true);
        assert.equal(r.messages[0].content,prompt.instruction);
        assert.equal(r.seed,42);
        assert.equal(r.messages.length,include ? 2 : 1);
    }
});
