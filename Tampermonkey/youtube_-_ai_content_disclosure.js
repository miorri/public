// ==UserScript==
// @name         YouTube AI Content Disclosure
// @namespace    local.youtube.ai-labels
// @version      1.4.1
// @description  Flag content that has been disclosed as AI generated, with prevalent and noticable warnings.
// @match        https://www.youtube.com/*
// @noframes
// @run-at       document-idle
// @updateURL    none
// @downloadURL  none
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      www.youtube.com
// ==/UserScript==

(() => {
    'use strict';

    // No third-party requests, external libraries, player calls, or automatic updates.
    // This checks disclosures, not the video itself. No label does NOT mean no AI.
    const ORIGIN = 'https://www.youtube.com';
    const CACHE_KEY = 'disclosures-v1';
    const DAY = 86400000;
    const MAX_CACHE = 1000;
    const REQUEST_TIMEOUT = 12000;
    const AI_NOTICE = 'This content was completely or partially generated using A.I.';
    const PLAYER_NOTICE_MS = 5000;
    const INFO_TEASER_MS = 6000;
    const INFO_LABEL = 'AI content disclosure';
    // Ask only for the selected video's disclosure fields, not a full watch page.
    const FIELDS = [
        'currentVideoEndpoint.watchEndpoint.videoId',
        'contents.twoColumnWatchNextResults.results.results.contents.videoPrimaryInfoRenderer.badges',
        'engagementPanels.engagementPanelSectionListRenderer(panelIdentifier,content.structuredDescriptionContentRenderer.items.howThisWasMadeSectionViewModel)'
    ].join(',');
    const CARD_SELECTOR = [
        'ytd-video-renderer', 'ytd-rich-item-renderer',
        'ytd-compact-video-renderer', 'ytd-grid-video-renderer',
        'yt-lockup-view-model', 'ytm-shorts-lockup-view-model',
        'yt-shorts-lockup-view-model'
    ].join(',');
    const states = new Map();
    const jobs = new Map();
    const queue = [];
    const cache = new Map();
    let running = 0;
    let nextStart = 0;
    let pauseUntil = 0;
    let pumpTimer;
    let saveTimer;
    let scanTimer;
    let watchState;
    let navigating = false;
    let requireNewPlayback = false;
    let outgoingVideo = null;
    let playbackSignal = null;

    const style = document.createElement('style');
    style.textContent = `
        .yt-ai-label-host { position: relative !important; }
        .yt-ai-label-host.yt-ai-label-ai {
            overflow: hidden !important;
            isolation: isolate;
        }
        .yt-ai-label-host.yt-ai-label-ai :is(img, video, canvas) {
            filter: blur(8px) !important;
        }
        .yt-ai-label-badge {
            position: absolute !important; top: 7px !important; left: 7px !important;
            z-index: 20 !important; padding: 4px 7px !important;
            border: 1px solid #777 !important; border-radius: 5px !important;
            background: #202020f2 !important; color: #eee !important;
            font: 600 12px/1.3 Arial, sans-serif !important;
            white-space: nowrap !important; pointer-events: none !important;
            text-shadow: none !important;
        }
        .yt-ai-label-badge[data-state="ai"] {
            inset: 0 !important;
            display: flex !important;
            flex-direction: column !important;
            align-items: flex-start !important;
            justify-content: center !important;
            gap: 0 !important;
            box-sizing: border-box !important;
            padding: 5% !important;
            border: 0 !important;
            border-radius: inherit !important;
            background: #0003 !important;
            color: #fff !important;
            white-space: normal !important;
            overflow: hidden !important;
            container-type: size;
        }
        .yt-ai-label-heading {
            display: block !important;
            flex: none !important;
            margin: 0 0 3cqh !important;
            color: #fff !important;
            font: 900 min(76cqh, 75cqw)/0.95 Georgia, "Times New Roman", serif !important;
            letter-spacing: 0 !important;
            -webkit-text-stroke: max(2px, 2cqh) #000;
            paint-order: stroke fill;
        }
        .yt-ai-label-description {
            display: block !important;
            width: 100% !important;
            flex: none !important;
            color: #fff !important;
            font: italic 800 min(9cqh, 6.2cqw)/1.25 Arial, sans-serif !important;
            text-align: left !important;
            overflow-wrap: normal !important;
            text-shadow: 0 1px 2px #000 !important;
        }
        .yt-ai-label-message {
            color: #fff !important;
            background: #000 !important;
            padding: 0.04em 0.18em !important;
            -webkit-box-decoration-break: clone;
            box-decoration-break: clone;
        }
        .yt-ai-label-badge[data-state="none"] { display: none !important; }
        .yt-ai-label-badge[data-state="error"] {
            background: #572222f2 !important; border-color: #d98585 !important;
        }
        .yt-ai-label-badge[data-state="pending"] { color: #ccc !important; }
        .yt-ai-label-title-badge {
            display: inline-flex !important;
            align-items: center !important;
            vertical-align: baseline !important;
            margin: 0 0.5em 0.15em 0 !important;
            padding: 0.18em 0.45em !important;
            border: 1px solid #aaa !important;
            border-radius: 4px !important;
            background: #000 !important;
            color: #fff !important;
            font: 900 0.7em/1.3 Arial, sans-serif !important;
            white-space: nowrap !important;
        }
        .yt-ai-label-title-badge :is(
            yt-badge-supported-renderer, yt-metadata-badge-renderer,
            .ytBadgeSupportedRendererBadgeShape, badge-shape
        ) {
            display: inline-flex !important;
            align-items: center !important;
            margin: 0 !important;
            padding: 0 !important;
            border: 0 !important;
            background: transparent !important;
            color: inherit !important;
            font: inherit !important;
        }
        .yt-ai-label-title-badge .ytBadgeShapeText {
            color: inherit !important;
            font: inherit !important;
        }
        .yt-ai-label-title-badge .ytBadgeShapeText::after { content: " CONTENT"; }
        .yt-ai-label-title-badge .ytBadgeShapeIcon[aria-hidden="true"] {
            display: none !important;
        }
        .yt-ai-label-info-teaser, .yt-ai-label-info-button { display: block !important; }
        .yt-ai-label-info-owned.ytp-cards-teaser-dismissible .ytp-cards-button {
            display: none !important;
        }
        :is(.ad-showing, .ad-interrupting) :is(.yt-ai-label-info-teaser, .yt-ai-label-info-button) {
            display: none !important;
        }
        .yt-ai-label-player-notice {
            position: absolute !important;
            inset: 0 !important;
            z-index: 59 !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            box-sizing: border-box !important;
            padding: 6% !important;
            background: transparent !important;
            color: #fff !important;
            text-align: center !important;
            pointer-events: none !important;
            container-type: size;
            animation: yt-ai-label-player-fade ${PLAYER_NOTICE_MS}ms ease-out both !important;
        }
        @keyframes yt-ai-label-player-fade {
            0%, 84% { opacity: 1; }
            100% { opacity: 0; }
        }
        .yt-ai-label-player-text {
            display: block !important;
            box-sizing: border-box !important;
            max-width: 100% !important;
            padding: 0.25em 0.4em !important;
            border-radius: 0.12em !important;
            background: #000 !important;
            color: #fff !important;
            font: 900 min(7cqw, 12cqh)/1.2 Arial, sans-serif !important;
            white-space: normal !important;
            text-shadow: none !important;
        }
    `;
    document.head.append(style);

    function fresh(entry) {
        return entry && ['ai', 'none'].includes(entry.state) &&
            Number.isFinite(entry.at) && entry.at <= Date.now() &&
            Date.now() - entry.at < (entry.state === 'ai' ? 7 * DAY : DAY);
    }

    try {
        const stored = GM_getValue(CACHE_KEY, {});
        for (const [id, entry] of Object.entries(stored || {})) {
            if (/^[\w-]{11}$/.test(id) && fresh(entry)) cache.set(id, entry);
        }
    } catch (error) {
        console.warn('[YouTube AI Labels] Could not read cache.', error);
    }

    function saveCache() {
        clearTimeout(saveTimer);
        const entries = [...cache].filter(([, entry]) => fresh(entry))
            .sort((a, b) => b[1].at - a[1].at).slice(0, MAX_CACHE);
        cache.clear();
        for (const [id, entry] of entries) cache.set(id, entry);
        try { GM_setValue(CACHE_KEY, Object.fromEntries(entries)); }
        catch (error) { console.warn('[YouTube AI Labels] Could not save cache.', error); }
    }

    function text(value) {
        if (typeof value === 'string') return value;
        if (!value || typeof value !== 'object') return '';
        return value.content || value.simpleText ||
            (Array.isArray(value.runs) ? value.runs.map(run => run.text || '').join('') : '');
    }

    function* objects(root) {
        const stack = [root];
        while (stack.length) {
            const item = stack.pop();
            if (!item || typeof item !== 'object') continue;
            yield item;
            for (const value of Object.values(item)) {
                if (value && typeof value === 'object') stack.push(value);
            }
        }
    }

    function readDisclosure(data, id) {
        if (!data || data.error) throw new Error('YouTube returned an error.');
        const actualId = data.currentVideoEndpoint?.watchEndpoint?.videoId;
        if (actualId !== id) throw new Error('Video response did not match.');
        const primary = data.contents?.twoColumnWatchNextResults?.results?.results?.contents;
        const panels = (data.engagementPanels || []).map(panel =>
            panel.engagementPanelSectionListRenderer).filter(panel =>
            panel?.panelIdentifier === 'engagement-panel-structured-description');
        // Reject incomplete/unavailable responses rather than calling them unlabelled.
        if (!Array.isArray(primary) || !primary.some(row => row?.videoPrimaryInfoRenderer)) {
            throw new Error('Disclosure data unavailable or YouTube format changed.');
        }
        const primaryAi = primary.some(row => row.videoPrimaryInfoRenderer?.badges?.some(badge =>
            text(badge.metadataBadgeRenderer?.accessibilityData?.label).trim().toLowerCase() ===
                'ai: content was made with ai'));
        const descriptions = panels.map(panel => panel.content?.structuredDescriptionContentRenderer)
            .filter(description => Array.isArray(description?.items) && description.items.length);
        if (!descriptions.length) {
            if (primaryAi) return { state: 'ai', detail: '' };
            throw new Error('Description data unavailable or YouTube format changed.');
        }

        // Inspect only THIS video's description panels, never recommendations,
        // titles, comments, ordinary description text, or translated audio notices.
        for (const description of descriptions) {
            for (const node of objects(description.items)) {
                const section = node.howThisWasMadeSectionViewModel;
                if (!section) continue;
                const header = text(section.bodyHeader).trim().toLowerCase();
                if (header === 'made with ai') {
                    return { state: 'ai', detail: text(section.attributionText) };
                }
                // Recognized non-AI disclosure. Unknown headings fail visibly.
                if (!primaryAi && !['auto-dubbed', 'captured with a camera'].includes(header)) {
                    throw new Error('Unrecognized disclosure; check the video details.');
                }
            }
        }
        return { state: primaryAi ? 'ai' : 'none', detail: '' };
    }

    function clientVersion() {
        for (const script of document.querySelectorAll('script:not([src])')) {
            const match = script.textContent.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([\w.]+)"/);
            if (match) return match[1];
        }
        throw new Error('YouTube client configuration unavailable. Reload the page.');
    }

    function requestLabel(id) {
        return new Promise((resolve, reject) => {
            let done = false;
            let request;
            const finish = (error, result) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                if (error) reject(error); else resolve(result);
            };
            // Also use our own timer: TM's fetch-based anonymous mode can ignore timeout.
            const timer = setTimeout(() => {
                finish(new Error('Request timed out.'));
                request?.abort();
            }, REQUEST_TIMEOUT);
            try {
                request = GM_xmlhttpRequest({
                    method: 'POST',
                    url: ORIGIN + '/youtubei/v1/next?prettyPrint=false&fields=' + encodeURIComponent(FIELDS),
                    anonymous: true,
                    redirect: 'error',
                    timeout: REQUEST_TIMEOUT,
                    headers: { 'Content-Type': 'application/json' },
                    data: JSON.stringify({ videoId: id, context: { client: {
                        clientName: 'WEB', clientVersion: clientVersion(), hl: 'en'
                    } } }),
                    onload(response) {
                        try {
                            if (response.status === 429) pauseUntil = Date.now() + 60000;
                            if (response.status !== 200) throw new Error('HTTP ' + response.status);
                            const result = readDisclosure(JSON.parse(response.responseText), id);
                            finish(null, result);
                        } catch (error) { finish(error); }
                    },
                    onerror: () => finish(new Error('Network request failed.')),
                    ontimeout: () => finish(new Error('Request timed out.')),
                    onabort: () => finish(new Error('Request cancelled.'))
                });
            } catch (error) { finish(error); }
        });
    }

    function pump() {
        clearTimeout(pumpTimer);
        if (running >= 2 || !queue.length || document.hidden) return;
        const delay = Math.max(nextStart, pauseUntil) - Date.now();
        if (delay > 0) { pumpTimer = setTimeout(pump, delay); return; }
        const job = queue.shift();
        // Drop queued work once neither visible cards nor the watch page need it.
        const needed = (watchState && isCurrentWatch(watchState) && watchState.id === job.id) ||
            [...states.values()].some(state =>
            state.id === job.id && state.visible && state.card.isConnected);
        if (!needed) {
            jobs.delete(job.id);
            job.resolve(null);
            pumpTimer = setTimeout(pump, 0);
            return;
        }
        running++;
        nextStart = Date.now() + 400;
        requestLabel(job.id).then(result => {
            const entry = { ...result, at: Date.now() };
            cache.set(job.id, entry);
            clearTimeout(saveTimer);
            saveTimer = setTimeout(saveCache, 1000);
            job.resolve(entry);
        }).catch(error => {
            job.resolve({ state: 'error', detail: error.message, at: Date.now() });
        }).finally(() => {
            running--;
            jobs.delete(job.id);
            pump();
        });
        pumpTimer = setTimeout(pump, 400);
    }

    function labelFor(id) {
        const hit = cache.get(id);
        if (fresh(hit)) return Promise.resolve(hit);
        if (jobs.has(id)) return jobs.get(id);
        const promise = new Promise(resolve => queue.push({ id, resolve }));
        jobs.set(id, promise);
        pump();
        return promise;
    }

    function videoLink(card) {
        const links = card.querySelectorAll('a[href]');
        for (const link of links) {
            try {
                const url = new URL(link.getAttribute('href'), ORIGIN);
                if (url.origin !== ORIGIN) continue;
                const id = url.pathname === '/watch' ? url.searchParams.get('v') :
                    url.pathname.match(/^\/shorts\/([\w-]{11})(?:\/|$)/)?.[1];
                if (/^[\w-]{11}$/.test(id || '')) return { id, link };
            } catch { /* Ignore malformed and unrelated links. */ }
        }
        return null;
    }

    function paint(state, result) {
        const kind = result?.state || 'pending';
        state.badge.dataset.state = kind;
        state.host.classList.toggle('yt-ai-label-ai', kind === 'ai');
        if (kind === 'ai') {
            const heading = document.createElement('span');
            heading.className = 'yt-ai-label-heading';
            heading.textContent = 'AI';
            const description = document.createElement('span');
            description.className = 'yt-ai-label-description';
            const message = document.createElement('span');
            message.className = 'yt-ai-label-message';
            message.textContent = AI_NOTICE;
            description.append(message);
            state.badge.replaceChildren(heading, description);
        } else {
            state.badge.textContent = {
                none: 'No AI label', error: 'Check failed', pending: 'Checking for AI disclosure...'
            }[kind];
        }
        state.badge.title = kind === 'ai' ?
            "YouTube says: Made with AI. Audio, visuals, or both may be affected." +
                (result.detail ? '\n' + result.detail : '') :
            kind === 'none' ? "No AI disclosure found. This does not establish that no AI was used." :
            kind === 'error' ? result.detail + '\nUse Tampermonkey → Retry failed AI checks.' :
            "Waiting for YouTube's disclosure metadata. This does not play the video.";
        const label = kind === 'ai' ? 'AI. ' + AI_NOTICE : state.badge.textContent;
        state.badge.setAttribute('aria-label', label + '. ' + state.badge.title);
        state.tip = state.badge.title;
        state.host.title = state.tip;
    }

    function check(state) {
        if (!state.visible || state.busy || state.result || !state.card.isConnected) return;
        state.busy = true;
        labelFor(state.id).then(result => {
            if (states.get(state.card) !== state) return;
            state.busy = false;
            state.result = result;
            paint(state, result);
        });
    }

    const visibility = new IntersectionObserver(entries => {
        for (const entry of entries) {
            const state = states.get(entry.target);
            if (state) { state.visible = entry.isIntersecting; check(state); }
        }
    }, { rootMargin: '300px 0px' });

    function remove(state) {
        visibility.unobserve(state.card);
        state.badge.remove();
        if (state.host.getAttribute('title') === state.tip) {
            if (state.originalTitle === null) state.host.removeAttribute('title');
            else state.host.setAttribute('title', state.originalTitle);
        }
        if (!state.host.querySelector('.yt-ai-label-badge')) {
            state.host.classList.remove('yt-ai-label-host', 'yt-ai-label-ai');
        }
        states.delete(state.card);
    }

    function watchVideoId() {
        if (location.pathname !== '/watch') return null;
        const id = new URL(location.href).searchParams.get('v');
        return /^[\w-]{11}$/.test(id || '') ? id : null;
    }

    function isCurrentWatch(state) {
        return watchState === state && !navigating && watchVideoId() === state.id;
    }

    function matchingWatchRoot(state) {
        return state.root?.isConnected && !state.root.hidden &&
            (!state.root.getAttribute('video-id') || state.root.getAttribute('video-id') === state.id);
    }

    function hidePlayerNotice(state) {
        clearTimeout(state.noticeTimer);
        state.notice?.remove();
        state.notice = null;
    }

    function clearWatch() {
        if (!watchState) return;
        const state = watchState;
        watchState = null;
        hidePlayerNotice(state);
        releaseInfoCard(state);
        restoreNativeTitleBadge(state);
        state.playerObserver?.disconnect();
        state.video?.removeEventListener('playing', state.onPlayback);
        state.video?.removeEventListener('timeupdate', state.onPlayback);
    }

    function showPlayerNotice(state) {
        if (!isCurrentWatch(state) || !matchingWatchRoot(state) ||
            state.result?.state !== 'ai' || !state.player?.isConnected) return;
        if (state.player.matches('.ad-showing, .ad-interrupting')) {
            if (state.notice) {
                // An ad interrupted the warning; show it when the content resumes.
                state.shown = false;
                hidePlayerNotice(state);
            }
            return;
        }
        const video = state.video;
        if (state.shown || !state.playbackReady || document.hidden || !video?.isConnected ||
            video.paused || video.ended || video.readyState < 2) return;
        const notice = document.createElement('div');
        notice.className = 'yt-ai-label-player-notice';
        notice.setAttribute('role', 'status');
        const message = document.createElement('span');
        message.className = 'yt-ai-label-player-text';
        message.textContent = AI_NOTICE;
        notice.append(message);
        state.player.append(notice);
        state.notice = notice;
        state.shown = true;
        state.noticeTimer = setTimeout(() => hidePlayerNotice(state), PLAYER_NOTICE_MS);
    }

    function setInfoAttribute(info, node, name, value) {
        info.attributes.push({ node, name, before: node.getAttribute(name), value });
        node.setAttribute(name, value);
    }

    function releaseInfoCard(state, creatorTookOver = false) {
        const info = state.infoCard;
        if (creatorTookOver) state.infoCardYielded = true;
        if (!info) return;
        state.infoCard = null;
        clearTimeout(info.timer);
        info.observer.disconnect();
        info.teaser.removeEventListener('click', info.onClick, true);
        info.button.removeEventListener('click', info.onClick, true);
        const stillOurs = info.text.parentNode === info.label && info.text.data === AI_NOTICE;
        const currentTeaser = info.player.querySelector('.ytp-cards-teaser');
        const nativeReplacement = currentTeaser && currentTeaser !== info.teaser &&
            currentTeaser.style.display !== 'none' &&
            Boolean(currentTeaser.querySelector('.ytp-cards-teaser-label')?.textContent.trim());
        const nativeActive = nativeReplacement ||
            ((creatorTookOver || !stillOurs) && info.teaser.style.display !== 'none');
        if (info.expanded && !nativeActive) {
            info.player.classList.remove('ytp-cards-teaser-shown');
        }
        if (stillOurs) info.text.remove();
        for (const { node, name, before, value } of info.attributes) {
            if (node.getAttribute(name) !== value) continue;
            if (before === null) node.removeAttribute(name);
            else node.setAttribute(name, before);
        }
        info.teaser.classList.remove('yt-ai-label-info-teaser');
        info.button.classList.remove('yt-ai-label-info-button');
        info.player.classList.remove('yt-ai-label-info-owned');
    }

    function expandInfoCard(state, expanded) {
        const info = state.infoCard;
        if (!info) return;
        clearTimeout(info.timer);
        info.expanded = expanded;
        info.player.classList.toggle('ytp-cards-teaser-shown', expanded);
        if (expanded) {
            info.timer = setTimeout(() => {
                if (state.infoCard === info) expandInfoCard(state, false);
            }, INFO_TEASER_MS);
        }
    }

    function syncInfoCard(state) {
        if (!isCurrentWatch(state) || !matchingWatchRoot(state) ||
            state.result?.state !== 'ai' || !state.player?.isConnected) {
            releaseInfoCard(state);
            return;
        }
        const player = state.player;
        if (player.matches('.ad-showing, .ad-interrupting')) {
            releaseInfoCard(state);
            return;
        }
        if (state.infoCardYielded) return;
        const teaser = player.querySelector('.ytp-cards-teaser');
        const label = teaser?.querySelector('.ytp-cards-teaser-label');
        const icon = teaser?.querySelector('.ytp-cards-teaser-info-icon');
        const close = teaser?.querySelector('.ytp-cards-teaser-close-button');
        const button = player.querySelector('.ytp-cards-button');
        let info = state.infoCard;
        if (info && (info.player !== player || info.teaser !== teaser ||
            info.label !== label || info.icon !== icon || info.button !== button)) {
            releaseInfoCard(state);
            info = null;
        }
        if (info) {
            const nativeMessage = info.text.parentNode !== label || info.text.data !== AI_NOTICE ||
                label.textContent.trim() !== AI_NOTICE;
            const nativeDisplay = teaser.style.display !== info.nativeDisplay && teaser.style.display !== 'none';
            const nativeShown = player.classList.contains('ytp-cards-teaser-shown') !== info.expanded;
            const nativeTooltip = button.getAttribute('data-tooltip-title') !== AI_NOTICE ||
                button.getAttribute('aria-label') !== INFO_LABEL || icon.getAttribute('aria-label') !== INFO_LABEL;
            if (nativeMessage || nativeDisplay || nativeShown || nativeTooltip) releaseInfoCard(state, true);
            return;
        }
        const video = state.video;
        if (!state.playbackReady || document.hidden || !video?.isConnected ||
            video.paused || video.ended || video.readyState < 2 ||
            !teaser || !label || !icon || !close || !button) return;
        // Use the existing notification view locally; do not add or replace creator cards.
        if (label.textContent.trim() || label.childElementCount ||
            player.classList.contains('ytp-cards-teaser-shown')) {
            state.infoCardYielded = true;
            return;
        }
        const nativeCreator = Boolean(button.getAttribute('data-tooltip-title')?.trim()) ||
            (button.style.display !== 'none' && !button.hidden);
        info = { player, teaser, label, icon, close, button, nativeCreator,
            nativeDisplay: teaser.style.display, text: document.createTextNode(AI_NOTICE),
            attributes: [], expanded: false };
        state.infoCard = info;
        info.observer = new MutationObserver(() => syncInfoCard(state));
        info.onClick = event => {
            if (state.infoCard !== info) return;
            // Check native updates before handling a click, including same-task changes.
            syncInfoCard(state);
            if (state.infoCard !== info) return;
            const target = event.target.closest?.('button, a, [role="button"]');
            if (target === close) {
                event.preventDefault();
                event.stopImmediatePropagation();
                expandInfoCard(state, false);
                return;
            }
            if (info.nativeCreator || (target && target !== icon && target !== button)) {
                // Let the creator's original handler receive the unmodified event.
                releaseInfoCard(state, true);
                return;
            }
            event.preventDefault();
            event.stopImmediatePropagation();
            expandInfoCard(state, true);
        };
        label.append(info.text);
        for (const control of [icon, button]) {
            setInfoAttribute(info, control, 'aria-label', INFO_LABEL);
            setInfoAttribute(info, control, 'title', AI_NOTICE);
        }
        setInfoAttribute(info, label, 'title', AI_NOTICE);
        setInfoAttribute(info, button, 'data-tooltip-title', AI_NOTICE);
        teaser.classList.add('yt-ai-label-info-teaser');
        player.classList.add('yt-ai-label-info-owned');
        if (!player.classList.contains('ytp-cards-teaser-dismissible')) {
            button.classList.add('yt-ai-label-info-button');
        }
        teaser.addEventListener('click', info.onClick, true);
        button.addEventListener('click', info.onClick, true);
        info.observer.observe(teaser, { childList: true, subtree: true, characterData: true,
            attributes: true, attributeFilter: ['style', 'class', 'aria-label'] });
        info.observer.observe(button, { attributes: true,
            attributeFilter: ['style', 'class', 'aria-label', 'data-tooltip-title'] });
        if (!state.infoCardTeased) {
            state.infoCardTeased = true;
            expandInfoCard(state, true);
        }
    }

    function placeNativeBadge(parent, node, before) {
        if (node.parentNode === parent && node.nextSibling === before) return;
        // Preserve custom-element state during moves where the browser supports it.
        if (typeof parent.moveBefore === 'function' && parent.isConnected && node.isConnected) {
            try { parent.moveBefore(node, before); return; }
            catch { /* Older/custom browser implementations can fall back safely. */ }
        }
        parent.insertBefore(node, before);
    }

    function isNativeAiShape(shape) {
        return shape.getAttribute('aria-label')?.trim().toLowerCase() ===
            'ai: content was made with ai';
    }

    function hasNativeAiShape(node) {
        return (node.matches('badge-shape') && isNativeAiShape(node)) ||
            [...node.querySelectorAll('badge-shape[aria-label]')].some(isNativeAiShape);
    }

    function findNativeTitleBadge(region, exclude) {
        for (const shape of region.querySelectorAll('badge-shape[aria-label]')) {
            if (exclude?.contains(shape) || !isNativeAiShape(shape)) continue;
            const outer = shape.closest('ytd-badge-supported-renderer');
            // Keep the complete native renderer, without moving unrelated badges.
            const node = [outer, shape.closest('yt-badge-supported-renderer'),
                shape.closest('yt-metadata-badge-renderer')].find(candidate =>
                candidate && region.contains(candidate) &&
                candidate.querySelectorAll('badge-shape').length === 1) || shape;
            return { node, shape };
        }
        return null;
    }

    function restoreNativeTitleBadge(state, retired = false) {
        const owned = state.titleBadge;
        if (!owned) return;
        state.titleBadge = null;
        owned.node.classList.remove('yt-ai-label-title-badge');
        if (!retired && owned.anchor.parentNode) {
            placeNativeBadge(owned.anchor.parentNode, owned.node, owned.anchor);
        } else if (owned.node.parentNode === owned.title) {
            // YouTube replaced the source renderer; discard only our obsolete move.
            owned.node.remove();
        }
        owned.anchor.remove();
    }

    function moveNativeTitleBadge(state, title) {
        const region = title.closest('#title') ||
            title.closest('ytd-watch-metadata, ytd-video-primary-info-renderer') || title.parentElement;
        let owned = state.titleBadge;
        if (owned && (!region.contains(owned.anchor) || !hasNativeAiShape(owned.node))) {
            restoreNativeTitleBadge(state);
            owned = null;
        }
        const replacement = findNativeTitleBadge(region, owned?.node);
        if (replacement) {
            if (owned) restoreNativeTitleBadge(state, true);
            const anchor = document.createComment('yt-ai-label-native-badge-origin');
            replacement.node.parentNode.insertBefore(anchor, replacement.node);
            owned = { ...replacement, anchor, title };
            state.titleBadge = owned;
        }
        if (!owned) return; // Wait for YouTube's real badge; never synthesize one.
        owned.title = title;
        owned.node.classList.add('yt-ai-label-title-badge');
        if (title.firstChild !== owned.node) placeNativeBadge(title, owned.node, title.firstChild);
    }

    function paintWatch(state) {
        if (!isCurrentWatch(state)) return;
        if (state.result?.state !== 'ai' || !matchingWatchRoot(state)) {
            restoreNativeTitleBadge(state);
            hidePlayerNotice(state);
            releaseInfoCard(state);
            return;
        }
        const title = state.root.querySelector(
            'ytd-watch-metadata h1, ytd-video-primary-info-renderer h1, #title h1');
        if (title) {
            moveNativeTitleBadge(state, title);
        } else {
            restoreNativeTitleBadge(state);
        }
        showPlayerNotice(state);
        syncInfoCard(state);
    }

    function syncWatch() {
        const id = navigating ? null : watchVideoId();
        if (!id) { clearWatch(); return; }
        if (watchState?.id !== id) {
            if (watchState) {
                requireNewPlayback = true;
                outgoingVideo = watchState.video;
                if (playbackSignal?.id !== id) playbackSignal = null;
            }
            clearWatch();
            watchState = { id, result: null, busy: false, shown: false, playbackReady: false,
                root: null, player: null, video: null, titleBadge: null, notice: null };
            const state = watchState;
            state.onPlayback = () => { showPlayerNotice(state); syncInfoCard(state); };
        }
        const state = watchState;
        state.root = [...document.querySelectorAll('ytd-watch-flexy, ytd-watch-grid')]
            .find(root => !root.hidden &&
                (!root.getAttribute('video-id') || root.getAttribute('video-id') === id)) || null;
        const player = state.root?.querySelector('#movie_player') || null;
        if (state.player !== player) {
            if (state.notice) state.shown = false;
            hidePlayerNotice(state);
            releaseInfoCard(state);
            state.playerObserver?.disconnect();
            state.player = player;
            if (player) {
                state.playerObserver = new MutationObserver(() => {
                    showPlayerNotice(state);
                    syncInfoCard(state);
                });
                state.playerObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
            }
        }
        const video = player?.querySelector('video.html5-main-video') || player?.querySelector('video') || null;
        if (state.video !== video) {
            state.video?.removeEventListener('playing', state.onPlayback);
            state.video?.removeEventListener('timeupdate', state.onPlayback);
            state.video = video;
            video?.addEventListener('playing', state.onPlayback);
            video?.addEventListener('timeupdate', state.onPlayback);
        }
        if (video && (!requireNewPlayback || video !== outgoingVideo ||
            (playbackSignal?.id === id && playbackSignal.video === video))) {
            state.playbackReady = true;
        }
        if (state.result && !fresh(state.result) && state.result.state !== 'error') {
            state.result = null;
        }
        paintWatch(state);
        if (state.busy || state.result) return;
        state.busy = true;
        labelFor(id).then(result => {
            if (!isCurrentWatch(state)) return;
            state.busy = false;
            state.result = result;
            paintWatch(state);
        });
    }

    function noteWatchPlayback(event) {
        const video = event.target;
        if (video?.localName !== 'video') return;
        const id = watchVideoId();
        const root = video.closest('ytd-watch-flexy, ytd-watch-grid');
        if (!id || !root || root.hidden || !video.closest('#movie_player') ||
            (root.getAttribute('video-id') && root.getAttribute('video-id') !== id)) return;
        // Capture playback even when YouTube starts it before navigation finishes.
        playbackSignal = { id, video };
        if (!navigating) syncWatch();
    }

    function scan() {
        clearTimeout(scanTimer);
        syncWatch();
        for (const state of states.values()) {
            if (!state.card.isConnected) remove(state);
        }
        for (const card of document.querySelectorAll(CARD_SELECTOR)) {
            if (card.parentElement?.closest(CARD_SELECTOR)) continue;
            const video = videoLink(card);
            const old = states.get(card);
            if (!video) { if (old) remove(old); continue; }
            const host = card.querySelector('ytd-thumbnail, .yt-lockup-view-model__content-image') || video.link;
            if (old && old.id === video.id && old.host === host && old.badge.isConnected) {
                if (old.result && !fresh(old.result) && old.result.state !== 'error') {
                    old.result = null;
                    paint(old, null);
                }
                check(old);
                continue;
            }
            if (old) remove(old);
            const badge = document.createElement('span');
            badge.className = 'yt-ai-label-badge';
            const state = { card, host, badge, id: video.id, busy: false, visible: false,
                result: null, originalTitle: host.getAttribute('title'), tip: '' };
            states.set(card, state);
            host.classList.add('yt-ai-label-host');
            host.append(badge);
            paint(state, null);
            visibility.observe(card);
        }
    }

    function scheduleScan() {
        if (!scanTimer) scanTimer = setTimeout(() => { scanTimer = null; scan(); }, 150);
    }

    GM_registerMenuCommand('Retry failed AI checks', () => {
        pauseUntil = 0;
        for (const state of states.values()) {
            if (state.result?.state === 'error') {
                state.result = null;
                paint(state, null);
                check(state);
            }
        }
        if (watchState?.result?.state === 'error') {
            watchState.result = null;
            syncWatch();
        }
        pump();
    });
    GM_registerMenuCommand('Clear AI label cache and recheck', () => {
        cache.clear();
        saveCache();
        for (const state of states.values()) {
            if (!state.busy) { state.result = null; paint(state, null); check(state); }
        }
        if (watchState && !watchState.busy) {
            watchState.result = null;
            syncWatch();
        }
    });
    new MutationObserver(scheduleScan).observe(document.body, {
        childList: true, subtree: true, characterData: true, attributes: true,
        attributeFilter: ['href', 'video-id', 'hidden', 'aria-label']
    });
    window.addEventListener('yt-navigate-start', () => {
        navigating = true;
        requireNewPlayback = true;
        outgoingVideo = watchState?.video || null;
        playbackSignal = null;
        clearWatch();
    }, true);
    window.addEventListener('playing', noteWatchPlayback, true);
    window.addEventListener('loadedmetadata', noteWatchPlayback, true);
    window.addEventListener('yt-navigate-finish', () => {
        navigating = false;
        scheduleScan();
    }, true);
    window.addEventListener('popstate', scheduleScan);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) { scheduleScan(); pump(); }
    });
    window.addEventListener('pagehide', saveCache);
    scan();
})();
