import { Popper } from '../../../../lib.js';
import { prepareVideoPromptRequest, collectChatImages, saveWorkflowFile, validateFirstFrameDataUrl, firstFramePromptContext, shouldRegenerateForFrame, excludeGeneratedVideoMessages, lastContextMessageText } from './request-utils.mjs';


const MODULE = 'st_video_generation';
let activeVideoPromptGeneration = false;
let videoPromptAbortRequested = false;
let generationBusy = false;
let workflowEditorOpen = false;
function chatIdentity() {
    const c = ctx();
    return JSON.stringify([c.groupId ?? null, c.characterId ?? null, c.chatId ?? null]);
}
function assertChat(identity) {
    if (chatIdentity() !== identity) throw new Error('The chat changed during video generation. Result was not inserted.');
}
function accepted(result) { return result === (ctx().POPUP_RESULT?.AFFIRMATIVE ?? 1) || result === true; }

function isAbortLikeError(error) {
    if (videoPromptAbortRequested) return true;
    const name = String(error?.name || '');
    const message = String(error?.message || error || '').toLowerCase();
    return name === 'AbortError' || message.includes('abort') || message.includes('cancelled') || message.includes('canceled') || message.includes('stopped');
}

function stopVideoPromptGeneration() {
    if (!activeVideoPromptGeneration) return false;
    videoPromptAbortRequested = true;
    try {
        const c = ctx();
        if (typeof c.stopGeneration === 'function') {
            c.stopGeneration();
            return true;
        }
    } catch (e) {
        console.warn('[STVG] stopGeneration failed', e);
    }
    return false;
}

function looksLikeNativeStopControl(target) {
    const el = target?.closest?.('#mes_stop, #stop_button, .stop_button, .mes_stop, [data-action="stop"], [aria-label*="stop" i], [title*="stop" i]');
    if (el) return true;
    const candidate = target?.closest?.('button, .menu_button, .interactable');
    const label = String(candidate?.textContent || '').trim().toLowerCase();
    return label === 'stop' || label === 'stop generation';
}

function installVideoPromptAbortHooks() {
    if (document.documentElement.dataset.stvgAbortHooks === '1') return;
    document.documentElement.dataset.stvgAbortHooks = '1';
    document.addEventListener('click', (event) => {
        if (!activeVideoPromptGeneration) return;
        if (looksLikeNativeStopControl(event.target)) stopVideoPromptGeneration();
    }, true);
    document.addEventListener('keydown', (event) => {
        if (!activeVideoPromptGeneration || event.key !== 'Escape') return;
        stopVideoPromptGeneration();
    }, true);
}
const DEFAULT_MODE_PROMPTS = Object.freeze({
    you: 'Create a concise but detailed video-generation prompt depicting {{char}}. Describe visible appearance, clothing, setting, camera framing, motion, lighting, and temporal action. Do not include commentary or explanations. The video duration is {duration} seconds. Output only the video prompt.',
    face: 'Create a concise but detailed close-up cinematic video prompt depicting {{char}}. Focus on face, hair, expression, subtle natural motion, camera behavior, lighting, and background. The video duration is {duration} seconds. Output only the video prompt.',
    me: 'Create a concise but detailed cinematic video prompt depicting {{user}} as inferred from the roleplay context. Describe visible appearance, clothing, setting, camera framing, motion, lighting, and temporal action. The video duration is {duration} seconds. Output only the video prompt.',
    scene: 'Create one coherent cinematic video-generation prompt for the current story scene. Include the important visible characters, their positions, actions over time, environment, lighting, camera framing/movement, and continuity. The video duration is {duration} seconds. Do not summarize; write only the final video prompt.',
    last: 'Turn the last chat message into one coherent cinematic video-generation prompt. Preserve visible actions and scene continuity. Include characters, movement over time, environment, lighting and camera behavior. The video duration is {duration} seconds. Output only the video prompt.',
    raw_last: '__RAW_LAST__',
});

const DEFAULTS = Object.freeze({
    comfy_url: '',
    workflow: '',
    workflow_override: '',
    workflow_override_name: '',
    duration: 6,
    width: 1024,
    height: 576,
    fps: 24,
    megapixels: 1.0,
    steps: 20,
    cfg: 4,
    seed: -1,
    use_char_ref: true,
    edit_prompt: true,
    visible: true,
    enhancer_model: '',
    video_model: '',
    clip_model: '',
    prefix: '',
    negative: '',
    prompt_instructions: DEFAULT_MODE_PROMPTS,
    custom_placeholders: {},
});

const WORKFLOW_PLACEHOLDERS = [
    ['%prompt%', 'Final positive prompt text'],
    ['%negative_prompt%', 'Negative prompt text'],
    ['%seed%', 'Seed integer'],
    ['%width%', 'Output width'],
    ['%height%', 'Output height'],
    ['%steps%', 'Sampling steps'],
    ['%cfg%', 'CFG / guidance value'],
    ['%duration%', 'Target duration in seconds'],
    ['%fps%', 'Target frames per second'],
    ['%megapixels%', 'Megapixel target/value'],
    ['%enhancer%', 'ComfyUI prompt-enhancer text encoder / CLIP model filename'],
    ['%video_model%', 'ComfyUI video / diffusion model filename'],
    ['%clip_model%', 'ComfyUI CLIP / text encoder model filename'],
    ['%first_frame_url%', 'First-frame image URL from chat selection'],
    ['%first_frame_base64%', 'First-frame image base64 payload'],
    ['%char_ref_url%', 'Character portrait URL'],
    ['%char_ref_base64%', 'Character portrait base64 payload'],
];

function ctx() { return SillyTavern.getContext(); }
function settings() {
    const c = ctx();
    c.extensionSettings[MODULE] ??= {};
    const s = c.extensionSettings[MODULE];
    for (const [k,v] of Object.entries(DEFAULTS)) {
        if (!(k in s)) s[k] = structuredClone(v);
    }
    s.prompt_instructions ??= structuredClone(DEFAULT_MODE_PROMPTS);
    for (const [k,v] of Object.entries(DEFAULT_MODE_PROMPTS)) {
        if (!(k in s.prompt_instructions)) s.prompt_instructions[k] = v;
    }
    if (!s.enhancer_model && s.llm_model) s.enhancer_model = String(s.llm_model);
    delete s.llm_model;
    delete s.prompt_model_mode;
    delete s.prompt_model;
    if (!s.comfy_url && c.extensionSettings?.sd?.comfy_url) s.comfy_url = c.extensionSettings.sd.comfy_url;
    return s;
}

function setSelectOptions(id, values=[], currentValue='', placeholderLabel='') {
    const el = document.getElementById(id);
    if (!el) return;
    const unique = [];
    const seen = new Set();
    for (const v of values) {
        const s = String(v || '').trim();
        if (!s || seen.has(s)) continue;
        seen.add(s);
        unique.push(s);
    }
    unique.sort((a, b) => a.localeCompare(b));
    if (currentValue && !seen.has(currentValue)) unique.unshift(currentValue);
    const options = [];
    if (placeholderLabel) options.push(`<option value="">${esc(placeholderLabel)}</option>`);
    options.push(...unique.map(v => `<option value="${esc(v)}">${esc(v)}</option>`));
    el.innerHTML = options.join('');
    el.value = currentValue || '';
}

function save() { ctx().saveSettingsDebounced?.(); }
function headers() { return ctx().getRequestHeaders?.() ?? { 'Content-Type':'application/json' }; }
function toast(kind, msg) { globalThis.toastr?.[kind]?.(msg) ?? console[kind === 'error' ? 'error' : 'log'](msg); }
function showGenerationStatus(message) {
    if (!globalThis.toastr?.info) return null;
    return globalThis.toastr.info(message, 'Video Generation', {
        timeOut: 0,
        extendedTimeOut: 0,
        closeButton: false,
        tapToDismiss: false,
        newestOnTop: true,
    });
}
function clearGenerationStatus(handle) {
    if (!handle) return;
    try { globalThis.toastr?.clear?.(handle); } catch {}
}
function closeSillyTavernMenus() {
    const selectors = ['#extensionsMenu', '#extensionsMenuPopup', '#optionsMenu', '#options'];
    for (const selector of selectors) {
        const el = document.querySelector(selector);
        if (el && getComputedStyle(el).display !== 'none') el.style.display = 'none';
    }
    // Let SillyTavern's own outside-click handlers close whichever menu implementation is active.
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
}

function esc(s='') { return String(s).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[m])); }
function absUrl(url) { try { return new URL(url, window.location.href).href; } catch { return url || ''; } }


function getModeInstruction(mode) {
    const s = settings();
    return s.prompt_instructions?.[mode] ?? DEFAULT_MODE_PROMPTS[mode] ?? '';
}

function expandInstructionVariables(instruction) {
    const s = settings();
    return String(instruction || '')
        .replaceAll('{{duration}}', String(Number(s.duration)))
        .replaceAll('{duration}', String(Number(s.duration)));
}

