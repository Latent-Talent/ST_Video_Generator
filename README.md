# v0.1.63 — Additional LLM instructions for video prompts

- The first Prepare Video Prompt dialog now offers an optional multiline field to guide the LLM for the current video. Guidance supplements the mode template and is retained when a changed first frame triggers prompt regeneration. Blank guidance preserves existing behavior. It is not saved to settings or used for raw/custom prompts or video-only rerolls.

# v0.1.62 — Exclude generated video results from context

- Always mark standalone Video Generator results as hidden from LLM context (`is_system: true`), using SillyTavern's native ghost flag. Remove the inclusion setting. Repair older extension-generated results when their chat opens and before generation; keep their video attachments and saved prompt metadata. Raw Last Message skips excluded messages. Normal chat messages and other extensions' media are unchanged.

# v0.1.61 — Native Chat Completion seed handling

- Remove extension-specific seed overrides; preserve native fixed and random seed behavior for both text and image prompt generation.

# v0.1.60 — Explicit LLM prompt seed randomization

- Send a fresh nonnegative random seed in every matching video prompt Chat Completion request, including regeneration and text-only requests. Keep normal chat and ComfyUI video seeds independent.

# v0.1.57 — merged first-frame options and workflow saving

- Restores **Include first frame with LLM request** from the original v0.1.54–0.1.56 releases. Turning it off produces text-only LLM prompts while preserving the selected frame for ComfyUI; changing the frame in review does not regenerate a text-only prompt.
- Restores the original authoritative `<Picture 1>` continuity guidance verbatim. Keeps the GitHub request-boundary implementation: only the selected frame is sent, prior image parts are removed, and the native Chat Completion seed setting is preserved. A vision-capable Chat Completion connection is required for image prompts; the native inline-image toggle is not required by this path.
- Validates PNG/JPEG/WebP base64 data URLs and the 12 MiB decoded size limit, including existing data URLs. Keeps private image URLs and full prompt content out of extension diagnostics.
- Preserves v0.1.55 shared workflow-file saving and rollback of unsaved placeholder edits, as well as review state, concurrency, and chat identity fixes. Settings HTML loads relative to the installed extension, independent of folder name.

# v0.1.55 — persistent workflow editing

- Edit Workflow → Save now writes the selected workflow JSON file through SillyTavern’s native image-generation workflow API. Both extensions see the same saved file.
- Existing local overrides are retained until explicitly saved to their original workflow or discarded. Cancel leaves workflow and custom-placeholder settings unchanged; invalid JSON and server failures keep the editor open.

# v0.1.54 — request and selection correctness

- Video prompt requests inherit the active SillyTavern Chat Completion connection's seed and sampling settings unchanged. For supported sources, including Custom, SillyTavern omits the seed in random mode (`-1`) and transmits nonnegative fixed seeds as configured. Native LLM API randomizes omitted seeds when sampling is enabled with nonzero temperature. Custom API body overrides behave as they do for ordinary chat. The ComfyUI video seed remains independent.
- The selected first frame is the sole image sent to the LLM (as an OpenAI `image_url` data URL); chat text context is preserved. Selecting None removes history image parts from that request. Vision-capable Chat Completion is required for image-based prompt generation.
- Review captures edited prompts and character reference before popup closure, blocks confirmation during regeneration, and restores the previous prompt/image pair on failure.
- Image picker can be reopened; currently displayed chat image swipes take precedence. Concurrent video jobs are blocked and chat changes are checked before insertion. Workflow overrides apply only to the named workflow.
- Install using **Extensions → Install Extension** with `https://github.com/Latent-Talent/ST_Video_Generator`, or copy the source folder into your extensions directory. Reload SillyTavern after updating.
- Run `node --test tests/*.test.mjs` for request/selection regression tests. Live SillyTavern/ComfyUI testing is still required.

## v0.1.30
- Anchor the Generate Video submenu directly to the Generate Video menu item.
- Match native menu text brightness more closely.

