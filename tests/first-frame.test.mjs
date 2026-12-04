import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import * as helpers from '../request-utils.mjs';

const script = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')
    .replace(/^import .*;\s*$/gm, '')
    .split('window.STVideoGen_activate = init;')[0]
    .replaceAll("await import('/script.js')", 'await __loadCore()')
    .replaceAll('import.meta.url', '"https://test.invalid/index.js"');
const FRAME = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ';
const old = {type:'image_url',image_url:{url:'older-chat-image'}};
const images = data => data.messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(p => p.type === 'image_url') : []);
function fixture({observe=true, load=null, api='openai', randomSeed=false, seed=42}={}) {
    const listeners = new Set(), calls = [], outgoing = [], logs = [];
    const context = {mainApi:api, chat:[], extensionSettings:{}, eventTypes:{CHAT_COMPLETION_SETTINGS_READY:'ready'}, eventSource:{on:(_,fn)=>listeners.add(fn),removeListener:(_,fn)=>listeners.delete(fn)}};
    const sandbox = vm.createContext({...helpers, crypto:webcrypto, Blob, URL, DOMException, structuredClone, setTimeout, clearTimeout,
        SillyTavern:{getContext:()=>context}, window:{location:{href:'https://test.invalid/'}}, document:{},
        console:{info:(...a)=>logs.push(a),warn:(...a)=>logs.push(a),error:(...a)=>logs.push(a)},
        __loadCore:async()=>({generateQuietPrompt:async options=>{
            calls.push(options);
            const data={type:'quiet',...(randomSeed ? {} : {seed}),messages:[{role:'user',content:[{type:'text',text:'RP history'},old]},{role:'system',content:options.quietPrompt}]};
            if(observe) for(const listener of listeners) listener(data);
            outgoing.push(data); return 'generated prompt';
        }}),
        fetch:async()=>{if(!load) throw Error('Unexpected fetch');return {ok:true,blob:async()=>new Blob([load.bytes],{type:load.mime})}},
        FileReader:class {readAsDataURL(blob){blob.arrayBuffer().then(b=>{this.result=`data:${blob.type};base64,${Buffer.from(b).toString('base64')}`;this.onload?.()}).catch(e=>this.onerror?.(e))}}
    });
    vm.runInContext(script+'\nglobalThis.underTest={promptForMode,quietGenerate};',sandbox);
    return {...sandbox.underTest,calls,outgoing,logs,listeners};
}
test('selected first frame is the only outgoing image, with verbatim continuity and the native fixed seed',async()=>{
    const f=fixture(); assert.equal(await f.promptForMode('scene','',FRAME,true),'generated prompt');
    assert.equal(images(f.outgoing[0]).length,1); assert.equal(images(f.outgoing[0])[0].image_url.url,FRAME);
    assert.ok(f.outgoing[0].messages[1].content.includes(helpers.FIRST_FRAME_CONTINUITY));
    assert.equal(f.outgoing[0].messages[0].content,'RP history'); assert.equal(f.outgoing[0].seed,42);
    assert.equal(f.listeners.size,0); assert.ok(!JSON.stringify(f.logs).includes(FRAME));
});
test('unchecked image inclusion is text-only even when a first frame is selected',async()=>{
    const f=fixture(); await f.promptForMode('scene','',FRAME,false);
    assert.equal(images(f.outgoing[0]).length,0); assert.ok(!f.calls[0].quietPrompt.includes(helpers.FIRST_FRAME_CONTINUITY));
    assert.equal(f.outgoing[0].seed,42); assert.equal(f.listeners.size,0);
});
test('unobserved outgoing request cannot be accepted',async()=>{
    const f=fixture({observe:false});await assert.rejects(f.promptForMode('scene','',FRAME,true),/Could not verify/);assert.equal(f.listeners.size,0);
});
test('enabled image without a selected frame fails before generation',async()=>{
    const f=fixture(); await assert.rejects(f.promptForMode('scene','','',true),/no first-frame image/);assert.equal(f.calls.length,0);
});
test('private URL is converted to base64 in browser before generation',async()=>{
    const bytes=new Uint8Array([137,80,78,71,13,10,26,10]);const f=fixture({load:{bytes,mime:'image/png'}});
    await f.promptForMode('scene','','https://test.invalid/private.png',true);
    assert.equal(images(f.outgoing[0])[0].image_url.url,'data:image/png;base64,'+Buffer.from(bytes).toString('base64'));
});
test('unsupported image MIME and malformed data URL fail before generation',async()=>{
    const f=fixture({load:{bytes:new Uint8Array([1]),mime:'text/plain'}});
    await assert.rejects(f.quietGenerate('test','https://test.invalid/private.txt'),/PNG/);
    await assert.rejects(f.quietGenerate('test','data:image/png;base64,AA'),/base64/);assert.equal(f.calls.length,0);
});
test('decoded size limit includes exact boundary and rejects larger data URLs',()=>{
    const max=12*1024*1024; const prefix='data:image/png;base64,';
    const limit=prefix+'A'.repeat(max/3*4); assert.equal(helpers.validateFirstFrameDataUrl(limit),limit);
    assert.throws(()=>helpers.validateFirstFrameDataUrl(limit+'AA=='),/12 MiB/);
});
test('review frame changes regenerate only when image inclusion is enabled and the mode uses LLM',()=>{
    assert.equal(helpers.shouldRegenerateForFrame('scene','old','new',true,true),true);
    assert.equal(helpers.shouldRegenerateForFrame('scene','old','',true,true),true);
    assert.equal(helpers.shouldRegenerateForFrame('scene','old','new',true,false),false);
    assert.equal(helpers.shouldRegenerateForFrame('scene','old','old',true,true),false);
    for(const mode of ['free','raw_last','reroll']) assert.equal(helpers.shouldRegenerateForFrame(mode,'old','new',true,true),false);
});
test('non-chat-completion API rejects requested vision but supports text-only',async()=>{
    const f=fixture({api:'textgenerationwebui'});await assert.rejects(f.promptForMode('scene','',FRAME,true),/Chat Completion/);assert.equal(f.calls.length,0);
    assert.equal(await f.promptForMode('scene','',FRAME,false),'generated prompt');
});

test('successive LLM requests follow native random mode with or without a first frame',async()=>{
    const f=fixture({randomSeed:true});
    await f.promptForMode('scene','',FRAME,true);
    await f.promptForMode('scene','',FRAME,false);
    assert.equal(f.outgoing.length,2);
    for(const r of f.outgoing) assert.equal(Object.prototype.hasOwnProperty.call(r,'seed'),false);
    assert.equal(f.listeners.size,0);
});
test('fixed seed zero survives both initial and subsequent video prompts',async()=>{
    const f=fixture({seed:0});
    await f.promptForMode('scene','',FRAME,true);
    await f.promptForMode('scene','',FRAME,false);
    for(const r of f.outgoing) assert.equal(r.seed,0);
});