function workflowPlaceholderPanelHtml(workflowText='', customPlaceholders=settings().custom_placeholders) {
    const standard = WORKFLOW_PLACEHOLDERS.map(([name, desc]) => {
        const present = workflowText.includes(name);
        return `<div class="stvg-editor-placeholder" data-placeholder-row="${esc(name)}" title="${esc(desc)}">
            <span class="stvg-ph-status ${present ? 'present' : 'missing'}">${present ? '✅' : '❌'}</span>
            <code>"${esc(name)}"</code>
        </div>`;
    }).join('');
    const custom = Object.entries(customPlaceholders || {}).map(([name, value]) => {
        const token = name.startsWith('%') ? name : `%${name}%`;
        const bare = token.replace(/^%|%$/g, '');
        const present = workflowText.includes(token);
        return `<div class="stvg-custom-placeholder-row" data-custom-placeholder="${esc(token)}">
            <div class="stvg-editor-placeholder stvg-custom-placeholder-heading" title="Custom placeholder">
                <span class="stvg-ph-status ${present ? 'present' : 'missing'}">${present ? '✅' : '❌'}</span>
                <code>"${esc(token)}"</code>
            </div>
            <input class="text_pole stvg-custom-ph-name" value="${esc(bare)}" data-custom-name="${esc(token)}" aria-label="Custom placeholder name">
            <input class="text_pole stvg-custom-ph-value" value="${esc(String(value))}" data-custom-value="${esc(token)}" aria-label="Replacement value for ${esc(token)}">
            <button type="button" class="menu_button stvg-custom-remove" data-remove-custom="${esc(token)}" title="Remove custom placeholder"><i class="fa-solid fa-trash"></i></button>
        </div>`;
    }).join('');
    return `${standard}<div class="stvg-editor-custom-title">Custom</div><button type="button" id="stvg_add_custom_placeholder" class="menu_button stvg-custom-add" title="Add custom placeholder"><i class="fa-solid fa-plus"></i></button><div id="stvg_custom_placeholders">${custom}</div>`;
}

function parseCustomPlaceholderValue(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return '';
    try { return JSON.parse(text); } catch { return text; }
}

function updateEditorPlaceholderStatuses(root, workflowText) {
    root.querySelectorAll('[data-placeholder-row], [data-custom-placeholder]').forEach(row => {
        const token = row.dataset.placeholderRow || row.dataset.customPlaceholder;
        const status = row.querySelector('.stvg-ph-status');
        const present = !!token && workflowText.includes(token);
        if (!status) return;
        status.textContent = present ? '✅' : '❌';
        status.classList.toggle('present', present);
        status.classList.toggle('missing', !present);
    });
}

function updateWorkflowStatus() {
    const el = document.getElementById('stvg_workflow_status');
    if (!el) return;
    const s = settings();
    const legacyOverride = s.workflow_override_name === s.workflow && !!s.workflow_override?.trim();
    const discard = document.getElementById('stvg_clear_workflow_override');
    if (discard) { discard.hidden = !legacyOverride; discard.style.display = legacyOverride ? '' : 'none'; }
    if (legacyOverride) {
        const base = s.workflow_override_name || s.workflow || 'selected workflow';
        el.innerHTML = `Unsaved legacy override for <b>${esc(base)}</b>. <span class="stvg-subtle">Open Edit Workflow and Save to write it to the file, or discard the override.</span>`;
    } else {
        el.innerHTML = `Using selected workflow file <b>${esc(s.workflow || '(none selected)')}</b>.`;
    }
}

function bindPlaceholderInserters(root, textareaSelector) {
    root.querySelectorAll('.stvg-placeholder-chip').forEach(btn => btn.addEventListener('click', () => {
        const token = btn.dataset.placeholder || '';
        const ta = root.querySelector(textareaSelector);
        if (!ta) return;
        const start = ta.selectionStart ?? ta.value.length;
        const end = ta.selectionEnd ?? ta.value.length;
        ta.setRangeText(token, start, end, 'end');
        ta.focus();
    }));
}

async function blobToDataUrl(blob) {
    return await new Promise((resolve,reject)=>{ const r=new FileReader(); r.onload=()=>resolve(r.result); r.onerror=reject; r.readAsDataURL(blob); });
}
async function imageUrlToBase64(url, label='image') {
    if (!url) throw new Error(`No ${label} was selected.`);
    if (url.startsWith('data:')) {
        const encoded = url.split(',')[1] || '';
        if (!encoded.trim()) throw new Error(`${label} contains no image data.`);
        return encoded;
    }
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Could not read ${label} (${res.status})`);
    const blob = await res.blob();
    if (!blob || blob.size <= 0) throw new Error(`${label} resolved to an empty file.`);
    const dataUrl = await blobToDataUrl(blob);
    const encoded = String(dataUrl).split(',')[1] || '';
    if (!encoded.trim()) throw new Error(`${label} could not be converted to base64.`);
    return encoded;
}

function characterImageUrl() {
    const c = ctx();
    try {
        if (typeof c.getCharacterAvatar === 'function') return absUrl(c.getCharacterAvatar());
    } catch {}
    const char = Array.isArray(c.characters) && Number.isInteger(c.characterId) ? c.characters[c.characterId] : null;
    if (char?.avatar && char.avatar !== 'none') return absUrl(`/characters/${encodeURIComponent(char.avatar)}`);
    const src = document.querySelector('#avatar_load_preview img, #avatar_load_preview, .mes[is_user="false"] .avatar img')?.getAttribute?.('src');
    return src ? absUrl(src) : '';
}

function chatImages() { return collectChatImages(ctx().chat || [], absUrl); }
function lastChatImage() { const a=chatImages(); return a.length ? a[a.length-1] : null; }

async function chooseChatImage() {
    const items = chatImages();
    if (!items.length) { toast('warning','No images were found in this chat.'); return null; }
    const html = `<div class="stvg-chat-image-grid">${items.map((x,i)=>`<div class="stvg-chat-image-card" data-stvg-i="${i}" title="Message ${x.messageId}"><img src="${esc(x.url)}"><small>Message ${x.messageId}</small></div>`).join('')}</div>`;
    const c = ctx();
    if (c.Popup && c.POPUP_TYPE) {
        const p = new c.Popup(html, c.POPUP_TYPE.DISPLAY, '', { wide:true, large:true });
        let chosen = null;
        const bind = () => p.dlg.querySelectorAll('[data-stvg-i]').forEach(el => el.addEventListener('click', ()=>{ chosen = items[Number(el.dataset.stvgI)]; p.complete?.(1); }));
        bind();
        return accepted(await p.show()) ? chosen : null;
    }
    const input = prompt(items.map((x,i)=>`${i}: message ${x.messageId} — ${x.url}`).join('\n')+'\n\nEnter image number:');
    if (input === null || !input.trim()) return null;
    const idx = Number(input);
    return Number.isInteger(idx) ? items[idx] ?? null : null;
}

async function selectedImageDataUrl(url) {
    if (!url) return null;
    if (String(url).startsWith('data:')) return validateFirstFrameDataUrl(url);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Unable to read selected first frame (HTTP ${response.status}).`);
    const blob = await response.blob();
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(blob.type) || !blob.size || blob.size > 12 * 1024 * 1024) {
        throw new Error('The selected first frame must be a nonempty PNG, JPEG or WebP image up to 12 MiB.');
    }
    return validateFirstFrameDataUrl(await blobToDataUrl(blob));
}

async function quietGenerate(instruction, quietImage = null) {
    if (activeVideoPromptGeneration) throw new Error('A video prompt request is already running.');
    videoPromptAbortRequested = false;
    activeVideoPromptGeneration = true;
    let events, eventName, listener;
    try {
        const core = await import('/script.js');
        const c = ctx();
        await repairVideoContext();
        if (typeof core.generateQuietPrompt !== 'function') throw new Error('SillyTavern quiet generation is unavailable.');
        const chatCompletion = c.mainApi === 'openai';
        if (!chatCompletion && quietImage) throw new Error('First-frame prompt generation requires a vision-capable Chat Completion connection.');
        if (!chatCompletion) return String(await core.generateQuietPrompt({quietPrompt: instruction}) ?? '').trim();
        events = c.eventSource;
        eventName = c.eventTypes?.CHAT_COMPLETION_SETTINGS_READY;
        if (!events?.on || !events?.removeListener || !eventName) throw new Error('SillyTavern chat-completion request hook is unavailable.');
        const marker = `[STVG:${Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')}]`;
        const image = await selectedImageDataUrl(quietImage);
        if (videoPromptAbortRequested) throw new DOMException('Video prompt generation stopped.', 'AbortError');
        let matched = false;
        let hookError;
        listener = data => {
            try {
                if (prepareVideoPromptRequest(data, marker, image)) matched = true;
            } catch (e) { hookError = e; }
        };
        events.on(eventName, listener);
        // Supply the image at the outgoing OpenAI request boundary rather than relying
        // on the host's model-name vision heuristics or chat-history image inlining.
        const result = await core.generateQuietPrompt({quietPrompt: `${instruction}\n${marker}`, removeReasoning: true});
        if (hookError) throw hookError;
        if (!matched) throw new Error('Could not verify the outgoing video prompt request. No video was submitted.');
        if (videoPromptAbortRequested) throw new DOMException('Video prompt generation stopped.', 'AbortError');
        return String(result ?? '').trim();
    } catch (e) {
        if (isAbortLikeError(e)) {
            const abortError = new Error('Video prompt generation stopped.');
            abortError.name = 'AbortError';
            throw abortError;
        }
        throw e;
    } finally {
        if (listener) events.removeListener(eventName, listener);
        activeVideoPromptGeneration = false;
    }
}

function lastMessageText() {
    return lastContextMessageText(ctx().chat || []);
}
async function promptForMode(mode, custom='', firstFrameUrl='', includeFirstFrameWithRequest=Boolean(firstFrameUrl), additionalInstructions='') {
    if (mode === 'free') return custom.trim();
    const configured = getModeInstruction(mode);
    if (configured === '__RAW_LAST__') return lastMessageText();
    const instruction = expandInstructionVariables(configured || custom);
    const context = firstFramePromptContext(instruction, firstFrameUrl, includeFirstFrameWithRequest, additionalInstructions);
    return await quietGenerate(context.instruction, context.image);
}