# SillyTavern Video Generation

A SillyTavern UI extension designed to mirror the normal **Generate Image** experience for ComfyUI video workflows.

## v0.1.14 features

- Video-camera wand button with familiar modes:
  - Yourself
  - Your Face
  - Me
  - The Whole Story
  - The Last Message
  - Raw Last Message
  - Custom Prompt
- `/video` and `/vid` command registration when supported by the host build.
- Uses SillyTavern's current LLM generation API to turn story context into a video prompt.
- Uses SillyTavern's existing `/api/sd/comfy/*` proxy. No companion server plugin is required.
- Select **last image in chat** as the first frame.
- Select **any image from the current chat** as the first frame.
- Use the **current character portrait** as a reference image.
- First-frame and character-reference inputs are exposed as both URL and base64 placeholders.
- ComfyUI workflow selection from the same workflow store used by SillyTavern Image Generation.
- Video result is inserted back into chat as a media attachment.

## Installation

This ZIP is a source package. Extract the `SillyTavern-Video-Generation` folder into either:

- `data/<user>/extensions/SillyTavern-Video-Generation/` (recommended on current SillyTavern), or
- `public/scripts/extensions/third-party/SillyTavern-Video-Generation/`

Then reload SillyTavern. For Git-based installation later, put this folder in its own repository and use **Extensions → Install Extension**.

Target: SillyTavern **1.17+**; developed against the current 1.19-era extension API.

## ComfyUI setup

Configure ComfyUI normally in SillyTavern. This extension defaults its ComfyUI URL from Image Generation's ComfyUI configuration when available.

Select an API-format Comfy workflow from Video Generation settings. The workflow may contain these placeholders:

| Placeholder | Meaning |
|---|---|
| `%prompt%` | video prompt |
| `%negative_prompt%` | negative prompt |
| `%seed%` | seed |
| `%width%`, `%height%` | dimensions |
| `%steps%` | sampling steps |
| `%cfg%` | guidance |
| `%duration%` | desired seconds |
| `%fps%` | desired frames/second |
| `%first_frame_url%` | selected chat image URL |
| `%first_frame_base64%` | selected chat image as raw base64 |
| `%char_ref_url%` | current character portrait URL |
| `%char_ref_base64%` | current character portrait as raw base64 |

### Important: image loader node

ComfyUI's native `LoadImage` node expects a filename, not base64. For image-to-video/reference workflows, connect one of the image placeholders to a node that accepts a **URL or base64** image, or adapt your H3 custom node to accept one. The extension deliberately exposes both forms so it is not tied to one custom-node pack.

In workflow JSON, use placeholders as a complete JSON string value, e.g.:

```json
"image": "%first_frame_base64%"
```

The extension replaces the quoted placeholder with valid JSON before the workflow is submitted.

## Usage

Click the video-camera icon near the chat controls and choose a generation mode. Before submission you can:

1. edit the generated video prompt;
2. use no first frame, the last chat image, or pick an image from the chat;
3. enable/disable the current character portrait reference.

Slash command examples:

```text
/video last
/video scene
/video a slow cinematic orbit around a futuristic city at night
```

## Current limitations / next work

This is the first installable build. The major remaining integration item is a bundled H3-ready API workflow/preset, because the exact first-frame/reference loader nodes depend on the H3 node stack you want to target. Other planned improvements:

- Image-Generation-style workflow editor inside the extension.
- First-frame thumbnail state retained per chat/workflow.
- Continue-video mode using the latest generated video / last frame.
- Per-character video prompt prefix.
- More complete media swipe/regenerate handling.
- Progress/cancel controls tied to ComfyUI queue state.
- H3, LTX 2.x and Wan presets.

## Safety / networking

ComfyUI requests are sent through SillyTavern's built-in ComfyUI server proxy. The extension does not open a new arbitrary server endpoint.


## New in v0.1.14

