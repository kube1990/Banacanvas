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
