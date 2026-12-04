// Pure helpers: shared by the extension and its Node regression tests.
export function prepareVideoPromptRequest(data, marker, image) {
    if (data?.type !== 'quiet' || !Array.isArray(data.messages)) return false;
    const texts = content => typeof content === 'string' ? [content] : Array.isArray(content) ? content.filter(p => p?.type === 'text').map(p => p.text) : [];
    if (!data.messages.some(m => texts(m?.content).some(t => typeof t === 'string' && t.includes(marker)))) return false;
    // Omission is the OpenAI-compatible random-seed contract. Do not send -1
    // or change the saved SillyTavern seed. Unrelated requests remain untouched.
    delete data.seed;
    data.messages = data.messages.map(m => {
        if (typeof m.content === 'string') return {...m, content: m.content.replaceAll(marker, '').trim()};
        if (!Array.isArray(m.content)) return m;
        const parts = m.content.filter(p => !['image_url','input_image'].includes(p?.type)).map(p => p?.type === 'text' ? {...p,text:p.text.replaceAll(marker, '').trim()} : p);
        return {...m, content: parts.length && parts.every(p => p?.type === 'text') ? parts.map(p => p.text).join('\n') : parts.length ? parts : ''};
    });
    if (image) data.messages.push({role:'user',content:[{type:'text',text:'This is the selected first frame. Use only this image as the visual reference for the video prompt requested above.'},{type:'image_url',image_url:{url:image}}]});
    return true;
}

export function collectChatImages(chat, normalize) {
    const byUrl = new Map();
    chat.forEach((msg, messageId) => {
        const extra = msg?.extra || {};
        const media = Array.isArray(extra.media) ? extra.media : [];
        const images = media.filter(m => m?.url && (!m.type || m.type === 'image'));
        const active = media[Number(extra.media_index) || 0];
        const add = (url,title) => { if (!url) return; const key = normalize(url); if (!key) return; byUrl.delete(key); byUrl.set(key,{url:key,title:title || msg.mes || 'Chat image',messageId}); };
        for (const m of images) add(m.url,m.title);
        if (!media.length) { add(extra.image); add(extra.image_url); }
        for (const m of String(msg?.mes || '').matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) add(m[1]);
        // Prefer the currently displayed image in the latest message, not the last stored swipe.
        if (active?.url && (!active.type || active.type === 'image')) add(active.url, active.title);
    });
    return [...byUrl.values()];
}

// Save the actual shared SillyTavern workflow file, not a settings override.
export async function saveWorkflowFile(fetcher, headers, fileName, draft) {
    if (typeof fileName !== 'string' || !fileName.trim()) throw new Error('Select a workflow first.');
    const workflow = String(draft ?? '').trim();
    const parsed = JSON.parse(workflow);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Workflow must be a JSON object.');
    const response = await fetcher('/api/sd/comfy/save-workflow', {
        method: 'POST', headers, body: JSON.stringify({file_name: fileName, workflow}),
    });
    if (!response.ok) throw new Error(`Failed to save workflow: ${await response.text()}`);
}