- Added an **Edit workflow** dialog similar to Generate Image.
- Added a persistent **workflow override** so you can edit a selected ComfyUI workflow in-place from SillyTavern.
- Added listed placeholders with click-to-insert support in the editor dialog.
- Added **Clear edited workflow** to return to the selected workflow file.


## New in v0.1.14

- Reworked the settings panel to closely match SillyTavern Generate Image formatting: compact rows, inline workflow actions, paired slider controls, and a collapsible prompt-template section.
- Reworked the ComfyUI workflow editor into a Generate Image-style two-column JSON/editor layout.
- Added live green/red placeholder presence indicators.
- Added custom workflow placeholders with editable values; numeric/boolean/JSON values are typed automatically when injected.


## New in v0.1.23

- Fixed Generate Video alignment in the SillyTavern extensions menu.
- Selecting a Video Generation submenu item now closes the parent SillyTavern menu.
- Added Image Generation-style informational status toasts while the LLM writes the video prompt and while ComfyUI generates the video.


## New in v0.1.23

- Fixed Stop/Escape aborting LLM prompt generation. The extension no longer retries `generateQuietPrompt` after an abort.
- Hooks SillyTavern's native Stop control and Escape key to `stopGeneration()` while a video prompt is being generated.
- User aborts now show a friendly `Video prompt generation stopped` message rather than an error.
- Generate Video now clones the native Generate Image menu row for exact alignment.
- Opening Generate Video closes the parent Extensions menu before showing its submenu.


## New in v0.1.23

- Reworked Generate Video submenu vertical anchoring to use the trigger row offset inside the Extensions menu.
- Submenu bottom is now placed one-half row above the Generate Video trigger, matching the native Image Generation relationship.


## New in v0.1.24

- Video prompt LLM requests now include a unique internal variation key so repeated generations are not identical when the same chat context is used.
- The extension remembers the previous generated prompt per video mode and automatically retries once if the LLM returns exactly the same prompt again.


## New in v0.1.29

- Clicking the right swipe arrow while already on the newest generated video now opens the generation review dialog instead of immediately rerolling.
- The dialog is prefilled with the current video prompt, first-frame image, and character reference.
- Prompt, first-frame selection, and character-reference selection can be changed before generating the next video.
- Swiping right to an already-existing video still navigates immediately without opening the dialog.
- The most recently accepted inputs become the defaults for the following new-video swipe.

## New in v0.1.28

- Removed the artificial variation-key / duplicate-retry workaround from v0.1.24.
- Fixed the root compatibility issue in LLM prompt generation: the extension now detects whether the installed SillyTavern exposes positional `generateQuietPrompt(prompt, false, false)` or the newer object-form API, and calls the correct signature.
- This mirrors the native Image Generation quiet-prompt path on builds that use the positional API.


## New in v0.1.28

- Removed the `generateQuietPrompt.length` compatibility heuristic entirely.
- Video prompt generation now calls SillyTavern core `Generate('quiet', options, false)` directly through `/script.js`, matching the native quiet-generation pipeline used by Image Generation.
- Uses the same quiet options visible in SillyTavern's generation path: `force_name2: true`, `quietToLoud: false`, `skipWIAN: false`, and `quiet_prompt`.
- Added an INFO-level `[STVG] core quiet generation` diagnostic so it appears without enabling Verbose console logs.


## New in v0.1.28

- Sends the selected first-frame image with the LLM quiet-generation request using SillyTavern's native `quietImage` path.
- The default last chat image is included in the initial prompt-generation request.
- If you change the first-frame selection in the generation dialog, LLM-generated modes automatically regenerate the video prompt using the newly selected image so the prompt and actual first frame stay in sync.




## New in v0.1.38

- Fixed Generate Video submenu anchoring at the root cause. SillyTavern styles `.extension_container` (including `#sd_wand_container`) as `display: contents`, so it has no box and cannot be a Popper reference. Video Generation now inserts a real `#stvg_gen` `.list-group-item` beside `#sd_gen` inside the native container and anchors Popper directly to that button, matching Image Generation.


