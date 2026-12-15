# BananaCanvas Unified Native Studio

Integrates Network Diagnostics V2 (experiment/network-diagnostics-v2) and Native Studio (experiment/nb3-native-studio before this merge). The old branches and production are retained.

- Single direct NB3 generations use one recoverable Interactions API creation POST, XHR upload measurements, stored task ID, GET recovery, Android notification and explicit cancel. Never repeat a generation POST automatically. Browser upload completion is not server acknowledgement; wait until the task ID is persisted.
- Native session continuation uses previous_interaction_id, no image re-upload. Session anchors are saved with single outputs. Multiple layers share a request, not a batch of separately submitted calls; all final outputs have stable history identities. Recovery is GET-only.
- Smart reference compression is optional for new local PNGs >1600px; JPEG 95% only if opaque, otherwise PNG. Turn it off for exact originals and decline the optional resize dialog. Native masks, current results and restored history references bypass automatic compression.
- Original PNG/JPEG/WebP bytes, download formats, history diagnostics, local assets/layers, region editing, URL import, touch reorder and arrow buttons remain available.
- Native PNG, hard mask, upscale, extraction, decomposition, segmentation, depth and normal tools are experimental. Maps are generative estimates. Direct Developer API availability must be tested by the owner. No paid requests in automated tests.
- Cloud-only delivery, layered SVG and other endpoint-specific features are not claimed as installed. Verify Developer API contracts before adding them.
- Build and regression: npm test && npm run build. Existing source-level network tests are included in Vitest.

Developer API v1beta image-generation documentation (https://aistudio.google.com/docs/image-generation): flat annotated binary mask inputs, 2K PNG mask output, image-only upsampling, native PNG layer decomposition, RGB dense perception. Native metric depth uses the documented rainbow depth convention; normals use 8-bit RGB. Layer diagnostics inspect output count, PNG dimensions and foreground alpha. This verifies request construction against documentation only; live output fidelity and account entitlement still require user tests. The editor conservatively restricts binary masks to 512–2048 pixels per side. No Cloud-specific credentials are required for these documented Developer API features.

## Mobile Clean Edition

Shared main Prompt for explicit native session/start/continue, PNG and extraction. Decomposition/geometry use dedicated default instructions; optional main prompt context is opt-in. Successful session turns retain the prompt for explicit regeneration. Start creates a fresh session using the current prompt and references; replace the prompt before continuing with a different edit. No paid request is submitted automatically. The old segmentation preset and duplicate diagnostics button are removed; native extraction, all other native tools, transparent background, XHR progress, saved-task recovery, history, local editors and model catalogue remain. Reference quality controls are grouped; advanced preferences, geometry and local tools are collapsible. Mobile users can access the parameter panel directly. Download menus include original, PNG, JPEG, WebP; quick download keeps the saved format. Aspect-ratio suggestions default off for new preferences. No changes to API contracts or storage schema. Existing projects and history are not deleted. Workspace persistence and large-history memory optimization are separate tasks, not claimed here.

## Browser transport compatibility hotfix

Restore the original browser request header set (x-goog-api-key and Content-Type; no explicit Api-Revision) for Interactions creation, lookup and cancellation. A zero-progress network failure after adding the revision header is consistent with a CORS preflight rejection, but the browser screenshot alone cannot prove the cause. Use the server's default revision; native feature compatibility remains to be checked. No automatic POST retry, no changes to the recovery logic or API request body.
