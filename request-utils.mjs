// Pure helpers: shared by the extension and its Node regression tests.
export function prepareVideoPromptRequest(data, marker, image, random = Math.random) {
    if (data?.type !== 'quiet' || !Array.isArray(data.messages)) return false;
    const texts = content => typeof content === 'string' ? [content] : Array.isArray(content) ? content.filter(p => p?.type === 'text').map(p => p.text) : [];
    if (!data.messages.some(m => texts(m?.content).some(t => typeof t === 'string' && t.includes(marker)))) return false;
    // Send a fresh nonnegative 31-bit seed for each matching LLM request.
    // This avoids backend-specific missing/-1 semantics without changing
    // regular chat settings or the independent ComfyUI video seed.
    data.seed = Math.floor(random() * 0x80000000);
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

// First-frame behavior merged from the v0.1.56 source package.
export const FIRST_FRAME_CONTINUITY = `The supplied <Picture 1> is the **exact FIRST FRAME** of the target video.

Treat the image as authoritative for visible identity, facial and bodily appearance, clothing, pose, composition, environment, lighting, object placement, and spatial relationships at the opening.

- Begin with the precise visual state established by the image.
- Use the RP conversation to determine how the visible subjects and environment should develop from that state.
- Resolve discrepancies by prioritizing the image for visible starting conditions and the RP chat for narrative intentions and subsequent behavior.
- Do not verbally reset, replace, or reconstruct the first frame.
- Keep visual identities, clothing, lighting, scene geometry, and object continuity stable unless the roleplay explicitly supports a change.
- If the RP references something not visible in the image, introduce it only when physically plausible and narratively relevant.
- Do not assume that every character mentioned in the RP is visible or present in the scene.`;

export function firstFramePromptContext(instruction, frame, include) {
    if (include && !frame) throw new Error('Include first frame with LLM request is enabled, but no first-frame image is selected.');
    return {instruction: include ? `${instruction}\n\n${FIRST_FRAME_CONTINUITY}` : instruction, image: include ? frame : null};
}

export function shouldRegenerateForFrame(mode, previous, next, regenerate, include) {
    return Boolean(regenerate && include && previous !== next && !['free','raw_last','reroll'].includes(mode));
}

export function validateFirstFrameDataUrl(value) {
    const match = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(String(value || ''));
    if (!match || match[1].length % 4 !== 0) throw new Error('The selected first frame must be a PNG, JPEG or WebP base64 image.');
    const payload = match[1];
    const bytes = payload.length / 4 * 3 - (payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0);
    if (!bytes || bytes > 12 * 1024 * 1024) throw new Error('The selected first frame is empty or exceeds the 12 MiB image limit.');
    return value;
}
