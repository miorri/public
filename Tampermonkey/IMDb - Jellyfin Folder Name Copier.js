
 // ==UserScript==
 // @name         IMDb - Jellyfin Folder Name Copier
 // @namespace    local.imdb.jellyfin
 // @version      1.2
 // @description  Copy IMDb IDs and Jellyfin-compatible movie folder names.
 // @match        https://www.imdb.com/title/tt*
 // @run-at       document-idle
 // @grant        GM_setClipboard
 // @noframes
 // ==/UserScript==

 (function () {
     'use strict';

     const BAR_ID = 'jellyfin-imdb-toolbar';
     let lastState = '';
     let ui = null;

     // Convert an IMDb title into a Windows-safe folder name.
     function cleanTitle(title) {
         return title
             .replace(/:\s*/g, '_-_')
             .replace(/[<>"/\\|?*\x00-\x1F]/g, '')
             .replace(/\s+/g, '_')
             .replace(/_{2,}/g, '_')
             .replace(/[. ]+$/g, '')
             .replace(/^_+|_+$/g, '');
     }

     function getImdbId() {
         return location.pathname.match(/\/title\/(tt\d+)/)?.[1] || '';
     }

     function getMetadata() {
         let title = '';
         let year = '';

         // Primary: IMDb's visible movie heading.
         const heading = document.querySelector('h1');

         if (heading) {
             title = heading.textContent.trim();
         }

         // Primary: release year near the movie heading.
         const yearLink = document.querySelector(
             'a[href*="/releaseinfo"]'
         );

         if (yearLink) {
             const match = yearLink.textContent.match(
                 /\b(18|19|20|21)\d{2}\b/
             );

             if (match) year = match[0];
         }

         // Fallback: IMDb's structured JSON-LD metadata.
         const scripts = document.querySelectorAll(
             'script[type="application/ld+json"]'
         );

         for (const script of scripts) {
             try {
                 const data = JSON.parse(script.textContent);
                 const items = Array.isArray(data) ? data : [data];

                 for (const item of items) {
                     const types = [].concat(item['@type'] || []);

                     if (!types.includes('Movie') &&
                         !types.includes('TVSeries')) {
                         continue;
                     }

                     if (!title && item.name) {
                         title = item.name;
                     }

                     if (!year && item.datePublished) {
                         const match = String(item.datePublished)
                             .match(/^(18|19|20|21)\d{2}/);

                         if (match) year = match[0];
                     }
                 }
             } catch (_) {
                 // Ignore invalid JSON-LD.
             }
         }

         // Additional fallback for IMDb's year link.
         if (!year) {
             const yearElement = document.querySelector(
                 '[data-testid="hero-title-block__metadata"] a'
             );

             const match = yearElement?.textContent.match(
                 /\b(18|19|20|21)\d{2}\b/
             );

             if (match) year = match[0];
         }

         return { title, year };
     }

     function makeElement(tag, className, text) {
         const el = document.createElement(tag);

         if (className) el.className = className;
         if (text !== undefined) el.textContent = text;

         return el;
     }

     function createToolbar() {
         const host = document.createElement('div');
         host.id = BAR_ID;

         host.style.cssText = `
             display: block;
             position: relative;
             z-index: 2147483647;
             width: 100%;
             box-sizing: border-box;
         `;

         const shadow = host.attachShadow({ mode: 'open' });

         const style = document.createElement('style');

         style.textContent = `
             * {
                 box-sizing: border-box;
             }

             .toolbar {
                 background: #171b22;
                 color: #f2f4f8;
                 border-bottom: 2px solid #f5c518;
                 padding: 12px 22px;
                 font: 14px Arial, sans-serif;
                 box-shadow: 0 3px 14px #0006;
             }

             .heading {
                 font-weight: 700;
                 color: #f5c518;
                 margin-bottom: 10px;
                 font-size: 14px;
             }

             .row {
                 display: flex;
                 align-items: center;
                 gap: 9px;
                 margin: 6px 0;
             }

             .field {
                 flex: 1;
                 min-width: 0;
                 background: #272d37;
                 color: white;
                 border: 1px solid #47505d;
                 border-radius: 5px;
                 padding: 9px 11px;
                 font: 13px Consolas, monospace;
             }

             button {
                 flex-shrink: 0;
                 background: #f5c518;
                 color: #111;
                 border: none;
                 border-radius: 5px;
                 padding: 10px 15px;
                 min-width: 110px;
                 font-weight: bold;
                 cursor: pointer;
             }

             button:hover {
                 background: #ffe16a;
             }

             button:disabled {
                 opacity: .5;
                 cursor: default;
             }

             @media (max-width: 650px) {
                 .toolbar {
                     padding: 10px;
                 }

                 .row {
                     flex-wrap: wrap;
                 }

                 .field {
                     flex-basis: 100%;
                     order: -1;
                 }

                 button {
                     flex: 1;
                     min-width: 0;
                 }
             }
         `;

         const toolbar = makeElement('div', 'toolbar');

         const heading = makeElement(
             'div',
             'heading',
             'IMDb → Jellyfin Folder Name'
         );

         toolbar.append(heading);

         function addRow(buttonText) {
             const row = makeElement('div', 'row');

             const input = makeElement('input', 'field');
             input.type = 'text';
             input.readOnly = true;

             // Allow manual selection and Ctrl+C.
             input.addEventListener('focus', () => input.select());
             input.addEventListener('click', () => input.select());

             function createCopyButton() {
                 const button = makeElement(
                     'button',
                     '',
                     buttonText
                 );

                 button.addEventListener('click', () => {
                     if (!input.value || button.disabled) return;

                     GM_setClipboard(input.value, 'text');

                     button.textContent = 'Copied!';

                     setTimeout(() => {
                         button.textContent = buttonText;
                     }, 1200);
                 });

                 return button;
             }

             const leftButton = createCopyButton();
             const rightButton = createCopyButton();

             // Button | Text field | Button
             row.append(leftButton, input, rightButton);

             toolbar.append(row);

             return {
                 input,
                 leftButton,
                 rightButton
             };
         }

         const idRow = addRow('Copy ID');
         const folderRow = addRow('Copy String');

         shadow.append(style, toolbar);

         return {
             host,
             idRow,
             folderRow
         };
     }

     function update() {
         const imdbId = getImdbId();

         if (!imdbId || !document.body) {
             if (ui?.host.isConnected) {
                 ui.host.remove();
             }
             ui = null;
             lastState = '';
             return;
         }

         // Insert toolbar before IMDb's content.
         if (!ui || !ui.host.isConnected) {
             ui = createToolbar();
             document.body.prepend(ui.host);
             lastState = '';
         }

         const { title, year } = getMetadata();

         const folderName = title && year
             ? `${cleanTitle(title)} (${year}) [imdbid-${imdbId}]`
             : '';

         const state = `${imdbId}|${folderName}`;

         if (state === lastState) return;
         lastState = state;

         // Update IMDb ID.
         ui.idRow.input.value = imdbId;

         ui.idRow.leftButton.disabled = false;
         ui.idRow.rightButton.disabled = false;

         // Update Jellyfin folder name.
         ui.folderRow.input.value = folderName ||
             'Waiting for IMDb title and year...';

         // Disable both folder buttons until metadata is available.
         ui.folderRow.leftButton.disabled = !folderName;
         ui.folderRow.rightButton.disabled = !folderName;
     }

     // Check periodically for IMDb's dynamic navigation.
     update();
     setInterval(update, 1200);

 })();