function buildComfyApiUrl(pathname) {
    const base = String(settings().comfy_url || '').trim();
    if (!base) throw new Error('ComfyUI URL is not configured.');
    const url = new URL(base);
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/${String(pathname || '').replace(/^\/+/, '')}`;
    return url.href;
}

async function fetchComfyThroughStProxy(pathname) {
    const target = buildComfyApiUrl(pathname);
    const proxyUrl = `/proxy/${encodeURIComponent(target)}`;
    const r = await fetch(proxyUrl, { method: 'GET' });
    if (!r.ok) {
        throw new Error(`SillyTavern proxy HTTP ${r.status}`);
    }
    return await r.json();
}

async function fetchComfyDirect(pathname) {
    const target = buildComfyApiUrl(pathname);
    const r = await fetch(target, { method: 'GET' });
    if (!r.ok) throw new Error(`ComfyUI HTTP ${r.status}`);
    return await r.json();
}

async function fetchTextEncoderModels() {
    const errors = [];

    // Preferred extension-only path: use SillyTavern's existing generic CORS
    // proxy. No separate server plugin is required.
    try {
        const data = await fetchComfyThroughStProxy('/models/text_encoders');
        if (Array.isArray(data)) return data.map(String).filter(Boolean);
    } catch (e) {
        errors.push(`ST proxy: ${e.message || e}`);
    }

    // Older ComfyUI builds may not expose /models/text_encoders. Query loader
    // node choices through the same SillyTavern proxy instead.
    try {
        const found = new Set();
        for (const nodeName of ['CLIPLoader', 'DualCLIPLoader', 'TripleCLIPLoader']) {
            try {
                const info = await fetchComfyThroughStProxy(`/object_info/${encodeURIComponent(nodeName)}`);
                const required = info?.[nodeName]?.input?.required || {};
                for (const [key, spec] of Object.entries(required)) {
                    if (!/clip.*name|text.*encoder|model.*name/i.test(key)) continue;
                    const choices = Array.isArray(spec) ? spec[0] : null;
                    if (Array.isArray(choices)) {
                        for (const value of choices) found.add(String(value));
                    }
                }
            } catch {}
        }
        if (found.size) return Array.from(found);
    } catch (e) {
        errors.push(`ST proxy object_info: ${e.message || e}`);
    }

    // Direct fallback for setups where ComfyUI allows browser CORS.
    try {
        const data = await fetchComfyDirect('/models/text_encoders');
        if (Array.isArray(data)) return data.map(String).filter(Boolean);
    } catch (e) {
        errors.push(`direct: ${e.message || e}`);
    }

    try {
        const found = new Set();
        for (const nodeName of ['CLIPLoader', 'DualCLIPLoader', 'TripleCLIPLoader']) {
            try {
                const info = await fetchComfyDirect(`/object_info/${encodeURIComponent(nodeName)}`);
                const required = info?.[nodeName]?.input?.required || {};
                for (const [key, spec] of Object.entries(required)) {
                    if (!/clip.*name|text.*encoder|model.*name/i.test(key)) continue;
                    const choices = Array.isArray(spec) ? spec[0] : null;
                    if (Array.isArray(choices)) {
                        for (const value of choices) found.add(String(value));
                    }
                }
            } catch {}
        }
        if (found.size) return Array.from(found);
    } catch (e) {
        errors.push(`direct object_info: ${e.message || e}`);
    }

    throw new Error(
        `${errors.join('; ')}. Enable SillyTavern enableCorsProxy or ComfyUI browser CORS for text-encoder lookup.`,
    );
}

async function fetchComfyFolderModels(folder) {
    const s = settings();
    if (!s.comfy_url) throw new Error('ComfyUI URL is not configured.');

    if (folder === 'diffusion_models') {
        // Use SillyTavern's existing dedicated ComfyUI model proxy. It already
        // reads ComfyUI object_info server-side and therefore has no browser CORS issue.
        const r = await fetch('/api/sd/comfy/models', {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify({ url: s.comfy_url }),
        });
        if (!r.ok) throw new Error(await r.text() || `ComfyUI model lookup HTTP ${r.status}`);
        const data = await r.json();
        const values = (Array.isArray(data) ? data : [])
            .filter(x => /^UNet:|^GGUF:/i.test(String(x?.text || '')))
            .map(x => String(x?.value || ''))
            .filter(Boolean);
        return [...new Set(values)].sort((a, b) => a.localeCompare(b));
    }

    if (folder === 'text_encoders') {
        const values = await fetchTextEncoderModels();
        return [...new Set(values)].sort((a, b) => a.localeCompare(b));
    }

    throw new Error(`Unsupported ComfyUI model folder: ${folder}`);
}

function setModelLookupStatus(kind, message, isError=false) {
    const el = document.getElementById(`stvg_${kind}_model_status`);
    if (!el) return;
    el.textContent = message;
    el.hidden = !message;
    el.classList.toggle('stvg-error', Boolean(isError));
}

async function refreshComfyModelSelector(kind) {
    const s = settings();
    const config = {
        enhancer: {
            folder: 'text_encoders',
            key: 'enhancer_model',
            id: 'stvg_enhancer_model',
            placeholder: 'Select enhancer model',
        },
        video: {
            folder: 'diffusion_models',
            key: 'video_model',
            id: 'stvg_video_model',
            placeholder: 'Select diffusion model',
        },
        clip: {
            folder: 'text_encoders',
            key: 'clip_model',
            id: 'stvg_clip_model',
            placeholder: 'Select CLIP / text encoder',
        },
    }[kind];
    if (!config) return;

    setModelLookupStatus(kind, `Loading ComfyUI ${config.folder}…`);
    try {
        // Each selector performs its own lookup. Enhancer and CLIP intentionally
        // query the same text_encoders folder independently so they can be refreshed
        // and selected independently.
        const values = await fetchComfyFolderModels(config.folder);
        setSelectOptions(config.id, values, String(s[config.key] || ''), config.placeholder);

        if (!s[config.key] && values.length) {
            s[config.key] = values[0];
            const el = document.getElementById(config.id);
            if (el) el.value = s[config.key];
            save();
        }

        setModelLookupStatus(kind, '');
    } catch (e) {
        setSelectOptions(config.id, [], String(s[config.key] || ''), config.placeholder);
        setModelLookupStatus(
            kind,
            `Lookup failed. ${e.message || e}`,
            true,
        );
        console.warn(`[STVG] ${kind} model lookup failed`, e);
    }
}

async function refreshAllComfyModelSelectors() {
    await Promise.allSettled([
        refreshComfyModelSelector('enhancer'),
        refreshComfyModelSelector('video'),
        refreshComfyModelSelector('clip'),
    ]);
}

async function loadWorkflows() {
    const s = settings();
    const sel = document.querySelector('#stvg_workflow');
    if (!sel) return;
    sel.innerHTML = '<option value="">Loading…</option>';
    try {
        const r = await fetch('/api/sd/comfy/workflows', {method:'POST',headers:headers(),body:JSON.stringify({url:s.comfy_url})});
        if (!r.ok) throw new Error(await r.text());
        const data = await r.json();
        const names = Array.isArray(data) ? data.map(x => typeof x === 'string' ? x : x?.name).filter(Boolean) : [];
        sel.innerHTML = names.map(n=>`<option value="${esc(n)}">${esc(n)}</option>`).join('') || '<option value="">No workflows found</option>';
        if (names.includes(s.workflow)) sel.value = s.workflow; else if (names.length) { s.workflow = names[0]; sel.value = names[0]; save(); }
    } catch(e) {
        sel.innerHTML = '<option value="">Unable to load workflows</option>';
        console.error('[STVG] workflow load failed', e);
    } finally {
        updateWorkflowStatus();
    }
}
async function loadWorkflowText(fileName) {
    const s = settings();
    const chosen = fileName || s.workflow;
    if (!chosen) throw new Error('Select a ComfyUI workflow in Video Generation settings.');
    const r = await fetch('/api/sd/comfy/workflow', {method:'POST',headers:headers(),body:JSON.stringify({file_name:chosen})});
    if (!r.ok) throw new Error(`Failed to load workflow: ${await r.text()}`);
    const workflow = await r.json();
    return typeof workflow === 'string' ? workflow : JSON.stringify(workflow, null, 2);
}
async function getActiveWorkflowText() {
    const s = settings();
    if (s.workflow_override_name === s.workflow && s.workflow_override?.trim()) return s.workflow_override;
    return await loadWorkflowText();
}
function replaceJsonPlaceholder(text, key, value) {
    const needle = `"%${key}%"`;
    return text.replaceAll(needle, JSON.stringify(value));
}


function validateWorkflowJson(text) {
    try {
        JSON.parse(text);
        return { ok: true, message: 'Valid JSON.' };
    } catch (e) {
        return { ok: false, message: e.message || String(e) };
    }
}

async function openWorkflowEditor() {
    const s = settings();
    if (!s.workflow) {
        toast('warning', 'Select a workflow first.');
        return;
    }
    const c = ctx();
    if (!(c.Popup && c.POPUP_TYPE)) {
        toast('warning', 'This SillyTavern build does not support the workflow editor popup.');
        return;
    }

    const fileName = s.workflow;
    const original = await loadWorkflowText(fileName);
    const starting = s.workflow_override_name === fileName && s.workflow_override?.trim() ? s.workflow_override : original;
    const customDraft = structuredClone(s.custom_placeholders || {});
    let workflowDraft = starting;
    let saving = false;
    const html = `
    <div id="stvg_workflow_editor">
      <h2 class="stvg-editor-title">ComfyUI Workflow Editor: ${esc(fileName)}</h2>
      <div class="stvg-editor-columns">
        <section class="stvg-editor-json-pane">
          <div class="stvg-editor-pane-title">Workflow (JSON)</div>
          <textarea id="stvg_workflow_text" class="text_pole stvg-workflow-textarea">${esc(starting)}</textarea>
        </section>
        <aside class="stvg-editor-placeholder-pane">
          <div class="stvg-editor-pane-title">Placeholders</div>
          <div id="stvg_editor_placeholder_list">${workflowPlaceholderPanelHtml(starting, customDraft)}</div>
        </aside>
      </div>
    </div>`;

    const p = new c.Popup(html, c.POPUP_TYPE.CONFIRM, '', {
        okButton:'Save', cancelButton:'Cancel', wide:true, large:true, wider:true,
        onClosing: async popup => {
            if (saving) return false;
            if (!accepted(popup.result)) return true;
            const edited = popup.dlg.querySelector('#stvg_workflow_text')?.value ?? workflowDraft;
            saving = true;
            popup.dlg.inert = true;
            try {
                await saveWorkflowFile(fetch, headers(), fileName, edited);
                s.custom_placeholders = customDraft;
                // Only clear the migrated override after the server confirms the write.
                if (s.workflow_override_name === fileName) {
                    s.workflow_override = '';
                    s.workflow_override_name = '';
                }
                save();
                updateWorkflowStatus();
                toast('success', `Workflow saved to ${fileName}.`);
                return true;
            } catch (e) {
                toast('error', `Workflow not saved: ${e.message || e}`);
                return false;
            } finally {
                saving = false;
                popup.dlg.inert = false;
            }
        },
    });
    queueMicrotask(() => {
        const root = document.getElementById('stvg_workflow_editor');
        const ta = document.getElementById('stvg_workflow_text');
        const customHost = document.getElementById('stvg_custom_placeholders');
        if (!root || !ta) return;
        const refreshStatus = () => updateEditorPlaceholderStatuses(root, workflowDraft || '');

        const insertToken = token => {
            if (!token) return;
            const start = ta.selectionStart ?? ta.value.length;
            const end = ta.selectionEnd ?? ta.value.length;
            ta.setRangeText(token, start, end, 'end');
            workflowDraft = ta.value;
            ta.focus();
            refreshStatus();
        };

        const wireCustomRows = () => {
            root.querySelectorAll('[data-custom-name]').forEach(input => {
                if (input.dataset.stvgBound) return;
                input.dataset.stvgBound = '1';
                input.addEventListener('change', () => {
                    const oldToken = input.dataset.customName;
                    if (!oldToken) return;
                    const bare = String(input.value || '').trim().replace(/^%+|%+$/g, '');
                    if (!bare) { input.value = oldToken.replace(/^%|%$/g, ''); return; }
                    const newToken = `%${bare}%`;
                    if (newToken === oldToken) return;
                    const value = customDraft[oldToken] ?? '';
                    delete customDraft[oldToken];
                    customDraft[newToken] = value;
                    const row = input.closest('.stvg-custom-placeholder-row');
                    if (row) {
                        row.dataset.customPlaceholder = newToken;
                        const code = row.querySelector('code');
                        if (code) code.textContent = `"${newToken}"`;
                        const valueInput = row.querySelector('[data-custom-value]');
                        if (valueInput) valueInput.dataset.customValue = newToken;
                        const remove = row.querySelector('[data-remove-custom]');
                        if (remove) remove.dataset.removeCustom = newToken;
                    }
                    input.dataset.customName = newToken;
                    refreshStatus();
                });
            });
            root.querySelectorAll('[data-custom-value]').forEach(input => {
                if (input.dataset.stvgBound) return;
                input.dataset.stvgBound = '1';
                input.addEventListener('input', () => {
                    const token = input.dataset.customValue;
                    if (!token) return;
                    customDraft[token] = input.value;
                });
            });
            root.querySelectorAll('[data-remove-custom]').forEach(btn => {
                if (btn.dataset.stvgBound) return;
                btn.dataset.stvgBound = '1';
                btn.addEventListener('click', e => {
                    e.stopPropagation();
                    const token = btn.dataset.removeCustom;
                    if (!token) return;
                    delete customDraft[token];
                    btn.closest('.stvg-custom-placeholder-row')?.remove();
                    refreshStatus();
                });
            });
            root.querySelectorAll('[data-custom-placeholder] .stvg-custom-placeholder-heading').forEach(row => {
                if (row.dataset.stvgBound) return;
                row.dataset.stvgBound = '1';
                row.addEventListener('click', () => insertToken(row.closest('[data-custom-placeholder]')?.dataset.customPlaceholder));
            });
        };

        document.getElementById('stvg_add_custom_placeholder')?.addEventListener('click', () => {
            let base = 'custom';
            let n = 1;
            while (customDraft[`%${base}${n}%`] !== undefined) n++;
            const token = `%${base}${n}%`;
            customDraft[token] = '';
            const row = document.createElement('div');
            row.className = 'stvg-custom-placeholder-row';
            row.dataset.customPlaceholder = token;
            row.innerHTML = `<div class="stvg-editor-placeholder stvg-custom-placeholder-heading"><span class="stvg-ph-status missing">❌</span><code>"${esc(token)}"</code></div><input class="text_pole stvg-custom-ph-name" value="${base}${n}" data-custom-name="${esc(token)}"><input class="text_pole stvg-custom-ph-value" value="" data-custom-value="${esc(token)}"><button type="button" class="menu_button stvg-custom-remove" data-remove-custom="${esc(token)}" title="Remove custom placeholder"><i class="fa-solid fa-trash"></i></button>`;
            customHost?.appendChild(row);
            wireCustomRows();
            refreshStatus();
        });

        root.querySelectorAll('[data-placeholder-row]').forEach(row => row.addEventListener('click', () => insertToken(row.dataset.placeholderRow)));
        ta.addEventListener('input', () => { workflowDraft = ta.value; refreshStatus(); });
        wireCustomRows();
        refreshStatus();
    });

    await p.show();
}

async function generateComfy({prompt, firstFrameUrl='', charRefUrl='', seedOverride=null}) {
    const s = settings();
    if (!s.comfy_url) throw new Error('ComfyUI URL is not configured.');
    let workflow = await getActiveWorkflowText();

    const needsFirstFrame = workflow.includes('%first_frame_base64%') || workflow.includes('%first_frame_url%');
    const needsCharRef = workflow.includes('%char_ref_base64%') || workflow.includes('%char_ref_url%');
    if (needsFirstFrame && !firstFrameUrl) {
        throw new Error('The selected ComfyUI workflow requires a first-frame image. Choose “Last image in chat” or “Select image from chat…” before generating.');
    }
    if (needsCharRef && !charRefUrl) {
        throw new Error('The selected ComfyUI workflow requires a character reference image. Enable “Use character portrait” before generating, or remove the character-reference placeholder from the workflow.');
    }

    const seed = seedOverride !== null && seedOverride !== undefined ? Number(seedOverride) : (Number(s.seed) >= 0 ? Number(s.seed) : Math.round(Math.random()*Number.MAX_SAFE_INTEGER));
    const firstB64 = workflow.includes('%first_frame_base64%') ? await imageUrlToBase64(firstFrameUrl, 'first-frame image') : '';
    const charB64 = workflow.includes('%char_ref_base64%') ? await imageUrlToBase64(charRefUrl, 'character reference image') : '';
    const vals = {
        prompt: `${s.prefix ? s.prefix.trim()+', ' : ''}${prompt}`,
        negative_prompt: s.negative || '', seed, width:Number(s.width), height:Number(s.height),
        steps:Number(s.steps), cfg:Number(s.cfg), duration:Number(s.duration), fps:Number(s.fps), megapixels:Number(s.megapixels),
        enhancer:String(s.enhancer_model || ''),
        video_model:String(s.video_model || ''), clip_model:String(s.clip_model || ''),
        first_frame_url:firstFrameUrl || '', first_frame_base64:firstB64,
        char_ref_url:charRefUrl || '', char_ref_base64:charB64,
    };
    for (const [k,v] of Object.entries(vals)) workflow = replaceJsonPlaceholder(workflow,k,v);
    for (const [token,raw] of Object.entries(s.custom_placeholders || {})) {
        const key = String(token).replace(/^%|%$/g, '');
        workflow = replaceJsonPlaceholder(workflow, key, parseCustomPlaceholderValue(raw));
    }
    const unresolved = [...workflow.matchAll(/%([a-zA-Z0-9_]+)%/g)].map(m=>m[1]);
    if (unresolved.length) console.warn('[STVG] unresolved workflow placeholders:', [...new Set(unresolved)]);
    const payload = { url:s.comfy_url, prompt: JSON.stringify({prompt:JSON.parse(workflow)}) };
    const r = await fetch('/api/sd/comfy/generate', {method:'POST',headers:headers(),body:JSON.stringify(payload)});
    if (!r.ok) throw new Error(await r.text());
    return await r.json();
}

async function saveGeneratedVideoFile(data, format='mp4') {
    const c = ctx();
    let url = '';
    if (typeof c.saveBase64AsFile === 'function') {
        url = await c.saveBase64AsFile(data, c.name2 || 'video', '', format);
    } else {
        const { saveBase64AsFile } = await import('/scripts/utils.js');
        url = await saveBase64AsFile(data, c.name2 || 'video', `video_${Date.now()}`, format);
    }
    if (!url) throw new Error('SillyTavern could not save the generated video file.');
    return url;
}

async function saveGeneratedMedia(data, format, prompt, generationMeta={}, origin=chatIdentity()) {
    assertChat(origin);
    const c = ctx();
    const url = await saveGeneratedVideoFile(data, format);
    assertChat(origin);
    const name = c.groupId ? 'System' : (c.name2 || 'Video');
    const message = {
        name,
        is_user:false,
        // Keep generated videos visible in chat while excluding them from the main LLM prompt by default.
        // SillyTavern renders excluded/system media messages with the ghost indicator, matching Image Generation.
        is_system:true,
        send_date:Date.now(),
        mes:`[${name} sends a video generated from: ${prompt}]`,
        extra:{
            media:[{url,type:'video',title:prompt,source:'stvg-video'}],
            media_display:'gallery',media_index:0,inline_image:false,
            stvg_video:true,
            stvg_video_generation:{
                prompt,
                firstFrameUrl:generationMeta.firstFrameUrl || '',
                charRefUrl:generationMeta.charRefUrl || '',
            },
        },
    };
    c.chat.push(message);
    const id=c.chat.length-1;
    const ev = c.eventTypes || c.event_types || {};
    if (c.eventSource && ev.MESSAGE_RECEIVED) await c.eventSource.emit(ev.MESSAGE_RECEIVED,id,'extension');
    message.is_system = true;
    if (typeof c.addOneMessage === 'function') c.addOneMessage(message);
    if (c.eventSource && ev.CHARACTER_MESSAGE_RENDERED) await c.eventSource.emit(ev.CHARACTER_MESSAGE_RENDERED,id,'extension');
    await c.saveChat?.();
    return url;
}

function getMessageIdFromElement(messageEl) {
    if (!messageEl) return -1;
    const raw = messageEl.getAttribute('mesid') ?? messageEl.dataset?.mesid ?? messageEl.dataset?.messageId ?? '';
    const id = Number(raw);
    return Number.isInteger(id) ? id : -1;
}

function updateRenderedVideoSwipe(messageId, message) {
    const media = Array.isArray(message?.extra?.media) ? message.extra.media : [];
    if (!media.length) return;
    const index = Math.max(0, Math.min(Number(message.extra.media_index) || 0, media.length - 1));
    const active = media[index];
    const messageEl = document.querySelector(`.mes[mesid="${messageId}"]`) || document.querySelector(`.mes[data-mesid="${messageId}"]`) || document.querySelector(`.mes[data-message-id="${messageId}"]`);
    if (!messageEl || !active?.url) return;

    messageEl.querySelectorAll('.mes_media_container').forEach(el => el.setAttribute('data-index', String(index)));
    messageEl.querySelectorAll('video').forEach(video => {
        video.pause?.();
        const source = video.querySelector('source');
        if (source) source.src = active.url;
        else video.src = active.url;
        video.title = active.title || '';
        video.load?.();
    });
    messageEl.querySelectorAll('.mes_img_swipe_counter').forEach(el => { el.textContent = `${index + 1}/${media.length}`; });
}

async function rerollVideoSwipe(messageId, message) {
    if (generationBusy || activeVideoPromptGeneration) { toast('warning', 'A video generation is already running.'); return; }
    generationBusy = true;
    videoPromptAbortRequested = false;
    const origin = chatIdentity();
    try {
    const meta = message?.extra?.stvg_video_generation;
    if (!meta?.prompt) throw new Error('This video does not contain saved video-generation metadata.');

    // The right arrow at the newest video means "make another one".
    // Give the user the same review/edit surface as the initial generation so
    // prompt and image inputs can be changed before ComfyUI is queued.
    const opts = await askInputs(
        meta.prompt,
        'reroll',
        '',
        meta.firstFrameUrl || '',
        meta.charRefUrl || '',
        false,
    );
    if (!opts?.prompt) return;

    assertChat(origin);
    const status = showGenerationStatus('Generating another video with ComfyUI…');
    try {
        const randomSeed = Math.round(Math.random() * Number.MAX_SAFE_INTEGER);
        const out = await generateComfy({
            prompt:opts.prompt,
            firstFrameUrl:opts.firstFrameUrl || '',
            charRefUrl:opts.charRefUrl || '',
            seedOverride:randomSeed,
        });
        if (!out?.data) throw new Error('ComfyUI returned no media data.');
        assertChat(origin);
        const url = await saveGeneratedVideoFile(out.data, out.format || 'mp4');
        assertChat(origin);
        if (ctx().chat?.[messageId] !== message) throw new Error('The original video message no longer exists.');
        message.is_system = true;
        document.querySelector(`.mes[mesid="${messageId}"]`)?.setAttribute('is_system', 'true');
        message.extra.media ??= [];
        message.extra.media.push({url,type:'video',title:opts.prompt,source:'stvg-video'});
        message.extra.media_index = message.extra.media.length - 1;

        // Future "new video" swipes start from the most recently accepted inputs.
        message.extra.stvg_video_generation = {
            ...meta,
            prompt:opts.prompt,
            firstFrameUrl:opts.firstFrameUrl || '',
            charRefUrl:opts.charRefUrl || '',
        };

        await ctx().saveChat?.();
        updateRenderedVideoSwipe(messageId, message);
        toast('success', 'New video generated.');
    } finally {
        clearGenerationStatus(status);
    }
    } finally { generationBusy = false; }
}

let videoSwipeHandlerInstalled = false;
function installVideoSwipeHandler() {
    if (videoSwipeHandlerInstalled) return;
    videoSwipeHandlerInstalled = true;
    document.addEventListener('click', async event => {
        if (!(event.target instanceof Element)) return;
        const right = event.target.closest('.mes_img_swipe_right');
        const left = event.target.closest('.mes_img_swipe_left');
        if (!right && !left) return;
        const messageEl = event.target.closest('.mes');
        const messageId = getMessageIdFromElement(messageEl);
        if (messageId < 0) return;
        const c = ctx();
        const message = c.chat?.[messageId];
        if (!message?.extra?.stvg_video) return;

        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();

        const media = Array.isArray(message.extra.media) ? message.extra.media : [];
        if (!media.length) return;
        let index = Math.max(0, Math.min(Number(message.extra.media_index) || 0, media.length - 1));
        try {
            if (left) {
                if (index > 0) index--;
                message.extra.media_index = index;
                await c.saveChat?.();
                updateRenderedVideoSwipe(messageId, message);
                return;
            }
            if (index < media.length - 1) {
                message.extra.media_index = index + 1;
                await c.saveChat?.();
                updateRenderedVideoSwipe(messageId, message);
                return;
            }
            await rerollVideoSwipe(messageId, message);
        } catch (e) {
            console.error('[STVG] video swipe failed', e);
            toast('error', `Video reroll failed: ${e.message || e}`);
        }
    }, true);
}




async function askPromptSourceInputs(mode='free') {
    const s = settings();
    const c = ctx();
    const currentLastImageUrl = lastChatImage()?.url || '';
    let picked = currentLastImageUrl;
    let firstMode = picked ? 'last' : 'none';
    let charRef = s.use_char_ref ? characterImageUrl() : '';
    let useCharRef = Boolean(charRef);
    let selectedDuration = Number(s.duration);
    let selectedMegapixels = Number(s.megapixels);
    let includeFirstFrameWithRequest = true;
    let additionalInstructions = '';

    if (!(c.Popup && c.POPUP_TYPE)) {
        return { firstFrameUrl: picked, charRefUrl: charRef, duration: Number(s.duration), megapixels: Number(s.megapixels), includeFirstFrameWithRequest: Boolean(picked), additionalInstructions };
    }

    const modeLabels = {
        you: 'Yourself',
        face: 'Your Face',
        me: 'Me',
        scene: 'The Whole Story',
        last: 'The Last Message',
    };

    const html = `<div id="stvg_prompt_source_dialog" class="stvg-generation-dialog">
      <div class="stvg-generation-title">Prepare Video Prompt${modeLabels[mode] ? `: ${esc(modeLabels[mode])}` : ''}</div>
      <div class="stvg-note">Optionally guide the LLM with extra instructions, choose the first frame, and decide whether to include that image in the LLM request.</div>
      <div class="stvg-generation-grid">
        <section class="stvg-generation-main">
          <div class="stvg-dialog-field-block">
            <label class="stvg-dialog-label">Additional LLM instructions (optional)
              <textarea id="stvg_source_additional_instructions" class="text_pole" rows="4" placeholder="Describe desired action, camera movement, framing, pacing, or details to emphasize."></textarea>
            </label>
            <div class="stvg-note">Adds guidance to the LLM for this video only. Leave blank to use the normal prompt template.</div>
          </div>
          <div class="stvg-dialog-field-block">
            <div class="stvg-dialog-field-title">First frame</div>
            <select id="stvg_source_first_mode" class="text_pole">
              <option value="none" ${firstMode === 'none' ? 'selected' : ''}>None</option>
              <option value="last" ${firstMode === 'last' ? 'selected' : ''}>Last image in chat</option>
              <option value="pick" hidden disabled>Selected chat image</option>
              <option value="choose">Select image from chat…</option>
            </select>
            <img id="stvg_source_first_preview" class="stvg-preview" src="${esc(picked)}">
            <label class="checkbox_label stvg-inline-checkbox">
              <input id="stvg_source_include_image" type="checkbox" checked ${picked ? '' : 'disabled'}>
              <span>Include first frame with LLM request</span>
            </label>
            <div class="stvg-note">Off = text-only prompt generation. The selected first frame is still sent to ComfyUI for video generation.</div>
          </div>
        </section>
        <aside class="stvg-generation-side">
          <div class="stvg-dialog-field-block">
            <div class="stvg-dialog-field-title">Character reference</div>
            <label class="checkbox_label stvg-inline-checkbox"><input id="stvg_source_char_toggle" type="checkbox" ${charRef ? 'checked' : ''}> <span>Use character portrait</span></label>
            <img id="stvg_source_char_preview" class="stvg-preview" src="${esc(charRef)}">
          </div>
          <div class="stvg-dialog-field-block">
            <div class="stvg-dialog-field-title">Duration (seconds)</div>
            <input id="stvg_source_duration" class="text_pole" type="number" min="1" step="1" value="${Number(s.duration)}">
            <div class="stvg-note">Used in the LLM prompt wherever <code>{duration}</code> appears.</div>
          </div>
          <div class="stvg-dialog-field-block">
            <div class="stvg-dialog-field-title">Megapixels</div>
            <input id="stvg_source_megapixels" class="text_pole" type="number" min="0.1" step="0.1" value="${Number(s.megapixels)}">
          </div>
        </aside>
      </div>
    </div>`;

    let picking = false;
    const p = new c.Popup(html, c.POPUP_TYPE.CONFIRM, '', {
        onClosing: popup => {
            if (!accepted(popup.result)) return true;
            if (picking) return false;
            additionalInstructions = p.dlg.querySelector('#stvg_source_additional_instructions')?.value.trim() || '';
            return true;
        },
        okButton: 'Generate prompt',
        cancelButton: 'Cancel',
        wide: true,
    });

    queueMicrotask(() => {
        const firstSel = document.querySelector('#stvg_source_first_mode');
        const firstPrev = document.querySelector('#stvg_source_first_preview');
        const charToggle = document.querySelector('#stvg_source_char_toggle');
        const charPrev = document.querySelector('#stvg_source_char_preview');
        const durationEl = document.querySelector('#stvg_source_duration');
        const megapixelsEl = document.querySelector('#stvg_source_megapixels');
        const includeImageToggle = document.querySelector('#stvg_source_include_image');
        includeImageToggle?.addEventListener('change', () => { includeFirstFrameWithRequest = includeImageToggle.checked; });

        const refreshPreviews = () => {
            if (includeImageToggle) includeImageToggle.disabled = !picked;
            if (firstPrev) {
                firstPrev.src = picked || '';
                firstPrev.style.display = picked ? 'block' : 'none';
            }
            const currentChar = charToggle?.checked ? characterImageUrl() : '';
            if (charPrev) {
                charPrev.src = currentChar || '';
                charPrev.style.display = currentChar ? 'block' : 'none';
            }
        };

        const choose = async () => {
            if (picking) return;
            picking = true;
            firstSel.disabled = true;
            try {
                const x = await chooseChatImage();
                if (x) { picked = x.url; firstMode = 'pick'; }
            } finally {
                picking = false;
                firstSel.disabled = false;
                firstSel.value = firstMode;
                refreshPreviews();
            }
        };
        firstSel?.addEventListener('change', async () => {
            if (firstSel.value === 'none') { picked = ''; firstMode = 'none'; }
            else if (firstSel.value === 'last') { picked = currentLastImageUrl; firstMode = picked ? 'last' : 'none'; }
            else if (firstSel.value === 'choose') { await choose(); return; }
            firstSel.value = firstMode;
            refreshPreviews();
        });

        charToggle?.addEventListener('change', () => {
            useCharRef = Boolean(charToggle.checked);
            refreshPreviews();
        });

        durationEl?.addEventListener('input', () => {
            const value = Number(durationEl.value);
            if (Number.isFinite(value) && value >= 1) selectedDuration = value;
        });
        durationEl?.addEventListener('change', () => {
            const value = Math.max(1, Number(durationEl.value) || Number(s.duration));
            selectedDuration = value;
            durationEl.value = String(value);
        });

        megapixelsEl?.addEventListener('input', () => {
            const value = Number(megapixelsEl.value);
            if (Number.isFinite(value) && value >= 0.1) selectedMegapixels = value;
        });
        megapixelsEl?.addEventListener('change', () => {
            const value = Math.max(0.1, Number(megapixelsEl.value) || Number(s.megapixels));
            selectedMegapixels = value;
            megapixelsEl.value = String(value);
        });

        refreshPreviews();
    });

    const ok = await p.show();
    if (!accepted(ok)) return null;

    // The popup DOM is removed by Popup.show() before this point, so return the
    // live values captured while the controls existed instead of querying dead DOM.
    selectedDuration = Math.max(1, Number(selectedDuration) || Number(s.duration));
    selectedMegapixels = Math.max(0.1, Number(selectedMegapixels) || Number(s.megapixels));

    return {
        firstFrameUrl: picked,
        charRefUrl: useCharRef ? characterImageUrl() : '',
        duration: selectedDuration,
        megapixels: selectedMegapixels,
        includeFirstFrameWithRequest: Boolean(picked) && includeFirstFrameWithRequest,
        additionalInstructions,
    };
}


async function runGeneration(mode='free', custom='') {
    if (generationBusy || activeVideoPromptGeneration) { toast('warning', 'A video generation is already running.'); return; }
    generationBusy = true;
    videoPromptAbortRequested = false;
    const origin = chatIdentity();
    const button=document.querySelector('#stvg_gen');
    let statusToast = null;
    try {
        button?.classList.add('stvg-busy');

        const usesLlmPrompt = !['free', 'raw_last'].includes(mode);
        let initialFirstFrameUrl = lastChatImage()?.url || '';
        let initialCharRefUrl = settings().use_char_ref ? characterImageUrl() : '';
        let includeFirstFrameWithRequest = false;
        let additionalInstructions = '';

        // For LLM-generated prompts, select the visual inputs BEFORE invoking the
        // LLM so the very first prompt request sees the exact first frame chosen
        // by the user.
        if (usesLlmPrompt) {
            const sourceInputs = await askPromptSourceInputs(mode);
            if (!sourceInputs) return;
            initialFirstFrameUrl = sourceInputs.firstFrameUrl || '';
            initialCharRefUrl = sourceInputs.charRefUrl || '';
            includeFirstFrameWithRequest = Boolean(sourceInputs.includeFirstFrameWithRequest);
            additionalInstructions = sourceInputs.additionalInstructions || '';

            // Apply the selected generation values before promptForMode() so
            // {duration} expansion uses the value chosen in this dialog.
            const s = settings();
            s.duration = Number(sourceInputs.duration);
            s.megapixels = Number(sourceInputs.megapixels);
            save();

            // Keep the settings panel in sync when it is already mounted.
            const durationInput = document.querySelector('#stvg_duration');
            const durationRange = document.querySelector('#stvg_duration_range');
            const megapixelsInput = document.querySelector('#stvg_megapixels');
            if (durationInput) durationInput.value = String(s.duration);
            if (durationRange) durationRange.value = String(s.duration);
            if (megapixelsInput) megapixelsInput.value = String(s.megapixels);

            statusToast = showGenerationStatus('Generating video prompt with an LLM…');
        }

        assertChat(origin);
        const prompt = await promptForMode(mode, custom, initialFirstFrameUrl, includeFirstFrameWithRequest, additionalInstructions);
        assertChat(origin);
        clearGenerationStatus(statusToast);
        statusToast = null;
        if (!prompt) return;

        const opts = await askInputs(
            prompt,
            mode,
            custom,
            initialFirstFrameUrl,
            initialCharRefUrl,
            true,
            includeFirstFrameWithRequest,
            additionalInstructions,
        );
        if (!opts?.prompt) return;

        assertChat(origin);
        statusToast = showGenerationStatus('Generating video with ComfyUI…');
        const out=await generateComfy({prompt:opts.prompt,firstFrameUrl:opts.firstFrameUrl,charRefUrl:opts.charRefUrl});
        if (!out?.data) throw new Error('ComfyUI returned no media data.');
        assertChat(origin);
        await saveGeneratedMedia(out.data,out.format || 'mp4',opts.prompt,{firstFrameUrl:opts.firstFrameUrl,charRefUrl:opts.charRefUrl}, origin);
        clearGenerationStatus(statusToast);
        statusToast = null;
        toast('success','Video generated.');
    } catch(e) {
        clearGenerationStatus(statusToast);
        if (isAbortLikeError(e)) {
            console.info('[STVG] Video prompt generation stopped by user.');
            toast('info', 'Video prompt generation stopped.');
        } else {
            console.error('[STVG]',e);
            toast('error',`Video generation failed: ${e.message || e}`);
        }
    } finally {
        generationBusy = false;
        button?.classList.remove('stvg-busy');
    }
}

async function askInputs(prompt, mode='free', custom='', initialFirstFrameUrl='', initialCharRefUrl=null, regeneratePromptOnFirstFrameChange=true, includeFirstFrameWithRequest=false, additionalInstructions='') {
    const s=settings();
    let first=initialFirstFrameUrl || '';
    let charRef=initialCharRefUrl !== null ? initialCharRefUrl : (s.use_char_ref ? characterImageUrl() : '');
    const currentLastImageUrl = lastChatImage()?.url || '';
    let firstMode = !first ? 'none' : (first === currentLastImageUrl ? 'last' : 'pick');
    const modeLabels = {
        you: 'Yourself',
        face: 'Your Face',
        me: 'Me',
        scene: 'The Whole Story',
        last: 'The Last Message',
        raw_last: 'Raw Last Message',
        free: 'Custom Prompt',
        reroll: 'New Video',
    };
    const lineCount = String(prompt || '').split(/\r?\n/).length;
    const suggestedRows = Math.max(6, Math.min(14, lineCount + Math.ceil(String(prompt || '').length / 110)));
    const showPromptEditor = !!s.edit_prompt;
    const html=`<div id="stvg_generation_dialog" class="stvg-generation-dialog">
      <div class="stvg-generation-title">Generate Video${modeLabels[mode] ? `: ${esc(modeLabels[mode])}` : ''}</div>
      <div class="stvg-generation-grid">
        <section class="stvg-generation-main">
          <label class="stvg-dialog-label">Video prompt
            <textarea id="stvg_d_prompt" class="text_pole stvg-dialog-prompt" rows="${suggestedRows}" ${showPromptEditor ? '' : 'readonly'}>${esc(prompt)}</textarea>
          </label>
          <div class="stvg-note">${showPromptEditor ? 'Review or edit the final video prompt before sending it to ComfyUI.' : 'Prompt editing is disabled in settings.'}${!['free','raw_last','reroll'].includes(mode) ? (includeFirstFrameWithRequest ? ' Changing the first frame regenerates the LLM prompt.' : ' The first frame is not being sent to the LLM.') : ''}</div>
        </section>
        <aside class="stvg-generation-side">
          <div class="stvg-dialog-field-block">
            <div class="stvg-dialog-field-title">First frame</div>
            <select id="stvg_first_mode" class="text_pole">
              <option value="none" ${firstMode === 'none' ? 'selected' : ''}>None</option>
              <option value="last" ${firstMode === 'last' ? 'selected' : ''}>Last image in chat</option>
              <option value="pick" hidden disabled ${firstMode === 'pick' ? 'selected' : ''}>Selected chat image</option>
              <option value="choose">Select image from chat…</option>
            </select>
            <img id="stvg_first_preview" class="stvg-preview" src="${esc(first)}">
          </div>
          <div class="stvg-dialog-field-block">
            <div class="stvg-dialog-field-title">Character reference</div>
            <label class="checkbox_label stvg-inline-checkbox"><input id="stvg_char_toggle" type="checkbox" ${charRef?'checked':''}> <span>Use character portrait</span></label>
            <img id="stvg_char_preview" class="stvg-preview" src="${esc(charRef)}">
          </div>
        </aside>
      </div>
    </div>`;
    const c=ctx();
    if (!(c.Popup && c.POPUP_TYPE)) return {prompt,firstFrameUrl:first,charRefUrl:charRef};
    let picked = first;
    let pending = false;
    let closed = false;
    let result = null;
    const portrait = charRef || characterImageUrl();
    const p = new c.Popup(html, c.POPUP_TYPE.CONFIRM, '', {
        okButton:'Generate video', cancelButton:'Cancel', wide:true, large:true, wider:true,
        onClosing: popup => {
            if (!accepted(popup.result)) { closed = true; if (pending) stopVideoPromptGeneration(); return true; }
            if (pending) { toast('warning', 'Wait for first-frame prompt regeneration to finish.'); return false; }
            const text = p.dlg.querySelector('#stvg_d_prompt').value.trim();
            if (!text) { toast('warning', 'Enter a video prompt.'); return false; }
            result = {prompt: text, firstFrameUrl: picked, charRefUrl: p.dlg.querySelector('#stvg_char_toggle').checked ? portrait : ''};
            closed = true;
            return true;
        },
    });
    const root = p.dlg;
    const promptEl = root.querySelector('#stvg_d_prompt');
    const firstSel = root.querySelector('#stvg_first_mode');
    const firstPrev = root.querySelector('#stvg_first_preview');
    const charToggle = root.querySelector('#stvg_char_toggle');
    const charPrev = root.querySelector('#stvg_char_preview');
    const refresh = () => {
        firstSel.value = firstMode;
        firstPrev.src = picked || ''; firstPrev.style.display = picked ? 'block' : 'none';
        charPrev.src = charToggle.checked ? portrait : ''; charPrev.style.display = charToggle.checked && portrait ? 'block' : 'none';
    };
    const resize = () => {
        if (!showPromptEditor) return;
        promptEl.style.height = 'auto';
        promptEl.style.height = `${Math.max(180, Math.min(window.innerHeight * 0.52, 520, promptEl.scrollHeight + 2))}px`;
    };
    const changeFrame = async (modeValue) => {
        if (pending || closed) return;
        const previous = {picked, firstMode, prompt: promptEl.value};
        pending = true;
        firstSel.disabled = charToggle.disabled = true;
        promptEl.readOnly = true;
        p.okButton?.setAttribute('aria-disabled', 'true');
        if (p.okButton) p.okButton.style.pointerEvents = 'none';
        let status;
        try {
            if (modeValue === 'pick') {
                const x = await chooseChatImage();
                if (!x || closed) return;
                picked = x.url;
            } else picked = modeValue === 'last' ? currentLastImageUrl : '';
            firstMode = picked ? modeValue : 'none';
            refresh();
            if (shouldRegenerateForFrame(mode, previous.picked, picked, regeneratePromptOnFirstFrameChange, includeFirstFrameWithRequest)) {
                status = showGenerationStatus('Regenerating video prompt from the selected first frame…');
                const regenerated = await promptForMode(mode, custom, picked, includeFirstFrameWithRequest && Boolean(picked), additionalInstructions);
                if (!regenerated) throw new Error('The LLM returned an empty prompt.');
                if (!closed) promptEl.value = regenerated;
            }
        } catch (e) {
            // Restore the entire previous image/prompt pair, never a mismatched pair.
            picked = previous.picked; firstMode = previous.firstMode; promptEl.value = previous.prompt;
            if (!closed && !isAbortLikeError(e)) toast('error', `Could not change first frame: ${e.message || e}`);
        } finally {
            pending = false;
            clearGenerationStatus(status);
            if (!closed) {
                firstSel.disabled = charToggle.disabled = false;
                promptEl.readOnly = !showPromptEditor;
                p.okButton?.removeAttribute('aria-disabled');
                if (p.okButton) p.okButton.style.pointerEvents = '';
                refresh(); resize();
            }
        }
    };
    firstSel.addEventListener('change', () => changeFrame(firstSel.value === 'choose' ? 'pick' : firstSel.value));
    charToggle.addEventListener('change', refresh);
    promptEl.addEventListener('input', resize);
    refresh();
    queueMicrotask(resize);
    return accepted(await p.show()) ? result : null;

}


async function showVideoGenerationHelp() {
    const c = ctx();
    const html = `
      <div class="stvg-info-dialog">
        <h3>Video Generation</h3>
        <p>Generate videos from the current SillyTavern chat using your selected ComfyUI workflow.</p>
        <h4>Generation modes</h4>
        <ul>
          <li><b>Yourself</b> — builds a video prompt around the current character.</li>
          <li><b>Your Face</b> — close-up character-focused video prompt.</li>
          <li><b>Me</b> — builds a video prompt around the current user persona.</li>
          <li><b>The Whole Story</b> — creates a video prompt from the current scene/story context.</li>
          <li><b>The Last Message</b> — converts the last message into a video prompt.</li>
          <li><b>Raw Last Message</b> — sends the last message text directly as the video prompt.</li>
          <li><b>Custom Prompt</b> — lets you enter a prompt manually.</li>
        </ul>
        <h4>Image inputs</h4>
        <p>Before generation you can use the last image in chat, select another chat image as the first frame, and optionally use the character portrait as a reference image.</p>
        <h4>Prompt templates</h4>
        <p>The <b>Video Prompt Templates</b> drawer contains the LLM instructions for each generation mode. Use <code>{duration}</code> in those instructions to insert the selected duration in seconds. The first prompt preparation dialog also accepts optional additional LLM instructions for the current video, including first-frame prompt regeneration, without modifying saved templates.</p>
        <h4>ComfyUI workflow placeholders</h4>
        <p>Edit the selected workflow to place tokens such as <code>%prompt%</code>, <code>%duration%</code>, <code>%first_frame_base64%</code>, and <code>%char_ref_base64%</code> where your workflow expects them.</p>
        <p>You can also use the slash command <code>/video</code> or <code>/vid</code>.</p>
      </div>`;
    if (c.Popup && c.POPUP_TYPE) {
        const p = new c.Popup(html, c.POPUP_TYPE.DISPLAY, '', { wide:true, large:true, okButton:'Close' });
        await p.show();
        return;
    }
    if (typeof c.callGenericPopup === 'function' && c.POPUP_TYPE) {
        await c.callGenericPopup(html, c.POPUP_TYPE.DISPLAY, '', { wide:true, large:true, okButton:'Close' });
        return;
    }
    alert('Video Generation: generate videos from chat context with ComfyUI. Configure templates and workflow placeholders in the extension settings.');
}

function addWand() {
    if (document.querySelector('#stvg_gen')) return;

    // SillyTavern's #sd_wand_container is an .extension_container with
    // `display: contents`; it intentionally has no layout box. Do NOT clone it
    // or use it as a Popper reference. Mirror Image Generation by inserting an
    // actual list-group-item button into that container and anchor Popper to the
    // button itself.
    const nativeContainer = document.querySelector('#sd_wand_container');
    const nativeImageButton = document.querySelector('#sd_gen');
    const extensionsMenu = document.querySelector('#extensionsMenu');

    const action = document.createElement('div');
    action.id = 'stvg_gen';
    action.className = 'list-group-item flex-container flexGap5 interactable';
    action.title = 'Generate Video';
    action.innerHTML = '<div class="fa-solid fa-video extensionsMenuExtensionButton" title="Generate Video"></div><span>Generate Video</span>';

    if (nativeImageButton?.parentElement) {
        // Put Video immediately after Image inside the exact same native wand
        // container. This preserves SillyTavern's ordering, sizing and theme.
        nativeImageButton.insertAdjacentElement('afterend', action);
    } else if (nativeContainer) {
        nativeContainer.appendChild(action);
    } else if (extensionsMenu) {
        extensionsMenu.appendChild(action);
    } else {
        console.warn('[STVG] Extensions menu not ready; Generate Video button was not added.');
        return;
    }

    const dd = document.createElement('div');
    dd.id = 'stvg_dropdown';
    dd.style.display = 'none';
    dd.innerHTML = `<ul class="list-group">
        <span>Generate video:</span>
        ${[['you','Yourself'],['face','Your Face'],['me','Me'],['scene','The Whole Story'],['last','The Last Message'],['raw_last','Raw Last Message'],['free','Custom Prompt…']].map(([m,t])=>`<li class="list-group-item" data-mode="${m}">${t}</li>`).join('')}
    </ul>`;
    document.body.appendChild(dd);

    // Use the same Popper positioning as Image Generation, but intercept the
    // Generate Video trigger itself so SillyTavern's parent Extensions-menu
    // click handler does not close the main menu on the same click.
    const dropdown = globalThis.jQuery ? globalThis.jQuery(dd) : null;
    const popper = Popper.createPopper(action, dd, {
        placement: 'top',
    });

    const hideVideoDropdown = () => {
        if (dropdown) dropdown.hide();
        else dd.style.display = 'none';
    };

    const showVideoDropdown = async () => {
        // Match the visible width of SillyTavern's main Extensions menu each
        // time we open. Themes/layout can change this dynamically, so do not
        // hard-code a submenu width.
        const menu = document.querySelector('#extensionsMenu');
        const menuWidth = menu?.getBoundingClientRect?.().width || 0;
        if (menuWidth > 0) dd.style.width = `${menuWidth}px`;
        else dd.style.removeProperty('width');

        if (dropdown) dropdown.show();
        else dd.style.display = 'block';
        await popper.update();
    };

    const isDropdownVisible = () => dropdown ? dropdown.is(':visible') : getComputedStyle(dd).display !== 'none';

    action.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();

        if (isDropdownVisible()) {
            hideVideoDropdown();
            return;
        }

        // Close Image Generation's sibling submenu without closing the parent
        // Extensions menu.
        const sdDropdown = document.querySelector('#sd_dropdown');
        if (sdDropdown instanceof HTMLElement) sdDropdown.style.display = 'none';

        await showVideoDropdown();
    });

    // Clicking anywhere outside the Video trigger/submenu closes only the Video
    // submenu. The parent Extensions menu remains under SillyTavern's control.
    document.addEventListener('click', (e) => {
        const target = e.target instanceof Element ? e.target : null;
        if (!target) return;
        if (target === action || action.contains(target) || target === dd || dd.contains(target)) return;
        hideVideoDropdown();
    });

    dd.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const item = e.target.closest('[data-mode]');
        if (!item) return;
        hideVideoDropdown();
        closeSillyTavernMenus();
        const mode = item.dataset.mode;
        if (mode === 'free') {
            const v = window.prompt('Video prompt:', '');
            if (v) await runGeneration('free', v);
        } else {
            await runGeneration(mode);
        }
    });
}

function bindSettings() {
    const s = settings();
    const map = {
        stvg_comfy_url: 'comfy_url',
        stvg_workflow: 'workflow',
        stvg_duration: 'duration',
        stvg_width: 'width',
        stvg_height: 'height',
        stvg_fps: 'fps',
        stvg_megapixels: 'megapixels',
        stvg_steps: 'steps',
        stvg_cfg: 'cfg',
        stvg_seed: 'seed',
        stvg_prefix: 'prefix',
        stvg_negative: 'negative',
        stvg_enhancer_model: 'enhancer_model',
        stvg_video_model: 'video_model',
        stvg_clip_model: 'clip_model',
    };

    for (const [id, key] of Object.entries(map)) {
        const el = document.getElementById(id);
        if (!el) continue;
        el.value = s[key] ?? '';
        el.addEventListener('change', () => {
            s[key] = el.type === 'number' ? Number(el.value) : el.value;
            save();
            if (key === 'workflow') {
                updateWorkflowStatus();
                    }
        });
        if (el.tagName === 'TEXTAREA' || el.type === 'text') {
            el.addEventListener('input', () => {
                s[key] = el.value;
                save();
            });
        }
    }

    for (const [rangeId, inputId, key] of [
        ['stvg_steps_range','stvg_steps','steps'],
        ['stvg_cfg_range','stvg_cfg','cfg'],
        ['stvg_width_range','stvg_width','width'],
        ['stvg_height_range','stvg_height','height'],
        ['stvg_duration_range','stvg_duration','duration'],
        ['stvg_fps_range','stvg_fps','fps'],
    ]) {
        const range = document.getElementById(rangeId);
        const input = document.getElementById(inputId);
        if (!range || !input) continue;
        range.value = s[key];
        const fromRange = () => {
            input.value = range.value;
            s[key] = Number(range.value);
            save();
        };
        const fromInput = () => {
            range.value = input.value;
            s[key] = Number(input.value);
            save();
        };
        range.addEventListener('input', fromRange);
        input.addEventListener('input', fromInput);
    }

    for (const [id, key] of [
        ['stvg_use_char_ref','use_char_ref'],
        ['stvg_edit_prompt','edit_prompt'],
    ]) {
        const el = document.getElementById(id);
        if (!el) continue;
        el.checked = Boolean(s[key]);
        el.addEventListener('change', () => {
            s[key] = el.checked;
            save();
        });
    }

    const promptMap = [
        ['stvg_instr_you', 'you'],
        ['stvg_instr_face', 'face'],
        ['stvg_instr_me', 'me'],
        ['stvg_instr_scene', 'scene'],
        ['stvg_instr_last', 'last'],
    ];
    for (const [id, key] of promptMap) {
        const el = document.getElementById(id);
        if (!el) continue;
        el.value = getModeInstruction(key);
        el.addEventListener('input', () => {
            s.prompt_instructions[key] = el.value;
            save();
        });
    }

    document.querySelectorAll('[data-stvg-reset-instruction]').forEach(btn => btn.addEventListener('click', () => {
        const key = btn.dataset.stvgResetInstruction;
        const el = document.getElementById(`stvg_instr_${key}`);
        if (!key || !el) return;
        s.prompt_instructions[key] = DEFAULT_MODE_PROMPTS[key] ?? '';
        el.value = s.prompt_instructions[key];
        save();
        toast('success', `Reset ${key} prompt instruction.`);
    }));

    document.getElementById('stvg_help')?.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        await showVideoGenerationHelp();
    });
    document.getElementById('stvg_refresh_workflows')?.addEventListener('click', loadWorkflows);
    document.getElementById('stvg_edit_workflow')?.addEventListener('click', async () => {
        if (workflowEditorOpen) return;
        workflowEditorOpen = true;
        try {
            await openWorkflowEditor();
        } catch (e) {
            console.error('[STVG] workflow editor failed', e);
            toast('error', `Workflow editor failed: ${e.message || e}`);
        } finally {
            workflowEditorOpen = false;
        }
    });
    document.getElementById('stvg_clear_workflow_override')?.addEventListener('click', () => {
        if (workflowEditorOpen || s.workflow_override_name !== s.workflow) return;
        s.workflow_override = '';
        s.workflow_override_name = '';
        save();
        updateWorkflowStatus();
        toast('success', 'Workflow override cleared.');
    });
    document.getElementById('stvg_refresh_enhancer_models')?.addEventListener('click', () => refreshComfyModelSelector('enhancer'));
    document.getElementById('stvg_refresh_video_models')?.addEventListener('click', () => refreshComfyModelSelector('video'));
    document.getElementById('stvg_refresh_clip_models')?.addEventListener('click', () => refreshComfyModelSelector('clip'));
    document.getElementById('stvg_ping')?.addEventListener('click', async () => {
        try {
            const r = await fetch('/api/sd/comfy/ping', {
                method: 'POST',
                headers: headers(),
                body: JSON.stringify({ url: settings().comfy_url }),
            });
            if (!r.ok) throw new Error(await r.text());
            toast('success', 'ComfyUI connected.');
            await refreshAllComfyModelSelectors();
        } catch (e) {
            toast('error', `ComfyUI connection failed: ${e.message}`);
        }
    });

    updateWorkflowStatus();
}

function registerSlash() {
    const c=ctx();
    if(!(c.SlashCommandParser&&c.SlashCommand)) return;
    try {
        c.SlashCommandParser.addCommandObject(c.SlashCommand.fromProps({
            name:'video', aliases:['vid'],
            callback:async(named,unnamed)=>{
                let text=Array.isArray(unnamed)?unnamed.join(' '):String(unnamed||'');
                const known=new Set(['you','face','me','scene','last','raw_last','free']);
                let mode=String(named?.mode || '');
                if (!mode) { const first=text.trim().split(/\s+/)[0] || ''; if (known.has(first)) { mode=first; text=text.trim().slice(first.length).trim(); } }
                if (!mode) mode='free';
                await runGeneration(mode,text); return '';
            },
            helpString:'Generate a video. Examples: /video last ; /video scene ; /video a woman walking through neon rain',
            returns:'',
        }));
    } catch(e){ console.warn('[STVG] slash command registration failed',e); }
}

// Use the same persisted flag and DOM attribute as SillyTavern's /hide
// command. Only standalone messages explicitly owned by this extension qualify.
async function repairVideoContext() {
    const c = ctx();
    const chat = c.chat || [];
    const changed = excludeGeneratedVideoMessages(chat);
    for (const id of changed) {
        document.querySelector(`.mes[mesid="${id}"]`)?.setAttribute('is_system', 'true');
    }
    if (changed.length) await c.saveChat?.();
}

let videoContextHooksInstalled = false;
function installVideoContextHooks() {
    if (videoContextHooksInstalled) return;
    const c = ctx();
    const events = c.eventSource;
    const types = c.eventTypes || c.event_types || {};
    if (!events?.on) return;
    videoContextHooksInstalled = true;
    const repair = async () => {
        try { await repairVideoContext(); }
        catch (e) { console.warn('[STVG] Could not persist excluded video messages', e); }
    };
    if (types.CHAT_CHANGED) events.on(types.CHAT_CHANGED, repair);
    if (types.GENERATION_AFTER_COMMANDS) events.on(types.GENERATION_AFTER_COMMANDS, repair);
    else if (types.GENERATION_STARTED) events.on(types.GENERATION_STARTED, repair);
}

async function init() {
    if(document.querySelector('#stvg_settings')) return;
    try {
        const c=ctx();
        let html='';
        const response = await fetch(new URL('./settings.html', import.meta.url));
        if (!response.ok) throw new Error(`Unable to load settings (HTTP ${response.status}).`);
        html = await response.text();
        (document.querySelector('#extensions_settings2') || document.querySelector('#extensions_settings') || document.body).insertAdjacentHTML('beforeend',html);
        const s = settings();
        if (Object.prototype.hasOwnProperty.call(s, 'include_in_prompt')) {
            delete s.include_in_prompt;
            save();
        }
        installVideoContextHooks();
        await repairVideoContext().catch(e => console.warn('[STVG] Could not persist excluded video messages', e));
        bindSettings(); await loadWorkflows(); await refreshAllComfyModelSelectors(); installVideoPromptAbortHooks(); installVideoSwipeHandler(); addWand(); registerSlash();
        console.info('[STVG] Video Generation 0.1.63 loaded');
    } catch(e){ console.error('[STVG] initialization failed',e); }
}

window.STVideoGen_activate = init;
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',()=>setTimeout(init,0)); else setTimeout(init,0);
