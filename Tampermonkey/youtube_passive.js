// ==UserScript==
// @name         Youtube Passive
// @namespace    local.youtube-subscriptions-redirect
// @version      1.0.1
// @description  Point Home to Subscriptions, open Shorts in the standard player, hide Shorts navigation and sidebar recommendations, and replace end-screen suggestions with a title card followed by a live clock.
// @match        *://youtube.com/*
// @match        *://www.youtube.com/*
// @run-at       document-start
// @noframes
// @sandbox      JavaScript
// @grant        GM_addStyle
// @grant        GM_info
// @grant        unsafeWindow
// @grant        window.onurlchange
// ==/UserScript==

(() => {
    'use strict';

    const subscriptionsUrl = 'https://www.youtube.com/feed/subscriptions';
    const attemptsKey = 'youtube-subscriptions-redirect:attempt';
    let lastPath;

    const guideEntry = ':is(ytd-guide-entry-renderer, ytd-mini-guide-entry-renderer)';
    const subscriptionsPath = '/feed/subscriptions';
    const logoLinkSelector = `
        ytd-masthead a#logo[href],
        ytd-masthead :is(ytd-topbar-logo-renderer, ytd-yoodle-renderer) a[href]
    `;
    const versionLabelClass = 'youtube-passive-version';
    const scriptSourceUrl = 'https://github.com/miorri/public/blob/main/Tampermonkey/youtube_passive.js';
    // Drop trailing .0 components from numeric versions.
    const displayVersion = GM_info.script.version.replace(/^(\d+(?:\.\d+)*?)(?:\.0)+$/, '$1');
    const versionLabelText = `Passive v${displayVersion}`;
    const homeLinkSelector = `
        ytd-masthead a#logo[href],
        :is(ytd-topbar-logo-renderer, ytd-yoodle-renderer) a[href],
        ${guideEntry} > a[href]
    `;
    const subscriptionsLinkSelector = `
        ${guideEntry} > a[href="${subscriptionsPath}"],
        ytd-guide-collapsible-section-entry-renderer a#endpoint[href="${subscriptionsPath}"]
    `;
    const rewrittenHomeLinks = new WeakSet();
    const interruptionToastSelector = ':is(snackbar-view-model, tp-yt-paper-toast#toast)';
    const interruptionToastAttribute = 'data-youtube-passive-interruption';
    const interruptionHelpLink = 'a[href*="support.google.com/youtube/answer/3037019"]';
    const observedElementSelector = `${homeLinkSelector}, ${logoLinkSelector}, ${interruptionToastSelector}, #movie_player`;
    const shortsLabel = ':is([title="Shorts" i], [aria-label="Shorts" i])';
    const watchPage = ':is(ytd-watch-flexy, ytd-watch-grid)';
    const fundraiserRenderer = ':is(ytd-donation-shelf-renderer, ytd-donation-unavailable-renderer):not([hidden])';
    const fundraiserShelf = `#donation-shelf:not([hidden]) ${fundraiserRenderer}`;
    const inlineFundraiserAttribute = 'data-youtube-passive-fundraiser';
    let movedFundraiser;
    let fundraiserNavigationPending = false;
    let fundraiserUpdateQueued = false;
    const liveChat = 'ytd-live-chat-frame:not([hidden], [hidden] *)';
    const expandedChat = `${liveChat}:not([collapsed], [chat-collapsed] *)`;
    const sidePanels = `:is(
        ytd-playlist-panel-renderer:not([hidden]),
        yt-playlist-panel-renderer:not([hidden]),
        ytd-engagement-panel-section-list-renderer[visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"],
        ${fundraiserShelf}
    )`;
    // Keep YouTube's reserved space when theater mode docks chat beside the player.
    const centeredColumns = `${watchPage}:not([fullscreen], [fixed-panels][live-chat-present-and-expanded]):not(:has(
        :is(#secondary, #panels-full-bleed-container, #columns > #chat-container) ${expandedChat}
    )) #columns:not(:has(#secondary ${sidePanels}))`;
    const endCardClass = 'youtube-passive-end-card';
    const weekdayFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'long' });
    const monthFormat = new Intl.DateTimeFormat('en-GB', { month: 'long' });
    let endPlayer;
    let endCard;
    let endClockTimer;
    const endPlayerObserver = new MutationObserver(updateEndCard);

    GM_addStyle(`
        ytd-masthead .${versionLabelClass} {
            display: inline-block;
            flex: none;
            align-self: center;
            vertical-align: baseline;
            margin: 6px 0 0 4px;
            color: var(--yt-spec-text-secondary, #aaa);
            font: italic 400 10px/14px Roboto, Arial, sans-serif;
            white-space: nowrap;
            cursor: pointer;
            user-select: none;
        }

        ${guideEntry}[guide-item-type="TYPE_SHORTS"],
        ${guideEntry}:has(> a:is([href="/shorts"], [href^="/shorts/"], [href^="/shorts?"])),
        ${guideEntry}:is(${shortsLabel}, :has(> a${shortsLabel})):not(:has(> a[href]:not([href=""]))),
        ${watchPage} :is(#related, ytd-watch-next-secondary-results-renderer),
        /* A collapsed chat still has a Show chat button. */
        ${watchPage} #secondary:not(:has(${liveChat}, ${sidePanels})) {
            display: none !important;
        }

        ${interruptionToastSelector}:is([${interruptionToastAttribute}], :has(${interruptionHelpLink})),
        .ytSnackbarContainerSnackbarContainer:has(
            > snackbar-view-model[${interruptionToastAttribute}],
            > snackbar-view-model ${interruptionHelpLink}
        ):not(:has(> snackbar-view-model ~ snackbar-view-model)) {
            visibility: hidden !important;
            pointer-events: none !important;
        }

        #movie_player.ended-mode :is(
            .ytp-fullscreen-grid,
            .ytp-endscreen-content,
            .ytp-endscreen-previous,
            .ytp-endscreen-next
        ) {
            display: none !important;
        }

        #movie_player > .${endCardClass} {
            display: none;
            position: absolute;
            inset: 0;
            /* Above the player gradients and end-screen backdrop, below the controls. */
            z-index: 57;
            color: #fff;
            text-shadow: 0 2px 12px #000;
            text-align: center;
            pointer-events: none;
        }

        #movie_player.ended-mode:not(.ad-showing) > .${endCardClass} {
            display: block;
        }

        .${endCardClass}-fin,
        .${endCardClass}-clock {
            position: absolute;
            inset: 0;
            display: grid;
            align-content: center;
            justify-items: center;
            box-sizing: border-box;
            padding: 16px;
        }

        .${endCardClass}-fin {
            font: italic 700 clamp(3rem, 9vmin, 9rem)/1 Georgia, "Times New Roman", serif;
            /* Fade in for 3 seconds, hold for 10, then fade out for 3. */
            animation: youtube-passive-fin-sequence 16s ease-in-out both;
            animation-delay: calc(0s - var(--end-card-elapsed, 0s));
        }

        .${endCardClass}-clock {
            gap: 12px;
            font: 700 clamp(24px, 7vmin, 96px)/1.2 system-ui, sans-serif;
            font-variant-numeric: tabular-nums;
            animation: youtube-passive-clock-fade 3s ease-in-out both;
            animation-delay: calc(16s - var(--end-card-elapsed, 0s));
        }

        .${endCardClass}-date {
            font: 400 16px/1.5 system-ui, sans-serif;
        }

        @keyframes youtube-passive-fin-sequence {
            0% { opacity: 0; }
            18.75%, 81.25% { opacity: 1; }
            100% { opacity: 0; }
        }

        @keyframes youtube-passive-clock-fade {
            from { opacity: 0; }
            to { opacity: 1; }
        }

        @keyframes youtube-passive-fin-hide {
            to { opacity: 0; }
        }

        @media (prefers-reduced-motion: reduce) {
            .${endCardClass}-fin {
                opacity: 1;
                animation: youtube-passive-fin-hide 0s linear forwards;
                animation-delay: calc(10s - var(--end-card-elapsed, 0s));
            }

            .${endCardClass}-clock {
                animation-duration: 0s;
                animation-delay: calc(10s - var(--end-card-elapsed, 0s));
            }
        }

        ${centeredColumns} {
            display: block !important;
            box-sizing: border-box !important;
            width: 100% !important;
            min-width: 0 !important;
            max-width: 100% !important;
            margin-inline: auto !important;
            padding-inline: 16px !important;
            overflow-x: clip !important;
        }

        ${centeredColumns}::after {
            content: none !important;
        }

        ${centeredColumns} > #primary {
            box-sizing: border-box !important;
            width: 100% !important;
            min-width: 0 !important;
            max-width: max(960px, 71vw) !important;
            margin-inline: auto !important;
            padding-inline: 0 !important;
        }

        ${centeredColumns} > #primary > #primary-inner {
            box-sizing: border-box !important;
            width: 100% !important;
            min-width: 0 !important;
            max-width: none !important;
            margin-inline: 0 !important;
        }

        #donation-shelf[${inlineFundraiserAttribute}] {
            box-sizing: border-box;
            width: 100%;
            min-width: 0;
            margin-block: 12px 16px;
        }

        #donation-shelf[${inlineFundraiserAttribute}] ${fundraiserRenderer} {
            box-sizing: border-box;
            width: 100%;
            min-width: 0;
            max-width: 100%;
        }
    `);

    function clearEndCard() {
        window.clearTimeout(endClockTimer);
        endClockTimer = undefined;
        endCard?.element.remove();
        endCard = undefined;
    }

    function updateEndClock() {
        window.clearTimeout(endClockTimer);
        if (!endCard) return;
        if (!endPlayer?.isConnected) {
            clearEndCard();
            return;
        }

        const now = new Date();
        const hours = now.getHours();
        const minutes = String(now.getMinutes()).padStart(2, '0');
        const seconds = String(now.getSeconds()).padStart(2, '0');
        const time = `${hours % 12 || 12}:${minutes}:${seconds} ${hours >= 12 ? 'pm' : 'am'}`;
        const day = now.getDate();
        const suffix = day >= 11 && day <= 13
            ? 'th'
            : ({ 1: 'st', 2: 'nd', 3: 'rd' }[day % 10] ?? 'th');
        const date = `${weekdayFormat.format(now)}, ${day}${suffix} ${monthFormat.format(now)}, ${now.getFullYear()}`;

        if (endCard.time.textContent !== time) endCard.time.textContent = time;
        if (endCard.date.textContent !== date) endCard.date.textContent = date;
        // Read the system clock each tick so delayed timers never accumulate drift.
        endClockTimer = window.setTimeout(updateEndClock, 1000 - now.getMilliseconds());
    }

    function updateEndCard() {
        if (fundraiserNavigationPending || window.location.pathname !== '/watch'
            || !endPlayer?.isConnected || !endPlayer.matches('.ended-mode:not(.ad-showing)')) {
            clearEndCard();
            return;
        }

        const videoId = new URLSearchParams(window.location.search).get('v');
        const watch = endPlayer.closest(watchPage);
        const metadata = watch?.querySelector('ytd-watch-metadata');
        const renderedVideoId = metadata?.getAttribute('video-id') || watch?.getAttribute('video-id');
        if (renderedVideoId && renderedVideoId !== videoId) {
            clearEndCard();
            return;
        }
        if (endCard?.videoId !== videoId) clearEndCard();

        if (!endCard) {
            const element = document.createElement('div');
            element.className = endCardClass;
            const fin = document.createElement('div');
            fin.className = `${endCardClass}-fin`;
            fin.textContent = 'Fin.';
            const clock = document.createElement('div');
            clock.className = `${endCardClass}-clock`;
            clock.setAttribute('role', 'timer');
            clock.setAttribute('aria-live', 'off');
            const time = document.createElement('div');
            const date = document.createElement('div');
            date.className = `${endCardClass}-date`;
            clock.append(time, date);
            element.append(fin, clock);
            endCard = { element, time, date, videoId, startedAt: performance.now() };
            updateEndClock();
        }

        if (endCard.element.parentElement !== endPlayer) {
            // Resume the original timeline if YouTube rebuilds the player's children.
            const elapsed = performance.now() - endCard.startedAt;
            endCard.element.style.setProperty('--end-card-elapsed', `${elapsed}ms`);
            endPlayer.append(endCard.element);
        }
    }

    function observeEndPlayer(player) {
        if (player !== endPlayer) {
            endPlayerObserver.disconnect();
            clearEndCard();
            endPlayer = player;
            if (player) endPlayerObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
        }
        updateEndCard();
    }

    function addVersionLabel(link) {
        if (!link.matches(logoLinkSelector)) return;

        const host = link.closest('ytd-topbar-logo-renderer')
            || link.closest('ytd-yoodle-renderer')
            || link.parentElement;
        if (host.querySelector(`:scope > .${versionLabelClass}`)) return;

        const label = document.createElement('span');
        label.className = versionLabelClass;
        label.textContent = versionLabelText;
        label.title = 'Double-click to open the script on GitHub';
        label.addEventListener('dblclick', event => {
            event.preventDefault();
            event.stopPropagation();
            window.open(scriptSourceUrl, '_blank', 'noopener,noreferrer');
        });
        host.append(label);
    }

    function rewriteHomeLink(link) {
        if (!link.matches(homeLinkSelector)) return false;

        if (link.origin === window.location.origin && link.pathname === '/') {
            rewrittenHomeLinks.add(link);
            link.setAttribute('href', subscriptionsPath);
            return true;
        }

        if (link.getAttribute('href') !== subscriptionsPath) {
            rewrittenHomeLinks.delete(link);
            return false;
        }

        return rewrittenHomeLinks.has(link);
    }

    function handleHomeClick(event) {
        const link = event.target?.closest?.(homeLinkSelector);
        if (!link || !rewriteHomeLink(link)) return;

        // Prevent YouTube from following the Home command stored on the link.
        event.stopImmediatePropagation();
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;

        // Use YouTube's in-page navigation when its Subscriptions link is available.
        const subscriptionsLink = Array.from(document.querySelectorAll(subscriptionsLinkSelector))
            .find(candidate => !rewrittenHomeLinks.has(candidate));
        if (subscriptionsLink) {
            event.preventDefault();
            subscriptionsLink.click();
        }
    }

    function updateInterruptionToast(element) {
        const toast = element?.closest?.(interruptionToastSelector);
        if (!toast) return;

        const text = toast.querySelector('#text-container, .snackbarViewModelTitle')?.textContent ?? toast.textContent;
        const isInterruption = /^\s*experiencing\s+interruptions(?:\s*[?？]|\s*$)/i.test(text);
        toast.toggleAttribute(interruptionToastAttribute, isInterruption);
    }

    function inspectAddedElement(element) {
        rewriteHomeLink(element);
        addVersionLabel(element);
        updateInterruptionToast(element);
        if (element.id === 'movie_player') observeEndPlayer(element);
    }

    function restoreFundraiser() {
        if (!movedFundraiser) return;

        const { shelf, originalSlot } = movedFundraiser;
        movedFundraiser = undefined;
        shelf.removeAttribute(inlineFundraiserAttribute);

        if (originalSlot.isConnected && shelf.isConnected) {
            originalSlot.replaceWith(shelf);
        } else {
            originalSlot.remove();
            shelf.remove();
        }
    }

    function placeFundraiser() {
        const videoId = window.location.pathname === '/watch'
            ? new URLSearchParams(window.location.search).get('v')
            : null;
        const watch = videoId && document.querySelector(`${watchPage}:not([hidden])`);

        if (movedFundraiser && (movedFundraiser.videoId !== videoId || movedFundraiser.watch !== watch
            || !movedFundraiser.originalSlot.isConnected || !movedFundraiser.shelf.isConnected)) {
            restoreFundraiser();
        }
        if (!videoId || !watch || fundraiserNavigationPending) return;

        const below = watch.querySelector('#primary #below');
        const metadata = below?.querySelector('ytd-watch-metadata');
        const renderedVideoId = metadata?.getAttribute('video-id') || watch.getAttribute('video-id');
        if (!metadata || (renderedVideoId && renderedVideoId !== videoId)) return;

        const nativeShelf = watch.querySelector(`#donation-shelf:not([${inlineFundraiserAttribute}], [hidden]):has(${fundraiserRenderer})`);
        if (movedFundraiser && nativeShelf) {
            // YouTube replaced the original container while the previous one was inline.
            movedFundraiser.originalSlot.remove();
            restoreFundraiser();
        }

        const shelf = movedFundraiser?.shelf ?? nativeShelf;
        if (!shelf || shelf.hidden || !shelf.querySelector(fundraiserRenderer)) {
            restoreFundraiser();
            return;
        }

        let metadataBlock = metadata;
        while (metadataBlock.parentElement !== below) metadataBlock = metadataBlock.parentElement;

        if (!movedFundraiser) {
            const originalSlot = document.createComment('YouTube fundraiser location');
            shelf.before(originalSlot);
            shelf.setAttribute(inlineFundraiserAttribute, '');
            movedFundraiser = { shelf, originalSlot, videoId, watch };
        }

        if (metadataBlock.nextElementSibling !== shelf) metadataBlock.after(shelf);
    }

    function queueFundraiserUpdate() {
        if (fundraiserUpdateQueued || fundraiserNavigationPending || (window.location.pathname !== '/watch' && !movedFundraiser)) return;

        fundraiserUpdateQueued = true;
        window.requestAnimationFrame(() => {
            fundraiserUpdateQueued = false;
            placeFundraiser();
        });
    }

    const pageObserver = new MutationObserver(records => {
        // Clock ticks only update the end card's own text.
        records = records.filter(record => !endCard?.element.contains(record.target));
        if (records.some(record => record.type !== 'characterData')) queueFundraiserUpdate();
        for (const record of records) {
            if (record.type === 'attributes') {
                if (record.attributeName === 'href') {
                    rewriteHomeLink(record.target);
                    addVersionLabel(record.target);
                }
                if (record.attributeName === 'video-id') updateEndCard();
                continue;
            }

            if (record.type === 'characterData') {
                updateInterruptionToast(record.target.parentElement);
                continue;
            }

            updateInterruptionToast(record.target);
            if (record.removedNodes.length && record.target.closest?.('ytd-masthead')) {
                record.target.querySelectorAll(logoLinkSelector).forEach(addVersionLabel);
            }
            for (const node of record.addedNodes) {
                if (node.nodeType !== Node.ELEMENT_NODE) continue;
                inspectAddedElement(node);
                node.querySelectorAll(observedElementSelector).forEach(inspectAddedElement);
            }
        }
        if (endPlayer && !endPlayer.isConnected) observeEndPlayer(undefined);
        else if (endCard && !endCard.element.isConnected) updateEndCard();
    });
    pageObserver.observe(document, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['href', 'hidden', 'video-id']
    });
    document.querySelectorAll(observedElementSelector).forEach(inspectAddedElement);
    window.addEventListener('click', handleHomeClick, true);
    window.addEventListener('auxclick', handleHomeClick, true);
    window.addEventListener('yt-navigate-start', () => {
        fundraiserNavigationPending = true;
        restoreFundraiser();
        clearEndCard();
    }, true);
    window.addEventListener('yt-navigate-finish', () => {
        fundraiserNavigationPending = false;
        queueFundraiserUpdate();
        observeEndPlayer(document.querySelector('#movie_player'));
    }, true);
    window.addEventListener('urlchange', queueFundraiserUpdate);
    window.addEventListener('urlchange', updateEndCard);
    document.addEventListener('visibilitychange', updateEndClock);
    queueFundraiserUpdate();

    function recordAttempt(videoId) {
        const now = Date.now();
        const last = JSON.parse(window.sessionStorage.getItem(attemptsKey));
        const attempt = last?.videoId === videoId && now - last.time < 60_000
            ? last.attempt + 1
            : 1;

        window.sessionStorage.setItem(attemptsKey, JSON.stringify({ videoId, time: now, attempt }));
        return attempt;
    }

    function openInPagePlayer(videoId, watchUrl, shortsPath) {
        const deadline = Date.now() + 8_000;

        function waitForPlayer() {
            if (window.location.pathname !== shortsPath) return;

            const app = document.querySelector('ytd-app');
            if (document.readyState === 'loading' || !app || !window.customElements.get('ytd-app')) {
                if (Date.now() < deadline) {
                    window.setTimeout(waitForPlayer, 100);
                } else {
                    window.location.replace(subscriptionsUrl);
                }
                return;
            }

            window.setTimeout(() => {
                if (window.location.pathname === shortsPath) {
                    window.location.replace(subscriptionsUrl);
                }
            }, 5_000);

            const detail = {
                endpoint: {
                    commandMetadata: {
                        webCommandMetadata: {
                            url: watchUrl.pathname + watchUrl.search,
                            webPageType: 'WEB_PAGE_TYPE_WATCH',
                            rootVe: 3832,
                        },
                    },
                    watchEndpoint: { videoId },
                },
            };
            const pageDetail = typeof cloneInto === 'function' ? cloneInto(detail, unsafeWindow) : detail;
            app.dispatchEvent(new CustomEvent('yt-navigate', {
                bubbles: true,
                composed: true,
                detail: pageDetail,
            }));
        }

        waitForPlayer();
    }

    function redirect() {
        const { pathname } = window.location;
        if (pathname === lastPath) return;
        lastPath = pathname;

        if (pathname === '/' || pathname === '/shorts' || pathname === '/shorts/') {
            window.location.replace(subscriptionsUrl);
            return;
        }

        const short = pathname.match(/^\/shorts\/([\w-]{11})\/?$/);
        if (!short) return;

        const [, videoId] = short;
        const watchUrl = new URL('/watch', window.location.origin);
        watchUrl.searchParams.set('v', videoId);

        let attempt;
        try {
            attempt = recordAttempt(videoId);
        } catch {
            window.location.replace(subscriptionsUrl);
            return;
        }

        // YouTube can send a full watch-page load back to the Shorts URL.
        if (attempt === 1) {
            window.location.replace(watchUrl.href);
        } else if (attempt === 2) {
            openInPagePlayer(videoId, watchUrl, pathname);
        } else {
            window.location.replace(subscriptionsUrl);
        }
    }

    window.addEventListener('urlchange', redirect);
    document.addEventListener('yt-navigate-finish', redirect);
    redirect();
})();