## v0.1.39 menu behavior

The Generate Video submenu now follows the same document-level Popper event pattern as SillyTavern Image Generation. It does not intercept or stop the trigger click.


## New in v0.1.40

- Keeps the main Extensions menu open when opening Generate Video. The submenu still uses the working Popper anchor from v0.1.39, but the Generate Video trigger now stops that single click from bubbling into SillyTavern's parent-menu close handler.


## New in v0.1.41

- Removed the extra visual styling from the outer Video submenu wrapper. SillyTavern's native `.list-group` now provides the submenu background, border, radius, opacity and spacing, eliminating the blank strip beneath the menu.


## New in v0.1.42

- Generate Video submenu width now matches the live width of the main SillyTavern Extensions menu whenever it opens.


## New in v0.1.43

- LLM-generated video modes now ask for the first-frame image before the LLM request is sent. The selected first frame is attached to the very first quiet-generation request via `quietImage`. After the prompt is generated, the normal review dialog opens with the same image/reference selections prefilled.


## New in v0.1.44

- The pre-LLM source dialog now also lets you set **Duration** and **Megapixels**. Duration is applied before the LLM request so `{duration}` in video prompt templates uses the selected value; both values then carry through to ComfyUI `%duration%` and `%megapixels%` workflow placeholders.


## New in v0.1.45

- Fixed the pre-LLM Duration, Megapixels, and Character Reference controls being read after the popup DOM had already been removed. Their values are now captured live while the popup is open.
- Confirmed the selected Duration and Megapixels are written into extension settings before prompt generation; `{duration}` uses the selected value and `%duration%` / `%megapixels%` use those same settings during ComfyUI workflow substitution.
- Fixed `{{duration}}` expansion order so double-brace form works correctly.



## New in v0.1.51

- Model dropdowns now query ComfyUI's actual model folders instead of scraping the selected workflow.
- **Video Model** queries `models/diffusion_models` and fills `%video_model%`.
- **CLIP / Text Encoder** queries `models/text_encoders` and fills `%clip_model%`.
- Renamed **LLM** to **Enhancer**. Enhancer performs its own independent `models/text_encoders` lookup and fills `%enhancer%`. It does not change SillyTavern's chat LLM.
- Added independent refresh buttons for Enhancer, Video Model, and CLIP / Text Encoder.


## New in v0.1.52

- Moved **Enhancer** beside Video Model and CLIP / Text Encoder.
- Added bundled SillyTavern server plugin `stvg-models` for reliable ComfyUI model-folder lookup without browser CORS.
- **Video Model** queries ComfyUI `models/diffusion_models`.
- **CLIP / Text Encoder** independently queries ComfyUI `models/text_encoders`.
- **Enhancer** independently queries ComfyUI `models/text_encoders`.
- Text-encoder selectors no longer attempt browser-direct ComfyUI fetches.

### Server plugin

Copy `plugins/stvg-models` into the SillyTavern `plugins` directory and set `enableServerPlugins: true` in `config.yaml`, then restart SillyTavern. The UI extension uses `/api/plugins/stvg-models/models`.


## New in v0.1.53

- Removed the separate SillyTavern server-plugin dependency.
- **Video Model** continues to use SillyTavern's built-in `/api/sd/comfy/models` server-side ComfyUI proxy.
- **CLIP / Text Encoder** and **Enhancer** use SillyTavern's existing generic `/proxy` route to query ComfyUI `models/text_encoders`, with `object_info` and direct-browser fallbacks.
- Enhancer remains an independent selector and fills `%enhancer%`.
- If SillyTavern's generic proxy is disabled and ComfyUI does not allow browser CORS, text-encoder enumeration cannot be read by a browser-only extension; the UI now reports that explicitly.
