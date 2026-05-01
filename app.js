/* PixelVault App v3 — Mobile Optimized */
let allImages = [], allFolders = [], currentView = 'grid', curImgIdx = -1, currentFolderId = null, selectedFiles = [];
let bulkMode = false, bulkSelected = new Set(), favFilter = false, unlockedImages = {}, slideshowTimer = null, slideshowActive = false, zoomLevel = 1, searchTimeout = null;
let seqBuf = [], seqTimer = null; const SEQ_CODE = ['0', '0', '0', '0'];
let ctxType = null, ctxId = null, ctxData = null, renameId = null, renameType = null, lockId = null, verifyId = null, verifyCb = null, moveIds = [];
let safeLinkItemId = null;
let safeLinkItemType = 'image';
let undoStack = [], redoStack = []; // Undo/Redo history
let videoSoundEnabled = localStorage.getItem('pvVideoSound') === '1';
let proxyEmbedsEnabled = localStorage.getItem('pvProxyEmbeds') === '1';

// === Mobile Detection (cached once) ===
const isMobile = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const isSmallScreen = window.innerWidth <= 768;
if (isMobile || isSmallScreen) document.documentElement.classList.add('is-mobile');

let currentUser = { id: null, username: null };
let isAdmin = localStorage.getItem('isAdmin') === 'true';

// === Admin Fetch Interceptor & DevTools Trap ===
const originalFetch = window.fetch;
window.fetch = async function (...args) {
    if (typeof args[0] === 'string' && args[0].startsWith('/api/')) {
        args[1] = args[1] || {};
        args[1].headers = args[1].headers || {};
        if (isAdmin) args[1].headers['x-admin'] = 'true';
        if (currentUser && currentUser.username) args[1].headers['x-username'] = currentUser.username;
    }
    try {
        const res = await originalFetch.apply(this, args);
        if (res.status === 403) {
            const clone = res.clone();
            const data = await clone.json().catch(() => ({}));
            if (data.blocked) {
                const o = document.getElementById('blockOverlay');
                if (o) { o.style.display = 'flex'; document.getElementById('blockReasonText').innerText = data.reason || 'You have been blocked by the Admin.'; }
            } else if (data.frozen) {
                const f = document.getElementById('freezeBanner');
                if (f) { f.style.display = 'block'; setTimeout(() => f.style.display = 'none', 4000); }
            }
        }
        return res;
    } catch (e) { throw e; }
};

function getResLabel(w, h) {
    if (!w || !h) return '';
    const res = Math.max(w, h);
    if (res >= 7680) return '8K';
    if (res >= 3840) return '4K';
    if (res >= 2560) return '2K';
    if (res >= 1920) return '1080p';
    if (res >= 1280) return '720p';
    return '';
}

async function initUser() {
    let saved = localStorage.getItem('pvUser');
    if (saved) {
        currentUser = JSON.parse(saved);
        if (document.getElementById('usernameInput')) document.getElementById('usernameInput').value = currentUser.username;
    } else {
        try {
            const r = await fetch('/api/users/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
            const d = await r.json();
            if (d.success) {
                currentUser = { id: d.id, username: d.username };
                localStorage.setItem('pvUser', JSON.stringify(currentUser));
                if (document.getElementById('usernameInput')) document.getElementById('usernameInput').value = currentUser.username;
            }
        } catch (e) { }
    }
}

async function changeUsername() {
    const nw = document.getElementById('usernameInput').value.trim();
    if (!nw) return;
    try {
        if (!currentUser.id) return toast('User not initialized', 'error');
        const r = await fetch(`/api/users/${currentUser.id}/rename`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: nw })
        });
        const d = await r.json();
        if (d.success) {
            currentUser.username = d.username;
            localStorage.setItem('pvUser', JSON.stringify(currentUser));
            toast('Username updated!', 'success');
            loadImages();
            loadFolders();
        } else {
            toast(d.error || 'Failed to update username', 'error');
        }
    } catch (e) {
        toast('Error updating username', 'error');
    }
}

const getDevice = () => /Mobile|Android|iP(hone|od|ad)/i.test(navigator.userAgent) ? 'Mobile' : 'Laptop/Desktop';

// === Smart URL-to-Embed Converter ===
function toEmbedUrl(url) {
    if (!url) return url;
    try {
        const u = new URL(url);
        const host = u.hostname.replace('www.', '');
        // YouTube
        if (host === 'youtube.com' && u.searchParams.get('v')) return `https://www.youtube.com/embed/${u.searchParams.get('v')}`;
        if (host === 'youtu.be') return `https://www.youtube.com/embed${u.pathname}`;
        // Vimeo
        if (host === 'vimeo.com' && /^\/\d+/.test(u.pathname)) return `https://player.vimeo.com/video${u.pathname}`;
        // Dailymotion
        if (host === 'dailymotion.com' && u.pathname.startsWith('/video/')) return `https://www.dailymotion.com/embed/video/${u.pathname.split('/video/')[1].split('_')[0]}`;
        // PornHub
        if (host === 'pornhub.com' && u.searchParams.get('viewkey')) return `https://www.pornhub.com/embed/${u.searchParams.get('viewkey')}`;
        // XVideos
        if (host === 'xvideos.com' && /^\/video/.test(u.pathname)) { const vid = u.pathname.match(/\/video\.?(\w+)/); if (vid) return `https://www.xvideos.com/embedframe/${vid[1]}`; }
        // xHamster
        if (host === 'xhamster.com' && u.pathname.includes('/videos/')) { const m = u.pathname.match(/videos\/.*?-(\d+)$/); if (m) return `https://xhamster.com/xembed.php?video=${m[1]}`; }
        // RedTube
        if (host === 'redtube.com' && /^\/\d+/.test(u.pathname)) return `https://embed.redtube.com/?id=${u.pathname.replace('/', '')}`;
        // SpankBang
        if (host === 'spankbang.com' && u.pathname.includes('/video/')) { const vid = u.pathname.split('/')[1]; if (vid) return `https://spankbang.com/${vid}/embed/`; }
        // Twitch
        if (host === 'twitch.tv') return `https://player.twitch.tv/?channel=${u.pathname.replace('/', '')}&parent=${location.hostname}`;
        // If already an embed or direct media
        if (u.pathname.includes('/embed') || u.pathname.endsWith('.mp4') || u.pathname.endsWith('.webm') || u.pathname.endsWith('.m3u8')) return url;
    } catch (e) { }
    return url;
}

function isEmbeddable(url) {
    if (!url) return false;
    try {
        const u = new URL(url);
        const host = u.hostname.replace('www.', '');
        const p = u.pathname;
        const q = u.search;

        if (host === 'youtube.com' && q.includes('v=')) return true;
        if (host === 'youtu.be') return true;
        if (host === 'vimeo.com' && /^\/\d+/.test(p)) return true;
        if (host === 'dailymotion.com' && p.startsWith('/video/')) return true;
        if (host === 'pornhub.com' && q.includes('viewkey=')) return true;
        if (host === 'xvideos.com' && (p.startsWith('/video') || p.includes('/embed'))) return true;
        if (host === 'xhamster.com' && (p.includes('/videos/') || p.includes('/xembed'))) return true;
        if (host === 'redtube.com' && /^\/\d+/.test(p)) return true;
        if (host === 'spankbang.com' && p.includes('/video/')) return true;
        if (host === 'twitch.tv' && !p.includes('/directory')) return true;

        if (p.includes('/embed') || p.includes('/iframe') || host.includes('player.') || host.includes('mediadelivery.')) return true;

        return false;
    } catch (e) {
        return ['iframe', 'embed', 'player.', 'mediadelivery.net'].some(x => url.includes(x));
    }
}

document.addEventListener('DOMContentLoaded', () => {
    initUser();
    const srch = document.getElementById('searchInput'); if (srch) srch.value = '';
    loadSettings(); loadFolders(); loadImages(); loadStats();
    setupUploadZone(); setupSearch(); setupKeys(); setupCtxMenu();
    setupColorPicks(); setupGlobalDrop(); setupEnterKeys(); setupModalCloses();
    updateAIVisibility();

    if (isAdmin) {
        const bdg = document.getElementById('adminBadge');
        if (bdg) bdg.style.display = 'inline';
    }

    let logoClicks = 0;
    document.getElementById('logoGroup').addEventListener('click', () => {
        if (window.innerWidth <= 768) return; // App is too laggy on mobile, disabling secret activation
        logoClicks++;
        if (logoClicks >= 10 && !isAdmin) {
            isAdmin = true;
            localStorage.setItem('isAdmin', 'true');
            document.getElementById('adminBadge').style.display = 'inline';
            toast('Admin Mode Activated! ⭐', 'success');
            loadImages(); loadFolders();
        }
    });

    document.getElementById('adminBadge').addEventListener('click', (e) => {
        e.stopPropagation();
        openAdminPanel();
    });

    setInterval(async () => {
        try {
            const res = await fetch('/api/online_count');
            const data = await res.json();
            const el = document.getElementById('onlineCountNum');
            if (el) el.textContent = data.count || 0;
        } catch (e) { }
    }, isMobile ? 60000 : 15000);

    // Initial fetch
    fetch('/api/online_count').then(r => r.json()).then(d => {
        const el = document.getElementById('onlineCountNum');
        if (el) el.textContent = d.count || 0;
    }).catch(e => { });

    // === WebSocket Live Updates ===
    function connectWS() {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${protocol}//${window.location.host}`);
        
        ws.onmessage = (event) => {
            try {
                const msg = JSON.parse(event.data);
                if (msg.type === 'update') {
                    // Refresh UI components automatically on any data change
                    loadImages();
                    loadFolders();
                    loadStats();
                }
                if (msg.type === 'live_upload' || msg.type === 'live_delete') {
                    loadLiveUploadsSection();
                    if (document.getElementById('liveUploadModal') && document.getElementById('liveUploadModal').classList.contains('active')) {
                        loadLiveUploads();
                    }
                }
            } catch (err) { console.error('WS msg error:', err); }
        };

        ws.onclose = () => {
            // Reconnect after 3 seconds if connection drops
            setTimeout(connectWS, 3000);
        };
    }
    connectWS();
});

// === Modal helpers ===
function openModal(id) { document.getElementById(id).classList.add('active'); document.body.style.overflow = 'hidden'; }
function closeModal(id) { document.getElementById(id).classList.remove('active'); document.body.style.overflow = ''; if (id === 'lightboxModal') { stopVideoTracking(); stopSlideshow(); const lbv = document.getElementById('lightboxVideo'); if (lbv) lbv.pause(); const lbf = document.getElementById('lightboxIframe'); if (lbf) lbf.src = ''; } }
function closeTopModal() { const ms = ['safeLinkModal', 'trackingModal', 'infoModal', 'vaultModal', 'shortcutsModal', 'cloudModal', 'moveModal', 'verifyModal', 'lockModal', 'newFolderModal', 'renameModal', 'lightboxModal', 'uploadModal', 'liveUploadModal']; for (const id of ms) { const el = document.getElementById(id); if (el && el.classList.contains('active')) { closeModal(id); return; } } hideCtx(); }
function setupModalCloses() { ['uploadModal', 'lightboxModal', 'renameModal', 'newFolderModal', 'lockModal', 'verifyModal', 'moveModal', 'shortcutsModal', 'vaultModal', 'cloudModal', 'infoModal', 'trackingModal', 'safeLinkModal', 'liveUploadModal'].forEach(id => { const el = document.getElementById(id); if (el) el.addEventListener('click', e => { if (e.target.id === id) closeModal(id); }); }); }
function setupEnterKeys() { ['renameInput', 'newFolderInput', 'lockPwInput', 'verifyPwInput'].forEach((id, i) => { document.getElementById(id).addEventListener('keydown', e => { if (e.key === 'Enter') [submitRename, createFolder, submitLock, submitVerify][i](); }); }); }

// === Keys ===
function setupKeys() {
    document.addEventListener('keydown', e => {
        const t = e.target.tagName; if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT') return;
        // Ctrl+Z Undo, Ctrl+Y Redo
        if (e.ctrlKey && e.key === 'z') { e.preventDefault(); performUndo(); return; }
        if (e.ctrlKey && e.key === 'y') { e.preventDefault(); performRedo(); return; }
        seqBuf.push(e.key); if (seqBuf.length > 4) seqBuf.shift(); clearTimeout(seqTimer); seqTimer = setTimeout(() => seqBuf = [], 2000);
        if (seqBuf.length === 4 && seqBuf.every((k, i) => k === SEQ_CODE[i])) { seqBuf = []; openVault(); }
        if (e.key === 'Escape') closeTopModal(); if (e.key === '?') showShortcutsPanel(); if (e.key === 'u' || e.key === 'U') openUploadModal();
        if (e.key === 's') { document.getElementById('searchInput').focus(); e.preventDefault(); }
        if (e.key === 'b' || e.key === 'B') toggleBulkMode(); if (e.key === 'f') toggleFavFilter(); if (e.key === 'n' || e.key === 'N') openNewFolderModal();
        const lb = document.getElementById('lightboxModal'); if (lb.classList.contains('active')) {
            if (e.key === 'ArrowLeft') navigateImage(-1); if (e.key === 'ArrowRight') navigateImage(1);
            if (e.key === ' ') { e.preventDefault(); toggleSlideshow(); }
            if (e.key === '+' || e.key === '=') { zoomLevel = Math.min(5, zoomLevel + 0.3); applyZoom(); }
            if (e.key === '-') { zoomLevel = Math.max(0.5, zoomLevel - 0.3); applyZoom(); }
        }
    });
}

// === Undo / Redo ===
function pushUndo(action) { undoStack.push(action); redoStack = []; if (undoStack.length > 30) undoStack.shift(); }
async function performUndo() {
    if (!undoStack.length) { toast('Nothing to undo', 'info'); return; }
    const action = undoStack.pop(); redoStack.push(action);
    if (action.type === 'delete') { await fetch(`/api/vault/${action.id}/restore`, { method: 'PUT' }); toast('Undo: Restored item', 'success'); loadImages(); loadStats(); }
    if (action.type === 'move') { await fetch(`/api/images/${action.id}/move`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder_id: action.prevFolder || null }) }); toast('Undo: Moved back', 'success'); loadImages(); loadFolders(); }
    if (action.type === 'favorite') { await fetch(`/api/images/${action.id}/favorite`, { method: 'PUT' }); toast('Undo: Toggled favorite', 'success'); loadImages(); }
}
async function performRedo() {
    if (!redoStack.length) { toast('Nothing to redo', 'info'); return; }
    const action = redoStack.pop(); undoStack.push(action);
    if (action.type === 'delete') { await fetch(`/api/images/${action.id}`, { method: 'DELETE' }); toast('Redo: Deleted item', 'info'); loadImages(); loadStats(); }
    if (action.type === 'move') { await fetch(`/api/images/${action.id}/move`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder_id: action.newFolder || null }) }); toast('Redo: Moved item', 'success'); loadImages(); loadFolders(); }
    if (action.type === 'favorite') { await fetch(`/api/images/${action.id}/favorite`, { method: 'PUT' }); toast('Redo: Toggled favorite', 'success'); loadImages(); }
}

// === Global drag to upload ===
function setupGlobalDrop() {
    let dragC = 0; const ov = document.getElementById('globalDropOverlay');
    document.addEventListener('dragenter', e => { if (e.dataTransfer.types.includes('Files')) { dragC++; ov.classList.add('active'); } });
    document.addEventListener('dragleave', () => { dragC--; if (dragC <= 0) { dragC = 0; ov.classList.remove('active'); } });
    document.addEventListener('dragover', e => e.preventDefault());
    document.addEventListener('drop', e => {
        e.preventDefault(); dragC = 0; ov.classList.remove('active');
        if (e.dataTransfer.files.length && e.dataTransfer.files[0].type.startsWith('image/')) {
            if (!document.getElementById('uploadModal').classList.contains('active')) openUploadModal();
            handleFiles(e.dataTransfer.files);
        }
    });
}

// === Video Meta Injector (duration + resolution on card) ===
function injectVideoMeta(vid, id) {
    const d = vid.duration;
    let dur = '';
    if (d && !isNaN(d) && d !== Infinity) {
        let m = Math.floor(d / 60); let s = Math.floor(d % 60).toString().padStart(2, '0');
        dur = `${m}:${s}`;
    }
    let resText = '';
    if (vid.videoWidth) {
        if (vid.videoWidth >= 3840) resText = '4K';
        else if (vid.videoWidth >= 2560) resText = '2K';
        else if (vid.videoWidth >= 1920) resText = '1080p';
        else if (vid.videoWidth >= 1280) resText = '720p';
        else resText = '480p';
    }
    const card = document.querySelector(`.image-card[data-id="${id}"]`);
    if (!card) return;
    const meta = card.querySelector('.card-meta');
    if (meta && !meta.classList.contains('injected-meta')) {
        meta.classList.add('injected-meta');
        if (dur) meta.innerHTML = `<span style="font-weight:bold;color:#ef4444;">${dur}</span>` + meta.innerHTML;
        if (resText) meta.innerHTML = `<span style="font-weight:bold;color:#a855f7;background:rgba(168, 85, 247, 0.15);padding:1px 5px;border-radius:4px;font-size:0.6rem;">${resText}</span>` + meta.innerHTML;
    }
}

// === Stats ===
async function loadStats() {
    try {
        const r = await fetch('/api/stats');
        if (!r.ok) return;
        const s = await r.json();
        document.getElementById('statImages').textContent = s.totalImages + (s.totalVideos > 0 ? ` + ${s.totalVideos} Videos` : '');
        if (document.getElementById('statWebsites')) document.getElementById('statWebsites').textContent = s.totalWebsites || 0;
        if (document.getElementById('statPDFs')) document.getElementById('statPDFs').textContent = s.totalPDFs || 0;
        document.getElementById('statSize').textContent = fmtSize(s.totalSize);
        document.getElementById('statViews').textContent = fmtNum(s.totalViews); document.getElementById('statDownloads').textContent = fmtNum(s.totalDownloads);
    } catch (e) { }
}

// === Folders ===
async function loadFolders() { try { const r = await fetch('/api/folders'); if (!r.ok) return; allFolders = await r.json(); renderFolders(); populateUploadFolderSel(); } catch (e) { } }
function renderFolders() {
    const sec = document.getElementById('foldersSection'); const grid = document.getElementById('foldersGrid');
    sec.style.display = currentFolderId ? 'none' : 'block'; grid.innerHTML = '';
    allFolders.forEach((f, i) => {
        const c = document.createElement('div'); c.className = 'folder-card'; if (!isMobile) c.style.animationDelay = `${i * .04}s`;
        c.setAttribute('data-folder-id', f.id);

        // --- Drag and Drop Logic to Folder ---
        c.addEventListener('dragover', e => {
            e.preventDefault();
            if (!f.has_password) c.classList.add('drag-hover');
        });
        c.addEventListener('dragleave', e => {
            e.preventDefault();
            c.classList.remove('drag-hover');
        });
        c.addEventListener('drop', e => {
            e.preventDefault();
            c.classList.remove('drag-hover');
            if (f.has_password) {
                toast('Cannot drop into locked folder', 'error');
                return;
            }
            const cardId = e.dataTransfer.getData('text/plain');
            if (cardId) {
                const img = allImages.find(x => x.id === cardId);
                if (img && img.has_password && !unlockedImages[img.id]) {
                    toast('Cannot move locked image. Unlock first.', 'error');
                    return;
                }
                moveItemToFolder(cardId, f.id, f.name);
            }
        });
        // ------------------------------------

        let prev = '';
        if (f.has_password) prev = '<div class="folder-preview" style="background: rgba(10,10,18,0.93); display: flex; align-items: center; justify-content: center;"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="color:var(--t3); opacity:0.5;"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></div>';
        else if (f.previews && f.previews.length) {
            prev = '<div class="folder-preview">';
            for (let j = 0; j < 4; j++) {
                if (f.previews[j]) {
                    const p = f.previews[j];
                    if (p.tags && p.tags.includes('VIDEO')) {
                        const vUrl = p.original_name || p.cloud_url;
                        if (isEmbeddable(vUrl)) {
                            prev += `<div style="display:flex;align-items:center;justify-content:center;background:#000;"><svg width="24" height="24" viewBox="0 0 24 24" fill="rgba(99,102,241,0.7)"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg></div>`;
                        } else {
                            const vs = encodeURIComponent(vUrl);
                            prev += `<video src="/api/proxy/video?url=${vs}#t=0.1" preload="metadata" muted playsinline></video>`;
                        }
                    } else {
                        prev += `<img src="/api/raw/${p.id}" loading="lazy"/>`;
                    }
                } else {
                    prev += '<div class="folder-preview-ph"></div>';
                }
            }
            prev += '</div>';
        }
        c.innerHTML = `<div class="folder-card-top"><div class="folder-card-icon" style="background:${f.color}22;color:${f.color}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg></div>${f.has_password ? '<div class="folder-lock"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></div>' : ''}</div><div class="folder-card-name" title="${esc(f.name)}">${esc(f.name)}</div><div class="folder-card-meta">${f.image_count} images</div>${prev}`;
        c.addEventListener('click', () => { if (f.has_password && !isAdmin) { openVerifyForFolder(f.id, f.name); } else navigateToFolder(f.id, f.name); });
        c.addEventListener('contextmenu', e => showCtx(e, 'folder', f.id, f)); 
        
        let fTouchHoldTimer = null;
        let fTouchHoldFired = false;
        let fTouchStartX = 0;
        let fTouchStartY = 0;
        c.addEventListener('touchstart', e => {
            fTouchHoldFired = false;
            if (e.touches && e.touches.length > 0) {
                fTouchStartX = e.touches[0].clientX;
                fTouchStartY = e.touches[0].clientY;
            }
            fTouchHoldTimer = setTimeout(() => {
                fTouchHoldFired = true;
                if (isMobile) {
                    showCtx({ preventDefault: () => {}, stopPropagation: () => {}, clientX: fTouchStartX, clientY: fTouchStartY }, 'folder', f.id, f);
                }
            }, 600);
        }, { passive: false });
        c.addEventListener('touchend', e => {
            clearTimeout(fTouchHoldTimer);
            if (fTouchHoldFired) {
                if (e.cancelable) e.preventDefault();
                fTouchHoldFired = false;
            }
        });
        c.addEventListener('touchmove', e => {
            if (!fTouchHoldTimer) return;
            if (e.touches && e.touches.length > 0) {
                const dx = Math.abs(e.touches[0].clientX - fTouchStartX);
                const dy = Math.abs(e.touches[0].clientY - fTouchStartY);
                if (dx > 10 || dy > 10) {
                    clearTimeout(fTouchHoldTimer);
                    fTouchHoldTimer = null;
                }
            }
        }, { passive: true });
        
        grid.appendChild(c);
    });
}
function navigateToFolder(id, name) { currentFolderId = id; updBreadcrumb(name); loadImages(); document.getElementById('foldersSection').style.display = 'none'; }
function navigateToRoot() { currentFolderId = null; resetBreadcrumb(); loadFolders(); loadImages(); }
function updBreadcrumb(n) { document.getElementById('breadcrumb').innerHTML = `<button class="bc-item" onclick="navigateToRoot()"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9,22 9,12 15,12 15,22"/></svg> Gallery</button><span class="bc-sep">/</span><button class="bc-item active">${esc(n)}</button>`; }
function resetBreadcrumb() { document.getElementById('breadcrumb').innerHTML = `<button class="bc-item active" onclick="navigateToRoot()"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9,22 9,12 15,12 15,22"/></svg> Gallery</button>`; }
function openNewFolderModal() { openModal('newFolderModal'); setTimeout(() => document.getElementById('newFolderInput').focus(), 100); }
function setupColorPicks() { document.querySelectorAll('#folderColorPicks .cpk').forEach(el => { el.addEventListener('click', () => { document.querySelectorAll('#folderColorPicks .cpk').forEach(e => e.classList.remove('active')); el.classList.add('active'); }); }); }
async function createFolder() {
    const n = document.getElementById('newFolderInput').value.trim(); if (!n) return; const ac = document.querySelector('#folderColorPicks .cpk.active'); const c = ac ? ac.dataset.color : '#6366f1';
    await fetch('/api/folders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: n, color: c, uploader_name: currentUser.username }) }); toast('Folder created', 'success'); closeModal('newFolderModal'); document.getElementById('newFolderInput').value = ''; loadFolders();
}
function populateUploadFolderSel() { const s = document.getElementById('uploadFolderSelect'); s.innerHTML = '<option value="">Root</option>'; allFolders.forEach(f => s.innerHTML += `<option value="${f.id}">${esc(f.name)}</option>`); if (currentFolderId) s.value = currentFolderId; }
function openVerifyForFolder(id, name) { verifyId = id; verifyCb = () => navigateToFolder(id, name); document.getElementById('verifyPwInput').value = ''; document.getElementById('verifyErr').classList.remove('show'); openModal('verifyModal'); }

// === Images ===
async function loadImages() {
    const sort = document.getElementById('sortSelect').value; const search = document.getElementById('searchInput').value; const g = document.getElementById('gallery'); const em = document.getElementById('emptyState');
    const skelCount = isMobile ? 2 : 6;
    g.innerHTML = ''; for (let i = 0; i < skelCount; i++)g.innerHTML += '<div class="skel"><div class="skel-img"></div><div class="skel-t"></div><div class="skel-m"></div></div>';
    try {
        const mdFilter = window.currentMediaType || 'all';
        let url = `/api/images?sort=${sort}&search=${encodeURIComponent(search)}&mediaType=${mdFilter}`; if (currentFolderId) url += `&folder_id=${currentFolderId}`; else if (!search) url += '&folder_id=root'; if (favFilter) url += '&favorites=1';
        const r = await fetch(url);
        if (!r.ok) { const errText = await r.text(); g.innerHTML = '<p style="text-align:center;color:var(--t3);padding:40px">Failed to load gallery</p>'; return; }
        allImages = await r.json(); 
        
        const groupedImages = [];
        const pdfGroups = new Map();
        
        allImages.forEach(img => {
            if (img.tags && img.tags.includes('PDF_GROUP:')) {
                const groupMatch = img.tags.match(/PDF_GROUP:([^|]+)/);
                if (groupMatch) {
                    const groupId = groupMatch[1];
                    if (!pdfGroups.has(groupId)) {
                        const nameMatch = img.tags.match(/PDF_NAME:([^|]+)/);
                        const totalMatch = img.tags.match(/PDF_TOTAL:([^|]+)/);
                        pdfGroups.set(groupId, {
                            id: img.id, // Primary ID for selection/interaction
                            isVirtualPdf: true,
                            groupId: groupId,
                            display_name: nameMatch ? nameMatch[1] : 'PDF Document',
                            pageCount: totalMatch ? parseInt(totalMatch[1]) : 1,
                            firstPage: img,
                            uploader_name: img.uploader_name,
                            uploaded_at: img.uploaded_at,
                            tags: 'PDF_DOC',
                            size: img.size,
                            has_password: img.has_password,
                            color_label: img.color_label,
                            is_favorite: img.is_favorite
                        });
                        groupedImages.push(pdfGroups.get(groupId));
                    } else {
                        pdfGroups.get(groupId).size += img.size;
                    }
                } else {
                    groupedImages.push(img);
                }
            } else {
                groupedImages.push(img);
            }
        });
        
        g.innerHTML = ''; em.style.display = groupedImages.length === 0 && !currentFolderId ? 'block' : 'none';
        const fragment = document.createDocumentFragment();
        groupedImages.forEach((img, idx) => fragment.appendChild(createCard(img, idx)));
        requestAnimationFrame(() => {
            g.appendChild(fragment);
        });
    } catch (e) { g.innerHTML = '<p style="text-align:center;color:var(--t3);padding:40px">Failed to load: ' + e.message + ' at ' + e.stack + '</p>'; }
}

function createCard(img, index) {
    const c = document.createElement('div'); c.className = 'image-card' + (bulkSelected.has(img.id) ? ' selected' : ''); if (!isMobile) c.style.animationDelay = `${index * .03}s`; c.setAttribute('data-id', img.id); c.draggable = !isMobile;
    
    // AI 18+ Detection
    const is18PlusGlobal = (img.tags && img.tags.includes('18+')) || (img.display_name && /18\+|porn|nsfw|adult|sex|nude/i.test(img.display_name)) || (img.original_name && /pornhub|xvideos|xhamster|redtube|spankbang|onlyfans|rule34|naughty|adult/i.test(img.original_name));
    if (is18PlusGlobal) {
        c.style.border = '1px solid rgba(239, 68, 68, 0.4)';
        c.style.boxShadow = '0 8px 30px rgba(239, 68, 68, 0.15)';
    }

    const isVideo = img.tags && img.tags.includes('VIDEO');
    const isPdf = img.isVirtualPdf;
    const isText = img.tags && img.tags.includes('TEXT');
    let displayMedia = '';
    const isLockedUI = img.has_password && !unlockedImages[img.id];
    const locked = isLockedUI && !isAdmin;
    const src = locked ? '' : `/api/raw/${img.id}` + (isLockedUI && isAdmin ? '?key=0000000000' : (unlockedImages[img.id] ? `?key=${encodeURIComponent(unlockedImages[img.id])}` : ''));
    const videoSrc = img.original_name || img.cloud_url;
    const useIframe = isEmbeddable(videoSrc);

    let embedSrc = '';
    if (isVideo) {
        embedSrc = toEmbedUrl(videoSrc);
        if (proxyEmbedsEnabled && useIframe) {
            embedSrc = `/api/proxy/embed?url=${encodeURIComponent(videoSrc)}`;
        }
    }

    if (locked) {
        displayMedia = `<div class="card-lock"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/><circle cx="12" cy="16" r="1"/></svg><span>Protected</span></div>`;
    } else if (isVideo && videoSrc) {
        const proxySrc = `/api/proxy/video?url=${encodeURIComponent(videoSrc)}`;
        if (useIframe) {
            displayMedia = `<div style="position:relative;width:100%;height:100%;"><iframe src="${embedSrc}" frameborder="0" style="width:100%;min-height:200px;max-height:50vh;pointer-events:none;background:#000;" allow="encrypted-media" allowfullscreen></iframe><div class="card-overlay"><div class="card-overlay-btns"><button class="co-btn" onclick="event.stopPropagation();copyLink('${img.id}')" title="Link"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg></button><button class="co-btn del" onclick="event.stopPropagation();deleteImage('${img.id}','${esc(img.display_name)}')" title="Delete"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3,6 5,6 21,6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button></div></div><div class="card-play-icon" style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);pointer-events:none;background:rgba(0,0,0,0.5);border-radius:50%;padding:10px;"><svg width="24" height="24" viewBox="0 0 24 24" fill="white"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg></div></div>`;
        } else {
            displayMedia = `<div style="position:relative;width:100%;height:100%;"><video src="${proxySrc}#t=0.1" preload="metadata" style="max-height:50vh; width:100%; object-fit:cover; display:block;" muted playsinline onloadedmetadata="injectVideoMeta(this, '${img.id}')"></video><div class="card-overlay"><div class="card-overlay-btns"><button class="co-btn" onclick="event.stopPropagation();copyLink('${img.id}')" title="Link"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg></button><button class="co-btn del" onclick="event.stopPropagation();deleteImage('${img.id}','${esc(img.display_name)}')" title="Delete"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3,6 5,6 21,6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button></div></div><div class="card-play-icon" style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);pointer-events:none;background:rgba(0,0,0,0.5);border-radius:50%;padding:10px;"><svg width="24" height="24" viewBox="0 0 24 24" fill="white"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg></div></div>`;
        }
    } else if (img.tags && img.tags.includes('WEBSITE')) {
        let wDomain = '';
        try { wDomain = new URL(img.original_name).hostname.replace('www.',''); } catch(e) { wDomain = 'website'; }
        const wFavicon = `https://www.google.com/s2/favicons?domain=${wDomain}&sz=128`;
        const wOgImg = img.cloud_url || wFavicon;
        
        let cardBg = is18PlusGlobal ? 'linear-gradient(135deg, #2a0808, #1a0505)' : '#1a1a24';
        let cardOverlayExtra = is18PlusGlobal ? '<div style="position:absolute;inset:0;box-shadow:inset 0 0 30px rgba(239,68,68,0.3);pointer-events:none;z-index:2;border-radius:10px;border:1px solid rgba(239,68,68,0.2);"></div>' : '';

        displayMedia = `<div style="position:relative;width:100%;height:100%;background:${cardBg};border-radius:10px;overflow:hidden;">
            <img src="${wOgImg}" style="width:100%;height:100%;object-fit:cover;opacity:${is18PlusGlobal ? '0.75' : '0.9'};${is18PlusGlobal ? 'filter:saturate(1.2);' : ''}" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';" />
            <div style="display:none; width:100%; height:100%; align-items:center; justify-content:center; flex-direction:column; background:var(--a1); color:#fff; font-size:1rem; font-weight:bold; word-break: break-all; padding: 20px; text-align: center; box-sizing: border-box;">
                <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-bottom:8px;"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
                ${esc(wDomain)}
            </div>
            ${cardOverlayExtra}
            <div class="card-overlay" style="z-index:4;"><div class="card-overlay-btns">
                <button class="co-btn" onclick="event.stopPropagation();copyWebsiteUrl('${img.id}')" title="Copy URL" style="background:rgba(16,185,129,0.2);border-color:rgba(16,185,129,0.4);"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg></button>
                <button class="co-btn" onclick="event.stopPropagation();copyLink('${img.id}')" title="Share Link"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg></button>
                <button class="co-btn del" onclick="event.stopPropagation();deleteImage('${img.id}','${esc(img.display_name)}')" title="Delete"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3,6 5,6 21,6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button>
            </div></div>
            <div style="position:absolute;top:8px;left:8px;pointer-events:none;z-index:5;display:flex;gap:6px;flex-wrap:wrap;">
                <div style="background:rgba(16,185,129,0.9);border-radius:6px;padding:3px 6px;font-size:0.6rem;font-weight:bold;color:#fff;display:flex;align-items:center;gap:4px;box-shadow:0 2px 8px rgba(0,0,0,0.4);border:1px solid rgba(255,255,255,0.1);">
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/></svg>WEBSITE
                </div>
                ${is18PlusGlobal ? `<div style="background:linear-gradient(135deg, #ef4444, #991b1b);border-radius:6px;padding:3px 6px;font-size:0.6rem;font-weight:900;color:#fff;display:flex;align-items:center;gap:4px;box-shadow:0 2px 10px rgba(239,68,68,0.6), inset 0 0 0 1px rgba(255,255,255,0.2);letter-spacing:0.5px;">
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>18+ NSFW
                </div>` : ''}
            </div>
            <!-- Website Favicon at the bottom right -->
            <div style="position:absolute;bottom:8px;right:8px;z-index:5;pointer-events:none;">
                <div style="width:28px;height:28px;border-radius:8px;background:rgba(15,15,25,0.85);backdrop-filter:blur(10px);display:flex;align-items:center;justify-content:center;border:1px solid rgba(255,255,255,0.15);box-shadow:0 4px 12px rgba(0,0,0,0.6);">
                    <img src="${wFavicon}" style="width:16px;height:16px;object-fit:contain;border-radius:3px;" />
                </div>
            </div>
        </div>`;
    } else if (isPdf) {
        const proxySrc = locked ? '' : `/api/raw/${img.firstPage.id}` + (isLockedUI && isAdmin ? '?key=0000000000' : (unlockedImages[img.id] ? `?key=${encodeURIComponent(unlockedImages[img.id])}` : ''));
        displayMedia = `<div style="position:relative;width:100%;height:100%;background:#1e1e2d;display:flex;align-items:center;justify-content:center;overflow:hidden;">
            <img src="${proxySrc}" style="width:100%;height:100%;object-fit:cover;opacity:0.85;" />
            <div style="position:absolute; inset:0; background:linear-gradient(to top, rgba(0,0,0,0.6), transparent);"></div>
            <div class="card-overlay"><div class="card-overlay-btns"><button class="co-btn" onclick="event.stopPropagation();downloadPdfGroup('${img.groupId}', 100)" title="Download PDF"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7,10 12,15 17,10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></button><button class="co-btn del" onclick="event.stopPropagation();deletePdf('${img.groupId}', '${esc(img.display_name)}')" title="Delete"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3,6 5,6 21,6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button></div></div>
            <div class="card-play-icon" style="position:absolute;bottom:10px;right:10px;pointer-events:none;background:rgba(239,68,68,0.9);border-radius:8px;padding:4px 8px;font-size:0.65rem;font-weight:bold;color:#fff;display:flex;align-items:center;">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px;"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14,2 14,8 20,8"/></svg>${img.pageCount} Pages
            </div>
        </div>`;
    } else if (isText) {
        const textSrc = locked ? '' : `/api/raw/${img.id}` + (isLockedUI && isAdmin ? '?key=0000000000' : (unlockedImages[img.id] ? `?key=${encodeURIComponent(unlockedImages[img.id])}` : ''));
        displayMedia = `<div style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;background:linear-gradient(135deg, #1e293b, #0f172a);color:#e2e8f0;padding:20px;box-sizing:border-box;text-align:center;word-break:break-word;">
            <div>
                <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#60a5fa" stroke-width="1.5" style="margin-bottom:10px;">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                    <polyline points="14 2 14 8 20 8"/>
                    <line x1="16" y1="13" x2="8" y2="13"/>
                    <line x1="16" y1="17" x2="8" y2="17"/>
                    <polyline points="10 9 9 9 8 9"/>
                </svg>
                <div style="font-weight:600;font-size:0.9rem;">${esc(img.display_name)}</div>
            </div>
            <div class="card-overlay"><div class="card-overlay-btns"><button class="co-btn" onclick="event.stopPropagation();downloadImage('${img.id}')" title="Download"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7,10 12,15 17,10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></button><button class="co-btn" onclick="event.stopPropagation();copyLink('${img.id}')" title="Link"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg></button><button class="co-btn del" onclick="event.stopPropagation();deleteImage('${img.id}','${esc(img.display_name)}')" title="Delete"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3,6 5,6 21,6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button></div></div>
        </div>`;
    } else {
        displayMedia = `<img src="${src}" alt="${esc(img.display_name)}" loading="lazy"/><div class="card-overlay"><div class="card-overlay-btns"><button class="co-btn" onclick="event.stopPropagation();downloadImage('${img.id}')" title="Download"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7,10 12,15 17,10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></button><button class="co-btn" onclick="event.stopPropagation();copyLink('${img.id}')" title="Link"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0 7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg></button><button class="co-btn del" onclick="event.stopPropagation();deleteImage('${img.id}','${esc(img.display_name)}')" title="Delete"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3,6 5,6 21,6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button></div></div>`;
    }

    let badges = ''; if (img.is_favorite) badges += `<span class="card-badge badge-fav"><svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1"><polygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26"/></svg></span>`;
    if (img.cloud_url && !isVideo && !isPdf && !(img.tags && img.tags.includes('WEBSITE'))) badges += `<span class="card-badge badge-cloud"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/></svg></span>`;
    if (img.has_password && isAdmin) badges += `<span class="card-badge" style="background:#ef4444" title="Password Protected (Bypassed)"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></span>`;
    if (is18PlusGlobal && !(img.tags && img.tags.includes('WEBSITE'))) badges += `<span class="card-badge" style="background:linear-gradient(135deg, #ef4444, #991b1b);font-weight:900;box-shadow:0 2px 10px rgba(239,68,68,0.6), inset 0 0 0 1px rgba(255,255,255,0.2);"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>18+ NSFW</span>`;
    
    const resLabel = getResLabel(img.width, img.height);
    const resBadge = resLabel ? `<small style="background:var(--a1);color:#fff;padding:1px 4px;border-radius:4px;font-size:0.55rem;margin-left:4px;font-weight:900;letter-spacing:0.3px;">${resLabel}</small>` : '';

    c.innerHTML = `<div class="bulk-check"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20,6 9,17 4,12"/></svg></div>${badges ? `<div class="card-badges">${badges}</div>` : ''}${img.color_label ? `<div class="card-color-dot" style="color:${img.color_label};background:${img.color_label}"></div>` : ''}<div class="card-img">${displayMedia}</div><div class="card-info"><div class="card-name" title="${esc(img.display_name)}">${esc(img.display_name)}</div><div class="card-meta"><span>${isPdf ? 'PDF (' + fmtSize(img.size) + ')' : img.tags && img.tags.includes('WEBSITE') ? 'Website Bookmark' : isText ? 'Text Note' : isVideo ? 'Video Link' : fmtSize(img.size)}</span>${img.width && !isText ? `<span>${img.width}×${img.height}${resBadge}</span>` : ''}<span>${timeAgo(img.uploaded_at)}</span><span>👤 ${esc(img.uploader_name || 'Anonymous')}</span></div></div>`;

    // --- Draggable state setup
    c.draggable = !isMobile;
    if (!isMobile) {
      c.addEventListener('dragstart', e => {
        if (locked) return e.preventDefault();
        e.dataTransfer.setData('text/plain', img.id);
        c.style.opacity = '0.5';
      });
      c.addEventListener('dragend', () => c.style.opacity = '1');
    }
    // -------------------------

    let touchHoldTimer = null;
    let touchHoldFired = false;
    let touchStartX = 0;
    let touchStartY = 0;
    c.addEventListener('touchstart', e => {
        if (bulkMode) return;
        touchHoldFired = false;
        if (e.touches && e.touches.length > 0) {
            touchStartX = e.touches[0].clientX;
            touchStartY = e.touches[0].clientY;
        }
        touchHoldTimer = setTimeout(() => {
            touchHoldFired = true;
            if (isMobile) {
                showCtx({ preventDefault: () => {}, stopPropagation: () => {}, clientX: touchStartX, clientY: touchStartY }, 'image', img.id, img);
            } else if (img.uploader_name === currentUser.username) {
                openSecretTrackingPanel(img.id);
            }
        }, isMobile ? 600 : 5000);
    }, { passive: false });
    c.addEventListener('touchend', e => {
        clearTimeout(touchHoldTimer);
        if (touchHoldFired) {
            if (e.cancelable) e.preventDefault();
            touchHoldFired = false;
        }
    });
    c.addEventListener('touchmove', e => {
        if (!touchHoldTimer) return;
        if (e.touches && e.touches.length > 0) {
            const dx = Math.abs(e.touches[0].clientX - touchStartX);
            const dy = Math.abs(e.touches[0].clientY - touchStartY);
            if (dx > 10 || dy > 10) {
                clearTimeout(touchHoldTimer);
                touchHoldTimer = null;
            }
        }
    }, { passive: true });

    c.addEventListener('click', e => { 
        if (bulkMode) { toggleBulkSel(img.id, c); return; } 
        if (locked) { openVerifyModal(img.id, key => { unlockedImages[img.id] = key; loadImages(); toast('Unlocked', 'success'); }); return; } 
        if (isPdf) { openPDFViewer(img.groupId, img.display_name); return; }
        if (img.tags && img.tags.includes('WEBSITE')) { copyWebsiteUrl(img.id); return; }
        openLightbox(index); 
    });
    c.addEventListener('contextmenu', e => showCtx(e, 'image', img.id, img));
    // Drag reorder (disabled on mobile for performance)
    if (!isMobile) {
      c.addEventListener('dragstart', e => { if (!bulkMode) { e.dataTransfer.setData('text/plain', img.id); c.classList.add('dragging'); } });
      c.addEventListener('dragend', () => c.classList.remove('dragging'));
      c.addEventListener('dragover', e => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; });
    }
    c.addEventListener('drop', e => { e.preventDefault(); const draggedId = e.dataTransfer.getData('text/plain'); if (draggedId && draggedId !== img.id) reorderImages(draggedId, img.id); });
    return c;
}

async function reorderImages(fromId, toId) {
    const ids = allImages.map(i => i.id); const fi = ids.indexOf(fromId), ti = ids.indexOf(toId); if (fi < 0 || ti < 0) return;
    ids.splice(fi, 1); ids.splice(ti, 0, fromId);
    await fetch('/api/images/reorder', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) }); loadImages();
}

// === Search ===
function setupSearch() { document.getElementById('searchInput').addEventListener('input', () => { clearTimeout(searchTimeout); searchTimeout = setTimeout(loadImages, 300); }); }

// === View ===
function setView(v) { currentView = v; document.getElementById('gridViewBtn').classList.toggle('active', v === 'grid'); document.getElementById('listViewBtn').classList.toggle('active', v === 'list'); document.getElementById('gallery').classList.toggle('list-view', v === 'list'); }
function setMediaType(type) { window.currentMediaType = type; document.querySelectorAll('#mediaTypeToggle .view-btn').forEach(b => b.classList.remove('active')); document.getElementById(`mt-${type}`).classList.add('active'); loadImages(); }
function updateGridSize(v) { document.getElementById('gallery').style.setProperty('--grid-size', v + 'px'); }
function toggleFavFilter() { favFilter = !favFilter; document.getElementById('favFilterBtn').classList.toggle('active', favFilter); loadImages(); }

// === Bulk ===
function toggleBulkMode() { bulkMode = !bulkMode; document.getElementById('bulkToggleBtn').classList.toggle('active', bulkMode); document.getElementById('bulkBar').classList.toggle('active', bulkMode); document.body.classList.toggle('bulk-mode', bulkMode); if (!bulkMode) { bulkSelected.clear(); document.querySelectorAll('.image-card.selected').forEach(c => c.classList.remove('selected')); updBulkCt(); } }
function toggleBulkSel(id, card) { if (bulkSelected.has(id)) { bulkSelected.delete(id); card.classList.remove('selected'); } else { bulkSelected.add(id); card.classList.add('selected'); } updBulkCt(); }
function updBulkCt() { document.getElementById('bulkCount').textContent = bulkSelected.size; }
function bulkSelectAll() { allImages.forEach(i => bulkSelected.add(i.id)); document.querySelectorAll('.image-card').forEach(c => c.classList.add('selected')); updBulkCt(); }
function bulkDeselectAll() { bulkSelected.clear(); document.querySelectorAll('.image-card.selected').forEach(c => c.classList.remove('selected')); updBulkCt(); }
async function bulkDelete() {
    if (!bulkSelected.size) return;
    const toDel = [...bulkSelected].filter(id => {
        const i = allImages.find(x => x.id === id);
        return isAdmin || (i && i.uploader_name === currentUser.username);
    });
    if (!toDel.length) return toast('No permission to delete selected items', 'error');
    if (toDel.length < bulkSelected.size) toast('Some skipped due to permissions', 'info');
    showConfirm('Delete Selected', `Remove ${toDel.length} images?`, async () => { await fetch('/api/bulk/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: toDel }) }); toast(`${toDel.length} removed`, 'info'); bulkSelected.clear(); updBulkCt(); loadImages(); loadStats(); });
}
function bulkDownload() { if (!bulkSelected.size) return; fetch('/api/bulk/download', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [...bulkSelected] }) }).then(r => r.blob()).then(b => { const u = URL.createObjectURL(b); const a = document.createElement('a'); a.href = u; a.download = 'pixelvault.zip'; a.click(); URL.revokeObjectURL(u); toast('Download started', 'success'); }); }
async function bulkFavorite() { if (!bulkSelected.size) return; await fetch('/api/bulk/favorite', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [...bulkSelected], value: true }) }); toast('Added to favorites', 'success'); loadImages(); }
function bulkMovePrompt() { if (!bulkSelected.size) return; moveIds = [...bulkSelected]; openMoveModal(); }

// === Context Menu ===
// === Context Menu ===
function setupCtxMenu() {
    document.addEventListener('click', e => {
        if (!e.target.closest('#contextMenu')) hideCtx();
    });
    document.addEventListener('contextmenu', e => { if (!e.target.closest('.image-card') && !e.target.closest('.folder-card') && !e.target.closest('.live-upload-card')) hideCtx(); });
}
function showCtx(e, type, id, data) {
    e.preventDefault(); e.stopPropagation(); ctxType = type; ctxId = id; ctxData = data; const m = document.getElementById('contextMenu');
    let html = `<div id="ctxUserHeader" style="padding: 8px 12px; font-size: 0.8rem; color: var(--t3); border-bottom: 1px solid var(--bdr); margin-bottom: 4px;" onclick="handleCtxHeaderClick('${id}', '${esc(data.uploader_name)}')">👤 ${esc(data.uploader_name || 'Anonymous')}</div>`;
    if (type === 'image') {
        const isWebsite = data.tags && data.tags.includes('WEBSITE');
        html += `${isWebsite ? `<button class="ctx-item" onclick="ctxAction('copywebsiteurl')" style="color:#10b981;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>Copy Website URL</button>` : `<button class="ctx-item" onclick="ctxAction('open')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>Open</button>`}
            <button class="ctx-item" onclick="ctxAction('info')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>Info</button>
            ${isWebsite ? '' : `
                <button class="ctx-item" onclick="ctxAction('download')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7,10 12,15 17,10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>Download ${data.groupId ? 'PDF' : '(Original)'}</button>
                <button class="ctx-item" onclick="ctxAction('${data.groupId ? 'download-compressed-pdf' : 'download-compressed'}')" style="color:#a78bfa;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v4m0 0l2-2m-2 2l-2-2M20 12v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4"/></svg>Compress & Download ${data.groupId ? 'PDF' : '(80%)'}</button>
            `}            <button class="ctx-item" onclick="ctxAction('copylink')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>Copy Share Link</button>
            ${isWebsite ? '' : data.cloud_url ? `<button class="ctx-item" onclick="ctxAction('copycloudlink')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/></svg>Copy ImageBB Link</button>` : `<button class="ctx-item" onclick="ctxAction('uploadcloud')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/></svg>Upload to Cloud</button>`}
            <button class="ctx-item" onclick="ctxAction('rename')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>Rename</button>
            <button class="ctx-item" onclick="ctxAction('fav')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26"/></svg>Favorite</button>
            <button class="ctx-item" onclick="ctxAction('moveto')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>Move</button>
            <button class="ctx-item" onclick="ctxAction('lock')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>${data.has_password ? 'Remove Password' : 'Set Password'}</button>
            ${isWebsite ? '' : `<button class="ctx-item" onclick="ctxAction('setwallpaper')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>Set Background</button>`}
            <div class="ctx-sep"></div><button class="ctx-item" onclick="ctxAction('color')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/></svg>Color <span class="ctx-colors"><span class="ctx-clr" onclick="event.stopPropagation();setColor('${id}','#ef4444')" style="background:#ef4444"></span><span class="ctx-clr" onclick="event.stopPropagation();setColor('${id}','#f59e0b')" style="background:#f59e0b"></span><span class="ctx-clr" onclick="event.stopPropagation();setColor('${id}','#22c55e')" style="background:#22c55e"></span><span class="ctx-clr" onclick="event.stopPropagation();setColor('${id}','#3b82f6')" style="background:#3b82f6"></span><span class="ctx-clr" onclick="event.stopPropagation();setColor('${id}','#a855f7')" style="background:#a855f7"></span><span class="ctx-clr" onclick="event.stopPropagation();setColor('${id}','')" style="background:transparent;border:1px solid rgba(255,255,255,0.2)"></span></span></button>
            <button class="ctx-item" onclick="ctxAction('safelink')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>Safety Link</button>
            <div class="ctx-sep"></div>
            <div class="ai-feature-ctx" style="display: none;">
                <div style="padding: 4px 12px; font-size: 0.7rem; color: #a855f7; font-weight: bold; background: rgba(168,85,247,0.1); text-transform: uppercase; letter-spacing: 1px;">AI Vision Intelligence</div>
                <button class="ctx-item" onclick="ctxAction('ai_describe')" style="color:#a855f7;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2l3 6 6 3-6 3-3 6-3-6-6-3 6-3 3-6z"/></svg>Deep Analysis</button>
                <button class="ctx-item" onclick="ctxAction('ai_tags')" style="color:#a855f7;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>Smart Tags</button>
                <button class="ctx-item" onclick="ctxAction('ai_ocr')" style="color:#a855f7;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/></svg>Extract Text & Translate</button>
                <button class="ctx-item" onclick="ctxAction('ai_story')" style="color:#a855f7;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>Creative Story</button>
                <button class="ctx-item" onclick="ctxAction('ai_mood')" style="color:#a855f7;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>Mood & Palette Analysis</button>
            </div>
            <div class="ctx-sep"></div><button class="ctx-item ctx-danger" onclick="ctxAction('delete')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3,6 5,6 21,6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>Delete</button>`;
    } else if (type === 'live') {
        const isPdf = data.mimetype === 'application/pdf' || data.mimetype === 'pdf';
        const isImage = data.mimetype && data.mimetype.startsWith('image/');
        const isVideo = data.mimetype && data.mimetype.startsWith('video/');
        const isAudio = data.mimetype && data.mimetype.startsWith('audio/');
        const isText = data.mimetype && data.mimetype.startsWith('text/');
        const canOpen = isPdf || isImage || isVideo || isAudio || isText;
        
        if (canOpen) {
            html += `<button class="ctx-item" onclick="ctxAction('open')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>Open / View</button>`;
        }
        html += `<button class="ctx-item" onclick="ctxAction('download')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7,10 12,15 17,10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>Download</button>
        <button class="ctx-item" onclick="ctxAction('copylink')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>Copy Download Link</button>
        <button class="ctx-item" onclick="ctxAction('rename')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>Rename</button>
        <button class="ctx-item" onclick="ctxAction('lock')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>${data.has_password ? 'Remove Lock' : 'Lock File'}</button>
        <div class="ctx-sep"></div><button class="ctx-item" onclick="ctxAction('safelink')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>Safe Share Link</button>
        <div class="ctx-sep"></div><button class="ctx-item ctx-danger" onclick="ctxAction('delete')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3,6 5,6 21,6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>Delete</button>`;
    } else {
        html += `<button class="ctx-item" onclick="ctxAction('openfolder')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>Open</button>
            <button class="ctx-item" onclick="ctxAction('info')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>Info</button>
            <button class="ctx-item" onclick="ctxAction('dlfolder')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7,10 12,15 17,10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>Download ZIP</button>
            <button class="ctx-item" onclick="ctxAction('copylinkfolder')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>Share (Copy Link)</button>
            <button class="ctx-item" onclick="ctxAction('renamefolder')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>Rename</button><button class="ctx-item" onclick="ctxAction('lockfolder')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>${data.has_password ? 'Remove Lock' : 'Lock Folder'}</button><div class="ctx-sep"></div><button class="ctx-item" onclick="ctxAction('safelinkfolder')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>Safe Share Folder</button><div class="ctx-sep"></div><button class="ctx-item ctx-danger" onclick="ctxAction('delfolder')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3,6 5,6 21,6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>Delete</button>`;
    }
    m.innerHTML = html;
    if (isMobile || (isSmallScreen && !e.clientX)) {
      // On mobile or touch, context menu is positioned via CSS at bottom of screen
      m.style.left = ''; m.style.top = ''; m.style.right = ''; m.style.bottom = '';
      m.classList.add('mobile-sheet');
    } else {
      m.classList.remove('mobile-sheet');
      const menuWidth = 210, menuHeight = 380;
      let x = e.clientX, y = e.clientY;
      
      // Keep inside viewport
      if (x + menuWidth > window.innerWidth) x = window.innerWidth - menuWidth - 10;
      if (y + menuHeight > window.innerHeight) y = window.innerHeight - menuHeight - 10;
      
      m.style.left = Math.max(10, x) + 'px'; 
      m.style.top = Math.max(10, y) + 'px';
      m.style.right = 'auto'; m.style.bottom = 'auto';
    }
    m.classList.add('visible');

    // Toggle AI Context menu sections
    if (localStorage.getItem('geminiApiKey')) {
        const aiCtx = m.querySelector('.ai-feature-ctx');
        if (aiCtx) aiCtx.style.display = 'block';
    }
}
function hideCtx() { document.getElementById('contextMenu').classList.remove('visible'); }
async function setColor(id, c) { await fetch(`/api/images/${id}/color`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ color: c || null }) }); toast(c ? 'Color set' : 'Color removed', 'success'); loadImages(); hideCtx(); }
function ctxAction(a) {
    hideCtx(); const id = ctxId, d = ctxData;

    if (ctxType === 'live') {
        const isOwner = isAdmin || (d.uploader_name === currentUser.username);
        const protectedActions = ['rename', 'delete', 'lock', 'safelink'];
        if (!isOwner && protectedActions.includes(a)) {
            return toast('You do not have permission to do this', 'error');
        }
        if (a === 'open') {
            if (d.has_password && !liveUnlocked[id]) {
                const pw = prompt('Enter password:');
                if (!pw) return;
                fetch(`/api/live-uploads/${id}/verify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) })
                    .then(r => r.json()).then(res => { if (res.success) { liveUnlocked[id] = res.key; openLiveLightbox(d); } else toast('Wrong password', 'error'); });
            } else {
                openLiveLightbox(d);
            }
        }
        if (a === 'copylink') copyLiveLink(id);
        if (a === 'download') downloadLiveFile(id, d.display_name);
        if (a === 'rename') renameLiveFile(id, d.display_name);
        if (a === 'lock') toggleLiveLock(id, d.has_password);
        if (a === 'delete') deleteLiveFile(id, d.display_name);
        if (a === 'safelink') genLiveSafeLink(id);
        return;
    }

    const isOwner = isAdmin || (d.uploader_name === currentUser.username);
    const protectedActions = ['rename', 'delete', 'lock', 'safelink', 'safelinkfolder', 'renamefolder', 'lockfolder', 'delfolder'];
    if (!isOwner && protectedActions.includes(a)) {
        return toast('You do not have permission to do this', 'error');
    }
    if (a === 'info') showInfoModal(id, d, ctxType);
    if (a === 'copywebsiteurl') { copyWebsiteUrl(id); }
    if (a === 'safelink') { 
        safeLinkItemId = d.groupId || id; 
        safeLinkItemType = d.groupId ? 'pdf' : 'image'; 
        if (d.tags) {
            if (d.tags.includes('VIDEO')) safeLinkItemType = 'video';
            if (d.tags.includes('TEXT')) safeLinkItemType = 'text';
            if (d.tags.includes('WEBSITE')) safeLinkItemType = 'website';
        }
        
        // Update Modal Title
        const typeNames = { image: 'Safe Image', video: 'Safe Video', pdf: 'Safe PDF', text: 'Safe Text Note', website: 'Safe Bookmark' };
        document.getElementById('slModalTitle').textContent = typeNames[safeLinkItemType] || 'Safe Share';

        // Toggle visibility of specific options
        const isWeb = safeLinkItemType === 'website';
        const isText = safeLinkItemType === 'text';
        const isVideo = safeLinkItemType === 'video';
        
        document.getElementById('slBlockDownloadLabel').style.display = (isWeb || isText) ? 'none' : 'flex';
        document.getElementById('slVideoControlsLabel').style.display = isVideo ? 'flex' : 'none';
        document.getElementById('slBlurInactiveLabel').style.display = (isWeb || isVideo) ? 'none' : 'flex';

        // Set Defaults based on type
        document.getElementById('slVideoControls').checked = isVideo;
        if (isWeb || isVideo) document.getElementById('slBlurInactive').checked = false;
        else document.getElementById('slBlurInactive').checked = true;
        
        if (isWeb) document.getElementById('slBlockDownload').checked = false;
        else document.getElementById('slBlockDownload').checked = true;

        document.getElementById('safeLinkResult').style.display = 'none'; 
        openModal('safeLinkModal'); 
    }
    if (a === 'safelinkfolder') { 
        safeLinkItemId = id; 
        safeLinkItemType = 'folder'; 
        
        document.getElementById('slModalTitle').textContent = 'Safe Folder Share';
        document.getElementById('slBlockDownloadLabel').style.display = 'flex';
        document.getElementById('slVideoControlsLabel').style.display = 'flex';
        document.getElementById('slBlurInactiveLabel').style.display = 'none';

        document.getElementById('slVideoControls').checked = true;
        document.getElementById('slBlurInactive').checked = false;
        document.getElementById('slBlockDownload').checked = true;

        document.getElementById('safeLinkResult').style.display = 'none'; 
        openModal('safeLinkModal'); 
    }
    if (a === 'open') { const idx = allImages.findIndex(i => i.id === id); if (d.has_password && !unlockedImages[id]) openVerifyModal(id, k => { unlockedImages[id] = k; loadImages(); openLightbox(allImages.findIndex(i => i.id === id)); }); else if (idx >= 0) openLightbox(idx); }
    if (a === 'download') {
        if (d.groupId) downloadPdfGroup(d.groupId, 100);
        else downloadImage(id);
    }
    if (a === 'download-compressed') {
        downloadCompressedImage(id);
    }
    if (a === 'download-compressed-pdf') {
        if (d.groupId) downloadPdfGroup(d.groupId, 20);
    }
    if (a === 'copylink') copyLink(id); if (a === 'copycloudlink' && d.cloud_url) { navigator.clipboard.writeText(d.cloud_url).then(() => toast('Cloud link copied!', 'success')).catch(() => toast('Copy failed', 'error')); } if (a === 'copycloudlink' && d.cloud_url) { navigator.clipboard.writeText(d.cloud_url).then(() => toast('Cloud link copied!', 'success')).catch(() => toast('Copy failed', 'error')); }
    if (a === 'rename') openRename(id, d.display_name, 'image'); if (a === 'fav') toggleFav(id);
    if (a === 'moveto') { moveIds = [id]; openMoveModal(); }
    if (a === 'lock') { if (d.has_password) openVerifyModal(id, k => { showConfirm('Remove Password', 'Remove protection?', async () => { await fetch(`/api/images/${id}/unlock-remove`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: k }) }); delete unlockedImages[id]; toast('Password removed', 'success'); loadImages(); }); }); else openLockModal(id); }
    if (a === 'delete') { if ((d.has_password && !unlockedImages[id]) && !isAdmin) { openVerifyModal(id, k => { unlockedImages[id] = k; deleteImage(id, d.display_name); }); } else { deleteImage(id, d.display_name); } }
    if (a === 'uploadcloud') {
        if (d.tags && d.tags.includes('VIDEO')) {
            toast('Processing thumbnail...', 'info');
            const v = document.createElement('video'); v.crossOrigin = 'anonymous'; v.src = `/api/proxy/video?url=${encodeURIComponent(d.original_name)}`; v.muted = true; v.playsInline = true;
            v.onloadeddata = () => v.currentTime = 1;
            v.onseeked = () => {
                try {
                    const cv = document.createElement('canvas'); cv.width = v.videoWidth || 640; cv.height = v.videoHeight || 360;
                    cv.getContext('2d').drawImage(v, 0, 0, cv.width, cv.height);
                    const b64 = cv.toDataURL('image/jpeg', 0.8).split(',')[1];
                    fetch(`/api/cloud/upload-base64/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: b64, name: d.display_name }) })
                        .then(r => r.json()).then(res => { if (res.success) { toast('Thumbnail Uploaded!', 'success'); loadImages(); } else toast('Cloud upload failed', 'error'); })
                        .catch(() => toast('Cloud upload failed', 'error'));
                } catch (e) { toast('CORS blocked frame export', 'error'); }
            };
            v.onerror = () => toast('Cannot load video frame', 'error');
            return;
        }
        toast('Uploading to cloud...', 'info'); fetch(`/api/cloud/upload/${id}`, { method: 'POST' }).then(r => r.json()).then(res => { if (res.success) { toast('Uploaded to cloud', 'success'); loadImages(); } else toast('Cloud upload failed', 'error'); }).catch(() => toast('Cloud upload failed', 'error'));
    }
    if (a === 'setwallpaper') {
        const isVid = d.tags && d.tags.includes('VIDEO');
        if (isVid) {
            const vUrl = d.original_name || d.cloud_url;
            if (vUrl) { setVideoWallpaper(vUrl); toast('Video Wallpaper Set!', 'success'); }
            else toast('No video URL found', 'error');
        } else {
            const src = d.has_password ? `/api/raw/${id}?key=${encodeURIComponent(unlockedImages[id])}` : `/api/raw/${id}`;
            fetch(src).then(r => r.blob()).then(b => {
                const reader = new FileReader(); reader.onload = e => { clearVideoWallpaper(); aplicarWallpaper(e.target.result); toast('Wallpaper Set!', 'success'); }; reader.readAsDataURL(b);
            }).catch(e => toast('Failed to apply wallpaper', 'error'));
        }
    }
    if (a === 'openfolder') { if (d.has_password && !isAdmin) openVerifyForFolder(id, d.name); else navigateToFolder(id, d.name); }
    if (a === 'copylinkfolder') { const url = location.origin + '/view/' + id; navigator.clipboard.writeText(url).then(() => toast('Folder link copied!', 'success')).catch(() => toast('Copy failed', 'error')); }
    if (a === 'dlfolder') { window.open(`/api/folders/${id}/download`); toast('Downloading ZIP', 'success'); }
    if (a === 'renamefolder') openRename(id, d.name, 'folder');
    if (a === 'lockfolder') { if (d.has_password) { lockId = id; document.getElementById('lockPwInput').value = ''; openModal('lockModal'); verifyCb = async () => { await fetch(`/api/folders/${id}/unlock-remove`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: document.getElementById('lockPwInput').value }) }); closeModal('lockModal'); toast('Folder unlocked', 'success'); loadFolders(); }; } else { lockId = id; lockId = 'folder_' + id; document.getElementById('lockPwInput').value = ''; openModal('lockModal'); } }
    if (a === 'delfolder') {
        const runDel = async () => { await fetch(`/api/folders/${id}`, { method: 'DELETE' }); toast('Folder deleted', 'info'); loadFolders(); loadImages(); loadStats(); };
        if (d.has_password) { verifyId = id; verifyCb = () => showConfirm('Delete Folder', `Delete "${d.name}" and all images?`, runDel); document.getElementById('verifyPwInput').value = ''; document.getElementById('verifyErr').classList.remove('show'); openModal('verifyModal'); setTimeout(() => document.getElementById('verifyPwInput').focus(), 100); }
        else { showConfirm('Delete Folder', `Delete "${d.name}" and all images?`, runDel); }
    }

    // AI Actions
    if (a === 'ai_describe' || a === 'ai_tags' || a === 'ai_ocr' || a === 'ai_story' || a === 'ai_mood') {
        runAIImageAction(id, d, a);
    }
}

function showInfoModal(id, item, type) {
    let html = '';
    if (type === 'folder') {
        html = `<div style="padding: 6px 0;"><strong>Name:</strong> ${esc(item.name)}</div>
        <div style="padding: 6px 0;"><strong>Items:</strong> ${item.image_count}</div>
        <div style="padding: 6px 0;"><strong>Size:</strong> ${fmtSize(item.total_size)}</div>
        <div style="padding: 6px 0;"><strong>Created:</strong> ${new Date(item.created_at + 'Z').toLocaleString()}</div>
        <div style="padding: 6px 0;"><strong>Creator:</strong> 👤 ${esc(item.uploader_name || 'Anonymous')}</div>`;
    } else {
        html = `<div style="padding: 6px 0;"><strong>Name:</strong> ${esc(item.display_name)}</div>
        <div style="padding: 6px 0;"><strong>Size:</strong> ${fmtSize(item.size)}</div>
        <div style="padding: 6px 0;"><strong>Resolution:</strong> ${item.width ? item.width + 'x' + item.height : 'Unknown'}</div>
        <div style="padding: 6px 0;"><strong>Uploaded:</strong> ${new Date(item.uploaded_at + 'Z').toLocaleString()}</div>
        <div style="padding: 6px 0;"><strong>Uploader:</strong> 👤 ${esc(item.uploader_name || 'Anonymous')}</div>
        <div style="padding: 6px 0;"><strong>Device:</strong> 📱💻 ${esc(item.device || 'Unknown')}</div>`;
        if (item.tags && item.tags.includes('VIDEO')) {
            const videoSrc = item.original_name || item.cloud_url;
            html += `<div style="padding: 6px 0;"><strong>Video URL:</strong> <a href="${esc(videoSrc)}" target="_blank" style="color:var(--t1)">${esc(videoSrc)}</a></div>`;
        }
        if (item.tags && item.tags.includes('WEBSITE')) {
            let wDomain = '';
            try { wDomain = new URL(item.original_name).hostname; } catch(e) {}
            const wFav = `https://www.google.com/s2/favicons?domain=${wDomain}&sz=64`;
            html += `<div style="padding:10px 0 6px;border-top:1px solid rgba(16,185,129,0.2);margin-top:6px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">
                    <img src="${wFav}" style="width:24px;height:24px;border-radius:6px;"/>
                    <span style="color:#10b981;font-weight:600;font-size:0.85rem;">${esc(wDomain)}</span>
                    <span style="font-size:0.6rem;background:rgba(16,185,129,0.15);color:#10b981;padding:2px 8px;border-radius:10px;font-weight:bold;">BOOKMARK</span>
                </div>
                <div style="padding:4px 0;"><strong>Website URL:</strong> <a href="${esc(item.original_name)}" target="_blank" style="color:#10b981;word-break:break-all;">${esc(item.original_name)}</a></div>
                <div style="padding:4px 0;"><strong>AI Detected Title:</strong> ${esc(item.display_name)}</div>
                ${item.cloud_url ? `<div style="padding:4px 0;"><strong>OG Image:</strong> <a href="${esc(item.cloud_url)}" target="_blank" style="color:var(--t3);font-size:0.8rem;">View</a></div>` : ''}
            </div>`;
        }
        if (item.tags && item.tags.includes('TEXT')) {
            html += `<div style="padding:10px 0 6px;border-top:1px solid rgba(96,165,250,0.2);margin-top:6px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#60a5fa" stroke-width="1.5">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                        <polyline points="14 2 14 8 20 8"/>
                        <line x1="16" y1="13" x2="8" y2="13"/>
                        <line x1="16" y1="17" x2="8" y2="17"/>
                        <polyline points="10 9 9 9 8 9"/>
                    </svg>
                    <span style="color:#60a5fa;font-weight:600;font-size:0.85rem;">Text Note</span>
                </div>
            </div>`;
        }
    }
    document.getElementById('infoModalBody').innerHTML = html;
    openModal('infoModal');
}

// === Upload ===
function setupUploadZone() {
    const z = document.getElementById('uploadZone'), fi = document.getElementById('fileInput');
    z.addEventListener('click', () => fi.click()); z.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); z.classList.add('dragover'); });
    z.addEventListener('dragleave', e => { e.stopPropagation(); z.classList.remove('dragover'); });
    z.addEventListener('drop', e => { e.preventDefault(); e.stopPropagation(); z.classList.remove('dragover'); handleFiles(e.dataTransfer.files); });
    fi.addEventListener('change', e => handleFiles(e.target.files));
}
function handleFiles(fl) { const files = Array.from(fl).filter(f => f.type.startsWith('image/')); if (!files.length) return; selectedFiles.push(...files); renderUploadPreview(); document.getElementById('uploadFooter').style.display = 'flex'; }
function renderUploadPreview() { const c = document.getElementById('uploadPreview'); c.innerHTML = ''; selectedFiles.forEach((f, i) => { const d = document.createElement('div'); d.className = 'preview-item'; d.style.animationDelay = `${i * .03}s`; const img = document.createElement('img'); img.src = URL.createObjectURL(f); const b = document.createElement('button'); b.className = 'prm'; b.textContent = '✕'; b.onclick = e => { e.stopPropagation(); selectedFiles.splice(i, 1); renderUploadPreview(); if (!selectedFiles.length) document.getElementById('uploadFooter').style.display = 'none'; }; d.appendChild(img); d.appendChild(b); c.appendChild(d); }); }
function clearUpload() { selectedFiles = []; document.getElementById('uploadPreview').innerHTML = ''; document.getElementById('uploadFooter').style.display = 'none'; document.getElementById('fileInput').value = ''; }
async function uploadFiles() {
    if (!selectedFiles.length) return; const prog = document.getElementById('uploadProgress'), fill = document.getElementById('progressFill'), txt = document.getElementById('progressText'), btn = document.getElementById('uploadSubmitBtn');
    prog.style.display = 'block'; btn.disabled = true; const fd = new FormData(); selectedFiles.forEach(f => fd.append('images', f));
    const fId = document.getElementById('uploadFolderSelect').value, pw = document.getElementById('uploadPassword').value;
    if (fId) fd.append('folder_id', fId); if (pw) fd.append('password', pw);
    fd.append('uploader_name', currentUser.username);
    fd.append('device', getDevice());
    const xhr = new XMLHttpRequest(); xhr.open('POST', '/api/upload');
    xhr.upload.onprogress = e => { if (e.lengthComputable) { const p = Math.round(e.loaded / e.total * 100); fill.style.width = p + '%'; txt.textContent = `Uploading... ${p}%`; } };
    xhr.onload = () => { if (xhr.status === 200) { const r = JSON.parse(xhr.responseText); toast(`${r.images.length} uploaded!`, 'success'); clearUpload(); closeModal('uploadModal'); document.getElementById('uploadPassword').value = ''; const srch = document.getElementById('searchInput'); if (srch) srch.value = ''; loadImages(); loadStats(); loadFolders(); } else toast('Upload failed', 'error'); prog.style.display = 'none'; fill.style.width = '0'; btn.disabled = false; };
    xhr.onerror = () => { toast('Upload failed', 'error'); prog.style.display = 'none'; btn.disabled = false; }; xhr.send(fd);
}
function openUploadModal() { populateUploadFolderSel(); openModal('uploadModal'); }

// === Lightbox ===
function openLightbox(i) {
    curImgIdx = i; const img = allImages[i]; if (!img) return; zoomLevel = 1;
    stopVideoTracking(); trackAction(img.id, 'view');
    if (img.tags && img.tags.includes('VIDEO')) {
        watchStartTime = Date.now();
        currentTrackingItemId = img.id;
    }
    document.getElementById('lightboxTitle').textContent = img.display_name;
    const isLockedUI = img.has_password && !unlockedImages[img.id];
    const src = `/api/raw/${img.id}` + (isLockedUI && isAdmin ? '?key=0000000000' : (unlockedImages[img.id] ? `?key=${encodeURIComponent(unlockedImages[img.id])}` : ''));
    const isVideo = img.tags && img.tags.includes('VIDEO');
    const isWebsite = img.tags && img.tags.includes('WEBSITE');
    const videoSrc = img.original_name || img.cloud_url;
    const useIframe = isEmbeddable(videoSrc);

    let embedSrc = '';
    if (isVideo) {
        embedSrc = toEmbedUrl(videoSrc);
        if (proxyEmbedsEnabled && useIframe) {
            embedSrc = `/api/proxy/embed?url=${encodeURIComponent(videoSrc)}`;
        }
    }
    const isText = img.tags && img.tags.includes('TEXT');
    const proxySrc = videoSrc ? `/api/proxy/video?url=${encodeURIComponent(videoSrc)}` : '';

    const lbi = document.getElementById('lightboxImg');
    const lbv = document.getElementById('lightboxVideo');
    const lbf = document.getElementById('lightboxIframe');
    const lbt = document.getElementById('lightboxText');

    if (isWebsite) {
        if (lbi) { lbi.style.display = 'none'; lbi.src = ''; }
        if (lbv) { lbv.pause(); lbv.style.display = 'none'; lbv.src = ''; }
        if (lbt) { lbt.style.display = 'none'; lbt.innerHTML = ''; }
        if (lbf) {
            lbf.style.display = 'block';
            lbf.src = proxyEmbedsEnabled ? `/api/proxy/embed?url=${encodeURIComponent(img.original_name)}` : img.original_name;
            lbf.allow = 'encrypted-media';
            lbf.style.background = '';
        }
    } else if (isText) {
        if (lbi) { lbi.style.display = 'none'; lbi.src = ''; }
        if (lbv) { lbv.pause(); lbv.style.display = 'none'; lbv.src = ''; }
        if (lbf) { lbf.style.display = 'none'; lbf.src = ''; lbf.style.background = ''; }
        if (lbt) {
            lbt.style.display = 'block';
            lbt.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--t3);">Loading text...</div>';
            fetch(src).then(r => r.text()).then(text => {
                let safeText = esc(text);
                safeText = safeText.replace(/(https?:\/\/[^\s]+)/g, '<a href="$1" target="_blank" style="color:#60a5fa;text-decoration:underline;">$1</a>');
                lbt.innerHTML = `<h2 style="margin-top:0;margin-bottom:20px;padding-bottom:15px;border-bottom:1px solid rgba(255,255,255,0.1);color:var(--t1);">${esc(img.display_name)}</h2><div style="font-size:1.05rem;">${safeText}</div>`;
            }).catch(e => {
                lbt.innerHTML = '<div style="color:#ef4444;">Failed to load text.</div>';
            });
        }
    } else if (isVideo) {
        if (lbi) { lbi.style.display = 'none'; lbi.src = ''; }
        if (lbt) { lbt.style.display = 'none'; lbt.innerHTML = ''; }
        if (useIframe) {
            if (lbv) { lbv.pause(); lbv.style.display = 'none'; lbv.src = ''; }
            if (lbf) { lbf.style.display = 'block'; lbf.src = embedSrc; lbf.allow = 'encrypted-media'; }
        } else {
            if (lbf) { lbf.style.display = 'none'; lbf.src = ''; }
            if (lbv) { 
                lbv.style.display = 'block'; 
                lbv.src = proxySrc; 
                lbv.style.objectFit = 'contain'; 
                lbv.style.width = '100%';
                lbv.style.height = '100%';
                lbv.controls = true;
                lbv.muted = !videoSoundEnabled; 
                /* User manually plays */ 
            }
        }
    } else {
        if (lbv) { lbv.pause(); lbv.src = ''; lbv.style.display = 'none'; }
        if (lbf) { lbf.src = ''; lbf.style.display = 'none'; lbf.style.background = ''; }
        if (lbt) { lbt.style.display = 'none'; lbt.innerHTML = ''; }
        if (lbi) { lbi.style.display = 'block'; lbi.src = src; lbi.style.transform = 'scale(1)'; }
    }

    document.getElementById('lightboxMeta').innerHTML = `<span class="meta-item">${img.width || '?'}×${img.height || '?'}</span><span class="meta-item">${fmtSize(img.size)}</span><span class="meta-item">${img.views} views</span><span class="meta-item">${img.downloads} downloads</span>`;
    document.getElementById('favCurrentBtn').classList.toggle('fav-active', !!img.is_favorite); const cloudBtn = document.getElementById('cloudLinkBtn'); if (cloudBtn) cloudBtn.style.display = img.cloud_url && !isVideo ? 'inline-flex' : 'none'; openModal('lightboxModal');
    const lbWrap = document.getElementById('lbImgWrap');
    lbWrap.onwheel = e => { if (isVideo) return; e.preventDefault(); zoomLevel = Math.max(0.5, Math.min(5, zoomLevel + (e.deltaY > 0 ? -0.15 : 0.15))); applyZoom(); };
    
    // Add touch swipe support for lightbox
    let lbTouchStartX = 0;
    let lbTouchStartY = 0;
    lbWrap.ontouchstart = e => {
        if (zoomLevel > 1) return; // Don't swipe if zoomed in
        lbTouchStartX = e.changedTouches[0].screenX;
        lbTouchStartY = e.changedTouches[0].screenY;
    };
    lbWrap.ontouchend = e => {
        if (zoomLevel > 1) return;
        const lbTouchEndX = e.changedTouches[0].screenX;
        const lbTouchEndY = e.changedTouches[0].screenY;
        const dx = lbTouchEndX - lbTouchStartX;
        const dy = lbTouchEndY - lbTouchStartY;
        
        // Ensure the swipe is mostly horizontal
        if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 40) {
            if (dx < 0) {
                // Swipe left -> next image
                navigateImage(1);
            } else {
                // Swipe right -> prev image
                navigateImage(-1);
            }
        }
    };
}
function applyZoom() { document.getElementById('lightboxImg').style.transform = `scale(${zoomLevel})`; }
function navigateImage(d) {
    const n = curImgIdx + d;
    if (n >= 0 && n < allImages.length) {
        const img = allImages[n];
        if (img.has_password && !unlockedImages[img.id]) return;
        
        const wrap = document.getElementById('lbImgWrap');
        if (wrap && isMobile) {
            wrap.style.transition = 'transform 0.2s cubic-bezier(0.25, 0.46, 0.45, 0.94), opacity 0.2s ease';
            wrap.style.transform = `translateX(${d > 0 ? '-30px' : '30px'})`;
            wrap.style.opacity = '0';
            setTimeout(() => {
                openLightbox(n);
                wrap.style.transition = 'none';
                wrap.style.transform = `translateX(${d > 0 ? '30px' : '-30px'})`;
                // Force reflow
                void wrap.offsetWidth;
                wrap.style.transition = 'transform 0.25s cubic-bezier(0.25, 0.46, 0.45, 0.94), opacity 0.25s ease';
                wrap.style.transform = 'translateX(0)';
                wrap.style.opacity = '1';
                setTimeout(() => wrap.style.transition = '', 250);
            }, 200);
        } else {
            openLightbox(n);
        }
    }
}
function downloadCurrent() { if (curImgIdx >= 0) downloadImage(allImages[curImgIdx].id); }
function copyImageLink() { if (curImgIdx >= 0) copyLink(allImages[curImgIdx].id); }
function renameCurrent() { if (curImgIdx >= 0) { const i = allImages[curImgIdx]; if (!isAdmin && i.uploader_name !== currentUser.username) return toast('No permission', 'error'); openRename(i.id, i.display_name, 'image'); } }
function deleteCurrent() { if (curImgIdx >= 0) { const i = allImages[curImgIdx]; if (!isAdmin && i.uploader_name !== currentUser.username) return toast('No permission', 'error'); deleteImage(i.id, i.display_name); } }
function toggleFavCurrent() { if (curImgIdx >= 0) toggleFav(allImages[curImgIdx].id); }
function lockCurrentImage() { if (curImgIdx < 0) return; const img = allImages[curImgIdx]; if (!isAdmin && img.uploader_name !== currentUser.username) return toast('No permission', 'error'); if (img.has_password) openVerifyModal(img.id, k => { showConfirm('Remove Password', 'Remove protection?', async () => { await fetch(`/api/images/${img.id}/unlock-remove`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: k }) }); delete unlockedImages[img.id]; toast('Password removed', 'success'); closeModal('lightboxModal'); loadImages(); }); }); else openLockModal(img.id); }
function toggleSlideshow() { slideshowActive ? stopSlideshow() : startSlideshow(); }
function startSlideshow() { slideshowActive = true; document.getElementById('slideshowBtn').classList.add('active'); slideshowTimer = setInterval(() => { let n = curImgIdx + 1; if (n >= allImages.length) n = 0; const img = allImages[n]; if (img && (!img.has_password || unlockedImages[img.id])) openLightbox(n); }, 3000); }
function stopSlideshow() { slideshowActive = false; document.getElementById('slideshowBtn').classList.remove('active'); clearInterval(slideshowTimer); }

// === Actions ===
function downloadImage(id) { trackAction(id, 'download'); let u = `/api/download/${id}`; const isLockedUI = allImages.find(x => x.id === id)?.has_password; if (isLockedUI && isAdmin) { u += '?key=0000000000'; } else if (unlockedImages[id]) u += `?key=${encodeURIComponent(unlockedImages[id])}`; window.open(u, '_blank'); toast('Download started', 'success'); setTimeout(loadStats, 1000); }
function copyLink(id) { trackAction(id, 'copy_link'); navigator.clipboard.writeText(`${location.origin}/view/${id}`).then(() => toast('Link copied!', 'success')).catch(() => toast('Copy failed', 'error')); }
async function toggleFav(id) { const r = await fetch(`/api/images/${id}/favorite`, { method: 'PUT' }); const d = await r.json(); toast(d.is_favorite ? 'Favorited' : 'Unfavorited', 'success'); loadImages(); if (document.getElementById('lightboxModal').classList.contains('active') && allImages[curImgIdx]?.id === id) document.getElementById('favCurrentBtn').classList.toggle('fav-active', d.is_favorite); }

// === Rename ===
function openRename(id, name, type) { const item = type === 'folder' ? allFolders.find(x => x.id === id) : allImages.find(x => x.id === id); if (!isAdmin && item && item.uploader_name !== currentUser.username) return toast('No permission', 'error'); renameId = id; renameType = type; document.getElementById('renameInput').value = name; openModal('renameModal'); setTimeout(() => { document.getElementById('renameInput').focus(); document.getElementById('renameInput').select(); }, 100); }
async function submitRename() {
    const n = document.getElementById('renameInput').value.trim(); if (!n) return; const u = renameType === 'folder' ? `/api/folders/${renameId}/rename` : `/api/images/${renameId}/rename`;
    await fetch(u, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: n }) }); toast('Renamed', 'success'); closeModal('renameModal'); renameType === 'folder' ? loadFolders() : loadImages(); if (document.getElementById('lightboxModal').classList.contains('active')) document.getElementById('lightboxTitle').textContent = n;
}

// === Delete ===
function deleteImage(id, name) { const img = allImages.find(x => x.id === id); if (!isAdmin && img && img.uploader_name !== currentUser.username) return toast('No permission to delete', 'error'); showConfirm('Remove Image', `Remove "${name}"?`, async () => { pushUndo({ type: 'delete', id }); await fetch(`/api/images/${id}`, { method: 'DELETE' }); toast('Image removed (Ctrl+Z to undo)', 'info'); if (document.getElementById('lightboxModal').classList.contains('active')) closeModal('lightboxModal'); loadImages(); loadStats(); loadFolders(); }); }

// === Lock ===
function openLockModal(id) { lockId = id; document.getElementById('lockPwInput').value = ''; openModal('lockModal'); setTimeout(() => document.getElementById('lockPwInput').focus(), 100); }
async function submitLock() {
    const pw = document.getElementById('lockPwInput').value; if (!pw) return;
    if (typeof lockId === 'string' && lockId.startsWith('folder_')) { const fid = lockId.replace('folder_', ''); await fetch(`/api/folders/${fid}/lock`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) }); toast('Folder locked', 'success'); closeModal('lockModal'); loadFolders(); return; }
    await fetch(`/api/images/${lockId}/lock`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) }); toast('Image locked', 'success'); closeModal('lockModal'); loadImages();
}

// === Verify ===
function openVerifyModal(id, cb) { verifyId = id; verifyCb = cb; document.getElementById('verifyPwInput').value = ''; document.getElementById('verifyErr').classList.remove('show'); openModal('verifyModal'); setTimeout(() => document.getElementById('verifyPwInput').focus(), 100); }
async function submitVerify() {
    const pw = document.getElementById('verifyPwInput').value; if (!pw) return;
    // Check if it's a folder verify
    const isFolder = allFolders.some(f => f.id === verifyId);
    const url = isFolder ? `/api/folders/${verifyId}/verify` : `/api/images/${verifyId}/verify`;
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) });
    if (r.ok) { const d = await r.json(); closeModal('verifyModal'); if (verifyCb) verifyCb(d.key || pw); } else { if (!isFolder) trackAction(verifyId, 'unlock_fail', pw); document.getElementById('verifyErr').classList.add('show'); setTimeout(() => document.getElementById('verifyErr').classList.remove('show'), 2500); }
}

// === Move ===
function openMoveModal() {
    const l = document.getElementById('moveFolderList'); l.innerHTML = '';
    const root = document.createElement('div'); root.className = 'move-item'; root.innerHTML = '<span class="move-name" style="color:var(--t3)">Root (No Folder)</span>'; root.onclick = () => moveTo(null); l.appendChild(root);
    allFolders.forEach(f => { const it = document.createElement('div'); it.className = 'move-item'; it.innerHTML = `<span class="move-dot" style="background:${f.color}"></span><span class="move-name">${esc(f.name)}</span>`; it.onclick = () => moveTo(f.id); l.appendChild(it); }); openModal('moveModal');
}
async function moveTo(fid) {
    if (moveIds.length === 1) await fetch(`/api/images/${moveIds[0]}/move`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder_id: fid }) });
    else await fetch('/api/bulk/move', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: moveIds, folder_id: fid }) });
    toast(`Moved ${moveIds.length} image${moveIds.length > 1 ? 's' : ''}`, 'success'); closeModal('moveModal'); loadImages(); loadFolders();
}

// === Cloud ===
function openCloudModal() { loadCloudImages(); openModal('cloudModal'); }
async function loadCloudImages() {
    const c = document.getElementById('cloudImagesList');
    if (c) c.innerHTML = '<p style="text-align:center;color:var(--t3);padding:20px;font-size:0.82rem">Cloud items are securely synced in the background. URLs are hidden for privacy.</p>';
}
async function startCloudUpload() {
    try {
        const res = await fetch('/api/images');
        const dbImages = await res.json();
        const imgs = dbImages.filter(i => !i.cloud_url);
        if (imgs.length) {
            const w = document.getElementById('cloudWidget'); w.style.display = 'block'; const fill = document.getElementById('cwFill'), txt = document.getElementById('cwText'), title = document.getElementById('cwTitle');
            title.textContent = 'Uploading to cloud...'; let done = 0;
            for (const img of imgs) {
                txt.textContent = `${done}/${imgs.length} — Syncing...`; fill.style.width = `${(done / imgs.length) * 100}%`;
                try { const r = await fetch(`/api/cloud/upload/${img.id}`, { method: 'POST' }); if (r.ok) { done++; const d = await r.json(); img.cloud_url = d.url; } else { done++; } } catch (e) { done++; }
            }
            fill.style.width = '100%'; txt.textContent = `${done}/${imgs.length} complete`; title.textContent = 'Uploads complete!'; toast('Cloud files uploaded, ready to generate Archive...', 'success'); loadImages(); loadCloudImages();
        } else {
            toast('All items are already in the cloud. You can now download the Archive!', 'info');
        }
        setTimeout(() => { const w = document.getElementById('cloudWidget'); if (w) w.style.display = 'none'; }, 5000);
    } catch (err) { toast('Error generating cloud upload list', 'error'); }
}

// === Steganography ===
function downloadArchive() {
    fetch('/api/cloud/export-db').then(r => r.json()).then(data => {
        if (!data.payload) { toast('No data to archive', 'error'); return; }
        const json = data.payload; const bits = []; const header = [0x50, 0x56];// PV magic
        header.forEach(b => { for (let i = 7; i >= 0; i--)bits.push((b >> i) & 1); });
        const lenBuf = new ArrayBuffer(4); new DataView(lenBuf).setUint32(0, json.length);
        new Uint8Array(lenBuf).forEach(b => { for (let i = 7; i >= 0; i--)bits.push((b >> i) & 1); });
        for (let i = 0; i < json.length; i++) { const ch = json.charCodeAt(i); for (let j = 7; j >= 0; j--)bits.push((ch >> j) & 1); }
        const totalBits = bits.length; const pixels = Math.ceil(totalBits / 3); const dim = Math.max(128, Math.ceil(Math.sqrt(pixels)) + 4);
        const canvas = document.createElement('canvas'); canvas.width = dim; canvas.height = dim; const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#0a0a18'; ctx.fillRect(0, 0, dim, dim);
        for (let i = 0; i < 200; i++) { ctx.fillStyle = `hsla(${250 + Math.random() * 40},60%,${30 + Math.random() * 30}%,${0.1 + Math.random() * 0.15})`; const s = 2 + Math.random() * 8; ctx.fillRect(Math.random() * dim, Math.random() * dim, s, s); }
        ctx.font = '10px JetBrains Mono'; ctx.fillStyle = 'rgba(99,102,241,0.08)';
        for (let y = 10; y < dim; y += 14)for (let x = 0; x < dim; x += 80)ctx.fillText(Math.random().toString(36).substr(2, 8), x, y);
        const imageData = ctx.getImageData(0, 0, dim, dim); const dataArr = imageData.data; let bi = 0;
        for (let p = 0; p < dataArr.length && bi < totalBits; p += 4) {
            if (bi < totalBits) dataArr[p] = (dataArr[p] & 0xFE) | bits[bi++];
            if (bi < totalBits) dataArr[p + 1] = (dataArr[p + 1] & 0xFE) | bits[bi++];
            if (bi < totalBits) dataArr[p + 2] = (dataArr[p + 2] & 0xFE) | bits[bi++];
        }
        ctx.putImageData(imageData, 0, 0);
        canvas.toBlob(blob => {
            const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
            a.download = `pixelvault-db-${Date.now()}.png`; a.click(); URL.revokeObjectURL(a.href);
            toast('Master Archive Image downloaded. Keep this safe!', 'success');
        }, 'image/png');
    });
}

function importArchive(input) {
    const file = input.files[0]; if (!file) return; const img = new Image(); const reader = new FileReader();
    reader.onload = e => {
        img.onload = () => {
            const canvas = document.createElement('canvas'); canvas.width = img.width; canvas.height = img.height; const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0);
            const data = ctx.getImageData(0, 0, img.width, img.height).data; const bits = [];
            for (let p = 0; p < data.length; p += 4) { bits.push(data[p] & 1); bits.push(data[p + 1] & 1); bits.push(data[p + 2] & 1); }
            const readByte = (off) => { let b = 0; for (let i = 0; i < 8; i++)b = (b << 1) | bits[off + i]; return b; };
            if (readByte(0) !== 0x50 || readByte(8) !== 0x56) { toast('Invalid archive', 'error'); input.value = ''; return; }
            const len = (readByte(16) << 24) | (readByte(24) << 16) | (readByte(32) << 8) | readByte(40);
            let b64 = ''; for (let i = 0; i < len; i++)b64 += String.fromCharCode(readByte(48 + i * 8));
            toast(`Found Master Archive, restoring DB...`, 'info');
            fetch('/api/cloud/import-db', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ b64 }) }).then(r => r.json()).then(d => { if (d.success) { toast(`Restored ${d.imported} layout items!`, 'success'); setTimeout(() => { loadImages(); loadFolders(); loadStats(); loadCloudImages(); }, 500); } else { toast('Restore failed, see console', 'error'); } }).catch(e => { toast('Failed to restore from server', 'error'); });
        }; img.src = e.target.result;
    }; reader.readAsDataURL(file); input.value = '';
}

// === Vault ===
function openVault() { loadVaultItems(); openModal('vaultModal'); }
async function loadVaultItems() {
    const r = await fetch('/api/vault/items'); const items = await r.json(); const g = document.getElementById('vaultGrid');
    document.getElementById('vaultEmpty').style.display = items.length ? 'none' : 'block'; g.innerHTML = '';
    const vbl = document.getElementById('vaultBulkActions'); if (vbl) vbl.style.display = items.length ? 'flex' : 'none';
    items.forEach((item, i) => {
        const isFolder = item.item_type === 'folder';
        const isVideo = item.tags && item.tags.includes('VIDEO');
        let mediaTag;
        if (isFolder) {
            mediaTag = `<div style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;background:${item.color || '#6366f1'}22;"><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="${item.color || '#6366f1'}" stroke-width="1.5"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg></div>`;
        } else if (isVideo) {
            const src = item.cloud_url || (item.original_name && item.original_name.startsWith('http') ? `/api/proxy/video?url=${encodeURIComponent(item.original_name)}` : '');
            mediaTag = src ? `<video src="${src}#t=0.1" preload="metadata" muted style="width:100%;height:100%;object-fit:cover;"></video>` : `<div style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;background:rgba(99,102,241,0.1);"><svg width="30" height="30" viewBox="0 0 24 24" fill="#6366f1"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg></div>`;
        } else {
            mediaTag = `<img src="/api/raw/${item.id}" loading="lazy" onerror="this.style.display='none'"/>`;
        }
        const label = isFolder ? `📁 ${esc(item.display_name)}` : esc(item.display_name);
        const c = document.createElement('div'); c.className = 'vault-card'; c.style.animationDelay = `${i * .04}s`;
        c.innerHTML = `<div class="vault-card-img">${mediaTag}</div><div class="vault-card-info"><div class="vault-card-name">${label}</div><div class="vault-card-date">Removed: ${item.deleted_at ? new Date(item.deleted_at + 'Z').toLocaleString() : 'Unknown'}</div><div class="vault-card-actions"><button class="vault-btn restore" onclick="restoreImg('${item.id}')">${isFolder ? 'Restore Folder' : 'Restore'}</button><button class="vault-btn destroy" onclick="permDelete('${item.id}','${esc(item.display_name)}')">Delete</button></div></div>`; g.appendChild(c);
    });
}
async function restoreImg(id) { await fetch(`/api/vault/${id}/restore`, { method: 'PUT' }); toast('Restored', 'success'); loadVaultItems(); loadImages(); loadStats(); loadFolders(); }
function permDelete(id, n) { showConfirm('Permanent Delete', `Permanently delete "${n}"? Cannot be undone.`, async () => { await fetch(`/api/vault/${id}/permanent`, { method: 'DELETE' }); toast('Permanently deleted', 'info'); loadVaultItems(); loadStats(); }); }

// === Shortcuts ===
function showShortcutsPanel() { openModal('shortcutsModal'); }

// === Confirm ===
function showConfirm(t, m, onYes) {
    const o = document.createElement('div'); o.className = 'confirm-overlay'; o.innerHTML = `<div class="confirm-box"><h3>${t}</h3><p>${m}</p><div class="confirm-btns"><button class="cfm-cancel" onclick="this.closest('.confirm-overlay').remove()">Cancel</button><button class="cfm-ok" id="cfmY">Confirm</button></div></div>`;
    document.body.appendChild(o); o.querySelector('#cfmY').onclick = () => { o.remove(); onYes(); }; o.addEventListener('click', e => { if (e.target === o) o.remove(); });
}

// === Toast ===
function toast(msg, type = 'info') {
    const c = document.getElementById('toastContainer'); const t = document.createElement('div'); t.className = `toast ${type}`;
    const icons = { success: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#22c55e" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22,4 12,14.01 9,11.01"/></svg>', error: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>', info: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#6366f1" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>' };
    t.innerHTML = `<span class="toast-icon">${icons[type] || icons.info}</span><span>${msg}</span>`; c.appendChild(t); setTimeout(() => { t.classList.add('toast-exit'); setTimeout(() => t.remove(), 300); }, 3500);
}

// === Utils ===
function fmtSize(b) { if (!b) return '0 B'; const u = ['B', 'KB', 'MB', 'GB']; const i = Math.floor(Math.log(b) / Math.log(1024)); return (b / Math.pow(1024, i)).toFixed(i > 0 ? 1 : 0) + ' ' + u[i]; }
function fmtNum(n) { if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M'; if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'; return String(n); }
function timeAgo(d) { const s = Math.floor((Date.now() - new Date(d + 'Z')) / 1000); if (s < 60) return 'now'; if (s < 3600) return Math.floor(s / 60) + 'm'; if (s < 86400) return Math.floor(s / 3600) + 'h'; if (s < 604800) return Math.floor(s / 86400) + 'd'; return new Date(d + 'Z').toLocaleDateString(); }
function esc(s) { return s ? s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;') : ''; }

// --- Added code ---
function copyCloudCurrent() { if (curImgIdx >= 0) { const i = allImages[curImgIdx]; if (i.cloud_url) { navigator.clipboard.writeText(i.cloud_url).then(() => toast('Cloud link copied!', 'success')).catch(() => toast('Copy failed', 'error')); } } }

// ----- Update with drag handling and video logic ----
async function saveImageByUrl() {
    const url = document.getElementById('urlInput').value.trim(), fId = document.getElementById('uploadFolderSelect').value, pw = document.getElementById('uploadPassword').value, btn = document.getElementById('urlSubmitBtn');
    if (!url) return toast('Please enter a URL', 'error');

    btn.disabled = true; toast('Detecting link type...', 'info');

    // Simple extension/domain matching for Media
    const isVideoLikely = url.match(/\.(mp4|webm|ogg|avi|mov|m3u8)$/i) || isEmbeddable(url);
    const isImageLikely = url.match(/\.(jpeg|jpg|png|gif|webp|svg|avif)$/i);

    if (isVideoLikely && !isImageLikely) { // Default to video URL approach
        try {
            const r = await fetch('/api/upload-video-url', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, folder_id: fId, password: pw, uploader_name: currentUser.username, device: getDevice() }) });
            if (r.ok) { toast('Video / Embed saved!', 'success'); document.getElementById('urlInput').value = ''; loadImages(); loadStats(); loadFolders(); closeModal('uploadModal'); }
            else toast('Failed to save Video URL', 'error');
        } catch (e) { toast('Failed to save Video URL', 'error'); }
    } else if (isImageLikely) { // Default to image download approach
        try {
            const r = await fetch('/api/upload-url', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, folder_id: fId, password: pw, uploader_name: currentUser.username, device: getDevice() }) });
            if (r.ok) { toast('Image saved!', 'success'); document.getElementById('urlInput').value = ''; loadImages(); loadStats(); loadFolders(); closeModal('uploadModal'); }
            else toast('Failed to save Image URL', 'error');
        } catch (e) { toast('Failed to save Image URL', 'error'); }
    } else {
        // Try as image download for unrecognized URLs
        toast('Attempting to save as image...', 'info');
        try {
            const r = await fetch('/api/upload-url', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, folder_id: fId, password: pw, uploader_name: currentUser.username, device: getDevice() }) });
            if (r.ok) { toast('Image saved!', 'success'); document.getElementById('urlInput').value = ''; loadImages(); loadStats(); loadFolders(); closeModal('uploadModal'); }
            else toast('Failed to save — use the Website section below for web pages', 'error');
        } catch (e) { toast('Failed — try the Website Bookmark section for web pages', 'error'); }
    }
    btn.disabled = false;
}

// === Embed Code (Dedicated) ===
function openEmbedCodeModal() {
    document.getElementById('embedCodeInput').value = '';
    openModal('embedCodeModal');
}

async function saveEmbedCode() {
    const code = document.getElementById('embedCodeInput').value.trim();
    if (!code) return toast('Embed code cannot be empty', 'error');

    let url = code;
    const match = code.match(/src=["'](.*?)["']/);
    if (match && match[1]) url = match[1];
    
    if (!url.startsWith('http')) {
        return toast('Invalid URL or embed code', 'error');
    }

    const btn = document.querySelector('#embedCodeModal .btn-primary');
    btn.disabled = true;
    toast('Saving embed...', 'info');

    const fId = document.getElementById('uploadFolderSelect').value;
    const pw = document.getElementById('uploadPassword').value;

    try {
        const r = await fetch('/api/upload-video-url', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, folder_id: fId, password: pw, uploader_name: currentUser.username, device: getDevice() }) });
        if (r.ok) { 
            toast('Embed saved!', 'success'); 
            closeModal('embedCodeModal');
            closeModal('uploadModal');
            loadImages(); loadStats(); loadFolders(); 
        }
        else toast('Failed to save Embed', 'error');
    } catch (e) { toast('Failed to save Embed', 'error'); }
    btn.disabled = false;
}

// === Text Note (Dedicated) ===
function openTextNoteModal() {
    document.getElementById('noteTitleInput').value = '';
    document.getElementById('noteContentInput').value = '';
    openModal('textNoteModal');
}

async function saveTextNote() {
    const title = document.getElementById('noteTitleInput').value.trim() || 'Untitled Note';
    const content = document.getElementById('noteContentInput').value.trim();
    if (!content) return toast('Note content cannot be empty', 'error');

    const btn = document.querySelector('#textNoteModal .btn-primary');
    btn.disabled = true;
    toast('Saving note...', 'info');

    const blob = new Blob([content], { type: 'text/plain' });
    const file = new File([blob], `${title}.txt`, { type: 'text/plain' });

    const fd = new FormData();
    fd.append('images', file);
    
    const fId = document.getElementById('uploadFolderSelect').value;
    const pw = document.getElementById('uploadPassword').value;
    if (fId) fd.append('folder_id', fId);
    if (pw) fd.append('password', pw);
    fd.append('uploader_name', currentUser.username);
    fd.append('device', getDevice());

    try {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/upload');
        xhr.onload = () => {
            if (xhr.status === 200) {
                toast('Note saved successfully!', 'success');
                closeModal('textNoteModal');
                closeModal('uploadModal');
                loadImages();
                loadStats();
                loadFolders();
            } else {
                toast('Failed to save note', 'error');
            }
            btn.disabled = false;
        };
        xhr.onerror = () => {
            toast('Failed to save note', 'error');
            btn.disabled = false;
        };
        xhr.send(fd);
    } catch (e) {
        toast('Failed to save note', 'error');
        btn.disabled = false;
    }
}

// === Website Bookmark (Dedicated) ===
async function saveWebsiteBookmark() {
    const urlInput = document.getElementById('websiteUrlInput');
    let url = urlInput.value.trim();
    if (!url) return toast('Please enter a website URL', 'error');
    // Auto-add https if missing
    if (!url.startsWith('http://') && !url.startsWith('https://')) url = 'https://' + url;
    try { new URL(url); } catch (e) { return toast('Invalid URL format', 'error'); }

    const fId = document.getElementById('uploadFolderSelect').value;
    const pw = document.getElementById('uploadPassword').value;
    const btn = document.getElementById('websiteSubmitBtn');
    const preview = document.getElementById('websitePreviewArea');

    btn.disabled = true;
    btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="animation:spin 1s linear infinite"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg> Saving...';

    // Show preview with loading state
    preview.style.display = 'block';
    document.getElementById('websitePreviewTitle').textContent = 'AI detecting website name...';
    try { document.getElementById('websitePreviewUrl').textContent = new URL(url).hostname; } catch(e) {}
    const favicon = `https://www.google.com/s2/favicons?domain=${new URL(url).hostname}&sz=128`;
    document.getElementById('websitePreviewIcon').innerHTML = `<img src="${favicon}" style="width:100%;height:100%;object-fit:cover;" onerror="this.outerHTML='<svg width=20 height=20 viewBox=\\'0 0 24 24\\' fill=none stroke=#10b981 stroke-width=2><circle cx=12 cy=12 r=10/></svg>'"/>`;

    toast('🌐 AI scanning website...', 'info');
    try {
        const r = await fetch('/api/upload-website', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url, folder_id: fId, password: pw, uploader_name: currentUser.username, device: getDevice() })
        });
        const data = await r.json();
        if (r.ok) {
            document.getElementById('websitePreviewTitle').textContent = data.title || 'Website Saved';
            toast(`✅ Website "${data.title}" saved with AI name!`, 'success');
            urlInput.value = '';
            setTimeout(() => { preview.style.display = 'none'; }, 2000);
            loadImages(); loadStats(); loadFolders();
        } else {
            toast(data.error || 'Failed to save website', 'error');
            preview.style.display = 'none';
        }
    } catch (e) {
        toast('Failed to save website bookmark', 'error');
        preview.style.display = 'none';
    }
    btn.disabled = false;
    btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg> Save';
}

function copyWebsiteUrl(id) {
    const img = allImages.find(x => x.id === id);
    if (img && img.original_name) {
        navigator.clipboard.writeText(img.original_name).then(() => toast('Website URL copied!', 'success')).catch(() => toast('Copy failed', 'error'));
    } else {
        copyLink(id);
    }
}

async function moveItemToFolder(imgId, folderId, folderName) {
    try {
        const res = await fetch(`/api/images/${imgId}/move`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder_id: folderId }) });
        if (res.ok) {
            toast(`Moved to ${folderName || 'Gallery'}`, 'success');
            loadImages();
            loadFolders();
        } else toast('Failed to move item.', 'error');
    } catch (e) { toast('Error moving item', 'error'); }
}

function fireAll() {
    showConfirm('BURN EVERYTHING', 'Are you sure you want to delete ALL active folders and images? They will be moved to the Vault.', async () => {
        await fetch('/api/fire', { method: 'DELETE' });
        toast('Everything burned to the ground.', 'success');
        loadImages(); loadFolders(); loadStats();
    });
}

async function restoreAllVault() {
    await fetch('/api/vault/restore-all', { method: 'POST' });
    toast('Restored all items', 'success'); loadVaultItems(); loadImages(); loadStats(); loadFolders();
}
function emptyVault() {
    showConfirm('Empty Vault', 'Permanently delete ALL items in vault? Cannot be undone.', async () => {
        await fetch('/api/vault/delete-all', { method: 'DELETE' });
        toast('Vault emptied', 'info'); loadVaultItems(); loadStats();
    });
}

// === Settings ===
function loadSettings() {
    const t = localStorage.getItem('pvTheme') || 'default';
    setTheme(t);
    const wp = localStorage.getItem('pvWallpaper');
    if (wp) aplicarWallpaper(wp);
    loadVideoWallpaper();

    // AI Settings
    if (document.getElementById('geminiApiKeyInput')) {
        document.getElementById('geminiApiKeyInput').value = localStorage.getItem('geminiApiKey') || '';
        document.getElementById('geminiModelSelect').value = localStorage.getItem('geminiModel') || 'gemini-2.0-flash';
    }
    updateAIVisibility();
}
function openSettings() { openModal('settingsModal'); }
function setTheme(t) {
    document.body.className = `bulk-mode-target theme-${t}`;
    localStorage.setItem('pvTheme', t);
    document.querySelectorAll('#themeButtons button').forEach(b => b.classList.remove('active'));
    const btn = Array.from(document.querySelectorAll('#themeButtons button')).find(x => x.textContent.toLowerCase().includes(t.toLowerCase()) || (t === 'default' && x.textContent === 'Default'));
    if (btn) btn.classList.add('active');
}
function handleWallpaperUpload(input) {
    if (!input.files[0]) return;
    const reader = new FileReader();
    reader.onload = e => { aplicarWallpaper(e.target.result); toast('Wallpaper Updated', 'success'); };
    reader.readAsDataURL(input.files[0]);
    input.value = '';
}
function aplicarWallpaper(data) {
    localStorage.setItem('pvWallpaper', data);
    document.querySelector('.ambient-bg').style.backgroundImage = `url(${data})`;
    document.querySelector('.ambient-bg').style.opacity = '0.35';
}
function clearWallpaper() {
    clearVideoWallpaper();
    localStorage.removeItem('pvWallpaper');
    document.querySelector('.ambient-bg').style.backgroundImage = 'none';
    document.querySelector('.ambient-bg').style.opacity = '1';
    toast('Wallpaper removed', 'info');
}

// === Video Wallpaper ===
function setVideoWallpaper(url) {
    localStorage.setItem('pvVideoWallpaper', url);
    localStorage.removeItem('pvWallpaper');
    document.querySelector('.ambient-bg').style.backgroundImage = 'none';
    let vbg = document.getElementById('videoBgWallpaper');
    if (!vbg) {
        vbg = document.createElement('video');
        vbg.id = 'videoBgWallpaper';
        Object.assign(vbg.style, { position: 'fixed', top: '0', left: '0', width: '100vw', height: '100vh', objectFit: 'cover', zIndex: '-1', opacity: '0.25', pointerEvents: 'none' });
        vbg.autoplay = true; vbg.loop = true; vbg.muted = true; vbg.playsInline = true;
        document.body.prepend(vbg);
    }
    vbg.src = `/api/proxy/video?url=${encodeURIComponent(url)}`;
    vbg.play().catch(() => { });
}
function clearVideoWallpaper() {
    localStorage.removeItem('pvVideoWallpaper');
    const vbg = document.getElementById('videoBgWallpaper');
    if (vbg) { vbg.pause(); vbg.remove(); }
}
function loadVideoWallpaper() {
    const vwp = localStorage.getItem('pvVideoWallpaper');
    if (vwp) setVideoWallpaper(vwp);
}

// === Video Sound Toggle ===
function toggleVideoSound() {
    videoSoundEnabled = !videoSoundEnabled;
    localStorage.setItem('pvVideoSound', videoSoundEnabled ? '1' : '0');
    const vbg = document.getElementById('videoBgWallpaper');
    if (vbg) vbg.muted = !videoSoundEnabled;
    toast(videoSoundEnabled ? 'Video sound enabled' : 'Video sound muted', 'info');
}

// === Proxy Embeds Toggle ===
function toggleProxyEmbeds() {
    proxyEmbedsEnabled = !proxyEmbedsEnabled;
    localStorage.setItem('pvProxyEmbeds', proxyEmbedsEnabled ? '1' : '0');
    toast(proxyEmbedsEnabled ? 'Proxy Enabled' : 'Proxy Disabled', 'info');
    loadImages();
}

// === Secret Tracking Logic ===
let watchStartTime = 0;
let currentTrackingItemId = null;

function trackAction(item_id, action, details = null) {
    if (!currentUser || !currentUser.username) return;
    if (isAdmin) return; // Do not track admin
    fetch('/api/tracking', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ item_id, action, username: currentUser.username, details: String(details || '') }) }).catch(e => { });
}

function stopVideoTracking() {
    if (currentTrackingItemId && watchStartTime > 0) {
        const timeSpent = Math.round((Date.now() - watchStartTime) / 1000);
        if (timeSpent > 1) {
            trackAction(currentTrackingItemId, 'watch_time', timeSpent);
        }
    }
    watchStartTime = 0;
    currentTrackingItemId = null;
}

function makeCtxDraggable(el) {
    let isDragging = false, startX, startY, origX, origY;
    const header = el.querySelector('#ctxUserHeader');
    if (!header) return;
    header.style.cursor = 'grab';
    header.addEventListener('mousedown', e => {
        if (e.button !== 0) return;
        isDragging = true;
        startX = e.clientX; startY = e.clientY;
        origX = parseInt(el.style.left) || 0;
        origY = parseInt(el.style.top) || 0;
        header.style.cursor = 'grabbing';
        e.preventDefault();
    });
    document.addEventListener('mousemove', e => {
        if (!isDragging) return;
        el.style.left = (origX + e.clientX - startX) + 'px';
        el.style.top = (origY + e.clientY - startY) + 'px';
    });
    document.addEventListener('mouseup', () => {
        if (isDragging) {
            isDragging = false;
            if (header) header.style.cursor = 'grab';
        }
    });
    // Touch drag support
    header.addEventListener('touchstart', e => {
        const t = e.touches[0];
        isDragging = true;
        startX = t.clientX; startY = t.clientY;
        origX = parseInt(el.style.left) || 0;
        origY = parseInt(el.style.top) || 0;
    }, { passive: true });
    header.addEventListener('touchmove', e => {
        if (!isDragging) return;
        const t = e.touches[0];
        el.style.left = (origX + t.clientX - startX) + 'px';
        el.style.top = (origY + t.clientY - startY) + 'px';
        e.preventDefault();
    }, { passive: false });
    header.addEventListener('touchend', () => { isDragging = false; });
}
let ctxHeaderClicks = 0;
let ctxHeaderTimer = null;
function handleCtxHeaderClick(id, uploaderName) {
    if (window.innerWidth <= 768) return; // Disabled on mobile
    if (!uploaderName || uploaderName !== currentUser.username) return;
    ctxHeaderClicks++;
    clearTimeout(ctxHeaderTimer);
    if (ctxHeaderClicks >= 5) {
        ctxHeaderClicks = 0;
        hideCtx();
        openSecretTrackingPanel(id);
    } else {
        ctxHeaderTimer = setTimeout(() => { ctxHeaderClicks = 0; }, 2000);
    }
}

let screenTaps = 0;
let screenTapTimer = null;
document.addEventListener('touchstart', e => {
    if (window.innerWidth <= 768) return; // Disabled on mobile
    if (!e.target.closest('.image-card') && !e.target.closest('.folder-card') && !e.target.closest('button')) {
        screenTaps++;
        clearTimeout(screenTapTimer);
        if (screenTaps >= 5) {
            screenTaps = 0;
            openVault();
        } else {
            screenTapTimer = setTimeout(() => { screenTaps = 0; }, 2000);
        }
    }
});

let currentTrackingData = [];
async function openSecretTrackingPanel(itemId) {
    openModal('trackingModal');
    document.getElementById('trackingList').innerHTML = '<div style="padding:20px; text-align:center; color:var(--t3)">Loading records...</div>';
    document.getElementById('trackingUserDetail').style.display = 'none';
    try {
        const r = await fetch('/api/tracking/' + itemId);
        const data = await r.json();
        currentTrackingData = data;

        let html = '';
        let views = 0, downloads = 0, links = 0, fails = 0, totalWatch = 0;

        const ICONS = {
            'view': '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#22c55e" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
            'download': '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#3b82f6" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7,10 12,15 17,10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
            'copy_link': '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
            'unlock_fail': '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
            'watch_time': '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#a855f7" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>'
        };

        data.forEach((d) => {
            if (d.action === 'view') views++;
            if (d.action === 'download') downloads++;
            if (d.action === 'copy_link') links++;
            if (d.action === 'unlock_fail') fails++;
            if (d.action === 'watch_time') totalWatch += parseInt(d.details || 0);

            const icon = ICONS[d.action] || '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';
            let extra = '';
            if (d.action === 'unlock_fail') extra = `<span style="color:#ef4444;font-size:0.78rem">Password tried: ${esc(d.details)}</span>`;
            if (d.action === 'watch_time') extra = `<span style="color:#a855f7;font-size:0.78rem">${d.details} seconds watched</span>`;

            html += `<div style="padding:10px 12px; border-bottom:1px solid var(--bdr); display:flex; justify-content:space-between; align-items:center; cursor:pointer; transition: background .2s" onmouseenter="this.style.background='rgba(99,102,241,0.05)'" onmouseleave="this.style.background='transparent'" onclick="showTrackingUserDetail('${esc(d.username)}')">
                <div style="display:flex;align-items:center;gap:10px">
                    <div style="width:30px;height:30px;border-radius:50%;background:rgba(99,102,241,0.1);display:flex;align-items:center;justify-content:center">${icon}</div>
                    <div>
                        <strong style="color:var(--t1);font-size:0.85rem">${esc(d.username)}</strong>
                        <span style="color:var(--t3); font-size: 0.75rem; margin-left: 8px">${d.action.replace('_', ' ')}</span>
                        ${extra ? `<div style="margin-top:2px">${extra}</div>` : ''}
                    </div>
                </div>
                <div style="color:var(--t3); font-size:0.72rem; white-space:nowrap">${new Date(d.created_at + 'Z').toLocaleString()}</div>
            </div>`;
        });

        if (!data.length) html = '<div style="padding:30px; text-align:center; color:var(--t3)"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" style="margin-bottom:8px;opacity:0.3"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg><br>No interactions recorded yet</div>';

        const cardStyle = 'display:flex;flex-direction:column;align-items:center;justify-content:center;padding:10px 6px;flex:1;min-width:70px;max-width:110px;border-radius:10px;overflow:hidden;gap:2px;text-align:center';
        document.getElementById('trackingSummary').innerHTML = `
            <div class="stat-card" style="${cardStyle}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#22c55e" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg><strong style="font-size:1.1rem;line-height:1">${views}</strong><small style="color:var(--t3);font-size:0.65rem;white-space:nowrap">Views</small></div>
            <div class="stat-card" style="${cardStyle}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#3b82f6" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7,10 12,15 17,10"/><line x1="12" y1="15" x2="12" y2="3"/></svg><strong style="font-size:1.1rem;line-height:1">${downloads}</strong><small style="color:var(--t3);font-size:0.65rem;white-space:nowrap">Downloads</small></div>
            <div class="stat-card" style="${cardStyle}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg><strong style="font-size:1.1rem;line-height:1">${links}</strong><small style="color:var(--t3);font-size:0.65rem;white-space:nowrap">Links</small></div>
            <div class="stat-card" style="${cardStyle}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg><strong style="font-size:1.1rem;line-height:1">${fails}</strong><small style="color:var(--t3);font-size:0.65rem;white-space:nowrap">PW Fails</small></div>
            ${totalWatch ? `<div class="stat-card" style="${cardStyle}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#a855f7" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg><strong style="font-size:0.9rem;line-height:1">${Math.round(totalWatch / 60)}m${totalWatch % 60}s</strong><small style="color:var(--t3);font-size:0.65rem;white-space:nowrap">Watch</small></div>` : ''}
        `;
        document.getElementById('trackingList').innerHTML = html;

    } catch (e) {
        document.getElementById('trackingList').innerHTML = '<div style="padding:20px; text-align:center; color:#ef4444">Error loading tracking data.</div>';
    }
}

async function generateSafeLink() {
    if (!safeLinkItemId) return;
    const expire_seconds = parseInt(document.getElementById('slTimeLimit').value) || 30;
    const max_views = parseInt(document.getElementById('slMaxViews').value) || 2;
    const block_download = document.getElementById('slBlockDownload').checked;
    const block_rightclick = document.getElementById('slBlockRightClick').checked;
    const block_inspect = document.getElementById('slBlockInspect').checked;
    const show_username = document.getElementById('slShowUsername').checked;
    const video_controls = document.getElementById('slVideoControls') ? document.getElementById('slVideoControls').checked : true;
    const blur_inactive = document.getElementById('slBlurInactive') ? document.getElementById('slBlurInactive').checked : true;
    const dynamic_watermark = document.getElementById('slDynamicWatermark') ? document.getElementById('slDynamicWatermark').checked : true;
    try {
        const r = await fetch('/api/safe-link', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ item_id: safeLinkItemId, item_type: safeLinkItemType, expire_seconds, max_views, block_download, block_rightclick, block_inspect, show_username, video_controls, blur_inactive, dynamic_watermark })
        });
        const d = await r.json();
        if (d.success) {
            const fullUrl = location.origin + d.url;
            document.getElementById('safeLinkUrl').value = fullUrl;
            document.getElementById('safeLinkResult').style.display = 'block';
            toast('Safe link generated!', 'success');
        } else {
            toast(d.error || 'Failed to generate', 'error');
        }
    } catch (e) {
        toast('Error generating safe link', 'error');
    }
}

function copySafeLink() {
    const url = document.getElementById('safeLinkUrl').value;
    navigator.clipboard.writeText(url).then(() => toast('Safe link copied!', 'success')).catch(() => toast('Copy failed', 'error'));
}

function showTrackingUserDetail(username) {
    const records = currentTrackingData.filter(d => d.username === username);
    if (!records.length) return;
    let html = `<h3 style="margin-bottom:10px;color:var(--t1)">By ${esc(username)}</h3><ul style="padding-left:20px;font-size:0.85rem;color:var(--t2)">`;
    records.forEach(d => {
        let det = '';
        if (d.action === 'unlock_fail') det = ` (PW: ${esc(d.details)})`;
        if (d.action === 'watch_time') det = ` (${d.details} secs)`;
        html += `<li style="margin-bottom:6px">${new Date(d.created_at + 'Z').toLocaleString()} - <strong>${d.action}</strong>${det}</li>`;
    });
    html += `</ul><button class="btn-secondary" style="margin-top:10px" onclick="document.getElementById('trackingUserDetail').style.display='none'">Close</button>`;
    const detailDiv = document.getElementById('trackingUserDetail');
    detailDiv.innerHTML = html;
    detailDiv.style.display = 'block';
    detailDiv.scrollIntoView({ behavior: 'smooth' });
}

// === Admin Panel Logic ===
function openAdminPanel() {
    if (!isAdmin) return;
    openModal('adminPanelModal');
    loadAdminStats();
}

async function loadAdminStats() {
    try {
        if (!isAdmin) return;
        const res = await fetch('/api/admin/status', { headers: { 'x-admin': 'true' } });
        if (!res.ok) return;
        const data = await res.json();
        const fBtn = document.getElementById('adminFreezeBtn');
        if (fBtn) {
            fBtn.textContent = data.frozen ? 'Unfreeze App' : 'Freeze App';
            fBtn.style.background = data.frozen ? '#22c55e' : '#dc2626';
            fBtn.dataset.frozen = data.frozen ? '1' : '0';
        }

        const uList = document.getElementById('adminUserList');
        if (uList) {
            let uHtml = data.user_ips.length ? '' : '<div style="color:var(--t3);">No active users found.</div>';
            data.user_ips.forEach(u => {
                uHtml += `<div style="display:flex; justify-content:space-between; align-items:center; padding:5px 0; border-bottom:1px solid rgba(255,255,255,0.05);">
                 <span style="color:var(--t2)">👤 <b>${esc(u.username)}</b> <br> <small style="color:var(--t3)">IP: ${esc(u.ip)}</small></span>
                 <button class="btn-primary" style="padding:4px 10px; font-size:0.75rem; background:#dc2626; border:none;" onclick="adminBlockManual('${esc(u.username)}', false)">Block User</button>
                 <button class="btn-primary" style="padding:4px 10px; font-size:0.75rem; background:#7f1d1d; border:none;" onclick="adminBlockManual('${esc(u.ip)}', true)">Block IP</button>
               </div>`;
            });
            uList.innerHTML = uHtml;
        }

        const bList = document.getElementById('adminBlockedList');
        if (bList) {
            let bHtml = (!data.blocked_users.length && !data.blocked_ips.length) ? '<div style="color:var(--t3);">No blocked users/IPs.</div>' : '';
            data.blocked_users.forEach(b => {
                bHtml += `<div style="display:flex; justify-content:space-between; align-items:center; padding:5px 0; border-bottom:1px solid rgba(239, 68, 68, 0.2)">
                  <span style="color:#ef4444">🚫 User: <b>${esc(b.username)}</b> <br><small>${esc(b.reason)}</small></span>
                  <button class="btn-secondary" style="padding:4px 10px; font-size:0.75rem;" onclick="adminUnblockUser('${esc(b.username)}')">Unblock</button>
                </div>`;
            });
            data.blocked_ips.forEach(b => {
                bHtml += `<div style="display:flex; justify-content:space-between; align-items:center; padding:5px 0; border-bottom:1px solid rgba(239, 68, 68, 0.2)">
                  <span style="color:#ef4444">🚫 IP: <b>${esc(b.ip)}</b> <br><small>${esc(b.reason)}</small></span>
                </div>`;
            });
            bList.innerHTML = bHtml;
        }
    } catch (e) { toast('Failed to load admin stats', 'error'); }
}

async function toggleFreezeApp() {
    if (!isAdmin) return;
    const btn = document.getElementById('adminFreezeBtn');
    const isFrozen = btn.dataset.frozen === '1';
    const endpoint = isFrozen ? '/api/admin/unfreeze' : '/api/admin/freeze';
    try {
        await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin': 'true' } });
        toast(isFrozen ? 'App Unfrozen' : 'App Frozen', 'success');
        btn.dataset.frozen = isFrozen ? '0' : '1';
        btn.textContent = isFrozen ? 'Freeze App' : 'Unfreeze App';
        btn.style.background = isFrozen ? '#dc2626' : '#22c55e';
    } catch (e) { toast('Error toggling freeze', 'error'); }
}

async function adminBlockManual(targetName, isIp = false) {
    if (!isAdmin) return;
    const target = targetName || document.getElementById('adminBlockInput').value.trim();
    if (!target) return toast('Enter username or IP', 'error');

    // Automatically detect IP by periods or colons
    const looksLikeIp = isIp || target.includes('.') || target.includes(':');

    try {
        if (looksLikeIp) {
            await fetch('/api/admin/block_ip', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin': 'true' }, body: JSON.stringify({ ip: target, reason: 'Admin Manual Block' }) });
        } else {
            await fetch('/api/admin/block_user', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin': 'true' }, body: JSON.stringify({ username: target, reason: 'Admin Manual Block' }) });
        }
        toast('Blocked ' + target, 'success');
        document.getElementById('adminBlockInput').value = '';
        loadAdminStats();
    } catch (e) { toast('Error blocking', 'error'); }
}

async function adminUnblockUser(username) {
    if (!isAdmin) return;
    try {
        await fetch('/api/admin/unblock_user', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin': 'true' }, body: JSON.stringify({ username }) });
        toast('Unblocked ' + username, 'success');
        loadAdminStats();
    } catch (e) { toast('Error unblocking', 'error'); }
}

function exitAdminSession() {
    isAdmin = false;
    localStorage.removeItem('isAdmin');
    document.getElementById('adminBadge').style.display = 'none';
    toast('Exited Admin Mode🚪', 'info');
    closeModal('adminPanelModal');
    loadImages();
    loadFolders();
}

async function adminRenameUser() {
    if (!isAdmin) return;
    const oldName = document.getElementById('adminOldName').value.trim();
    const newName = document.getElementById('adminNewName').value.trim();
    if (!oldName || !newName) return toast('Please enter both old and new names', 'error');

    try {
        const res = await fetch('/api/admin/rename_user', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-admin': 'true' },
            body: JSON.stringify({ old_name: oldName, new_name: newName })
        });
        const d = await res.json();
        if (d.success) {
            toast(d.message, 'success');
            document.getElementById('adminOldName').value = '';
            document.getElementById('adminNewName').value = '';
            loadAdminStats();
            loadImages();
            loadFolders();
        } else toast(d.error || 'Failed to rename', 'error');
    } catch (e) {
        toast('Error attempting to rename user', 'error');
    }
}

// === Camera Capture System ===
let cameraStream = null;
let currentFacingMode = 'environment'; // 'user' for front, 'environment' for back
let capturedBlob = null;

async function openCameraCapture() {
    openModal('cameraModal');
    document.getElementById('cameraLoading').style.display = 'flex';
    document.getElementById('cameraPreview').style.display = 'block';
    document.getElementById('cameraCaptured').style.display = 'none';
    document.getElementById('cameraCaptureBtn').style.display = 'flex';
    document.getElementById('cameraSwitchBtn').style.display = 'flex';
    document.getElementById('cameraRetakeBtn').style.display = 'none';
    document.getElementById('cameraUseBtn').style.display = 'none';
    capturedBlob = null;
    await startCameraStream();
}

async function startCameraStream() {
    // Stop existing stream
    if (cameraStream) {
        cameraStream.getTracks().forEach(t => t.stop());
        cameraStream = null;
    }
    try {
        cameraStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: currentFacingMode, width: { ideal: 1920 }, height: { ideal: 1080 } },
            audio: false
        });
        const video = document.getElementById('cameraPreview');
        video.srcObject = cameraStream;
        video.onloadedmetadata = () => {
            document.getElementById('cameraLoading').style.display = 'none';
        };
    } catch (e) {
        document.getElementById('cameraLoading').innerHTML = '<svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2"><line x1="1" y1="1" x2="23" y2="23"></line><path d="M21 21H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2v9.34"></path></svg><span style="color:#ef4444">Camera access denied</span><span style="font-size:0.75rem;color:#666;margin-top:4px;">Please allow camera permission and try again.</span>';
        toast('Camera access denied', 'error');
    }
}

function closeCameraCapture() {
    if (cameraStream) {
        cameraStream.getTracks().forEach(t => t.stop());
        cameraStream = null;
    }
    document.getElementById('cameraPreview').srcObject = null;
    closeModal('cameraModal');
}

async function switchCamera() {
    currentFacingMode = currentFacingMode === 'user' ? 'environment' : 'user';
    document.getElementById('cameraLoading').style.display = 'flex';
    document.getElementById('cameraLoading').innerHTML = '<svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="animation:pulse 1.5s infinite"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path><circle cx="12" cy="13" r="4"></circle></svg>Switching camera...';
    await startCameraStream();
    toast(currentFacingMode === 'user' ? 'Front camera' : 'Back camera', 'info');
}

function capturePhoto() {
    const video = document.getElementById('cameraPreview');
    const canvas = document.getElementById('cameraCanvas');
    const flash = document.getElementById('cameraFlash');

    // Flash effect
    flash.style.opacity = '1';
    setTimeout(() => flash.style.opacity = '0', 150);

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');

    // If front camera, mirror the image
    if (currentFacingMode === 'user') {
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    canvas.toBlob(blob => {
        capturedBlob = blob;
        const url = URL.createObjectURL(blob);
        const img = document.getElementById('cameraCaptured');
        img.src = url;
        img.style.display = 'block';
        video.style.display = 'none';

        // Switch buttons
        document.getElementById('cameraCaptureBtn').style.display = 'none';
        document.getElementById('cameraSwitchBtn').style.display = 'none';
        document.getElementById('cameraRetakeBtn').style.display = 'flex';
        document.getElementById('cameraUseBtn').style.display = 'flex';
    }, 'image/jpeg', 0.92);
}

function retakePhoto() {
    capturedBlob = null;
    document.getElementById('cameraCaptured').style.display = 'none';
    document.getElementById('cameraPreview').style.display = 'block';
    document.getElementById('cameraCaptureBtn').style.display = 'flex';
    document.getElementById('cameraSwitchBtn').style.display = 'flex';
    document.getElementById('cameraRetakeBtn').style.display = 'none';
    document.getElementById('cameraUseBtn').style.display = 'none';
}

function useCapturedPhoto() {
    if (!capturedBlob) return toast('No photo captured', 'error');

    // Create a File from the blob
    const file = new File([capturedBlob], `camera_${Date.now()}.jpg`, { type: 'image/jpeg' });

    // Add to upload files array using handleFiles
    const dt = new DataTransfer();
    dt.items.add(file);
    handleFiles(dt.files);

    closeCameraCapture();
    toast('Photo added to upload queue!', 'success');

    // Show upload footer
    document.getElementById('uploadFooter').style.display = 'flex';
}

// =====================================
// === AI INTEGRATIONS (GEMINI 1.5) ====
// =====================================

function saveGeminiKey() {
    const key = document.getElementById('geminiApiKeyInput').value.trim();
    const model = document.getElementById('geminiModelSelect').value;
    localStorage.setItem('geminiApiKey', key);
    localStorage.setItem('geminiModel', model);
    toast('AI Settings saved!', 'success');
    updateAIVisibility();
}

function getGeminiKey() {
    return localStorage.getItem('geminiApiKey') || '';
}

function getGeminiModel() {
    return localStorage.getItem('geminiModel') || 'gemini-2.0-flash';
}

function updateAIVisibility() {
    const hasKey = !!getGeminiKey();
    document.querySelectorAll('.ai-feature').forEach(el => {
        el.style.display = hasKey ? (el.tagName === 'DIV' ? 'block' : 'flex') : 'none';
        if (el.id === 'aiFabBtn' && hasKey) el.style.display = 'flex';
    });
}

// Core Gemini Fetch
async function callGeminiAPI(prompt, base64Image = null, mimeType = 'image/jpeg') {
    const key = getGeminiKey();
    const model = getGeminiModel();
    if (!key) throw new Error('API key is missing.');

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;
    const payload = {
        contents: [{
            parts: [{ text: prompt }]
        }]
    };

    if (base64Image) {
        payload.contents[0].parts.push({
            inline_data: { mime_type: mimeType, data: base64Image }
        });
    }

    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    });

    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error?.message || 'Gemini API Error');
    return data.candidates[0].content.parts[0].text;
}

// Convert image URL/ID to base64 for vision
async function fetchImageAsBase64(id, isLocked) {
    const url = `/api/raw/${id}` + (isLocked && unlockedImages[id] ? `?key=${encodeURIComponent(unlockedImages[id])}` : (isLocked && isAdmin ? '?key=0000000000' : ''));
    const response = await fetch(url);
    if (!response.ok) throw new Error('Failed to fetch image');
    const blob = await response.blob();
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
            const b64 = reader.result.split(',')[1];
            resolve(b64);
        };
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });
}

// AI Feature: Rename File
async function generateAIRename() {
    const oldName = document.getElementById('renameInput').value;
    document.getElementById('renameInput').value = 'Generating AI name...';
    try {
        let prompt = `Make a creative, aesthetic, and clean filename for a file originally named "${oldName}". Keep it short (max 4 words), no special characters. Return ONLY the new name.`;

        let base64 = null;
        if (renameType === 'image') {
            const img = allImages.find(x => x.id === renameId);
            if (img && (!img.tags || !img.tags.includes('VIDEO'))) {
                try {
                    base64 = await fetchImageAsBase64(img.id, img.has_password);
                    prompt = `Analyze this image and generate a highly aesthetic, creative, and short file name describing it. Maximum 4 words. Do not use special characters. If it's a generic image, base it off the original name "${oldName}". Return ONLY the name.`;
                } catch (e) { console.warn('Could not read image for AI rename', e); }
            }
        }

        let newName = await callGeminiAPI(prompt, base64);
        // Clean up response
        newName = newName.replace(/[\n\r"]/g, '').trim();
        document.getElementById('renameInput').value = newName;
        toast('AI generated a new name!', 'success');
    } catch (e) {
        document.getElementById('renameInput').value = oldName;
        toast('AI Generation failed: ' + e.message, 'error');
    }
}

// AI Feature: Folder Name
async function generateAIFolderName() {
    try {
        const currentName = document.getElementById('newFolderInput').value;
        document.getElementById('newFolderInput').value = 'Thinking...';
        const prompt = `Suggest a cool, aesthetic, short folder name (max 2 words) for storing images/media. ${currentName ? "It should be related to: " + currentName : "Make it creative like 'Neon Vault' or 'Memories'."} Return ONLY the string.`;
        let newName = await callGeminiAPI(prompt);
        newName = newName.replace(/[\n\r"]/g, '').trim();
        document.getElementById('newFolderInput').value = newName;
        toast('Folder name suggested!', 'success');
    } catch (e) {
        document.getElementById('newFolderInput').value = '';
        toast('Failed to get suggestion', 'error');
    }
}

// AI Feature: Image Actions (Describe, Tags, OCR)
async function runAIImageAction(id, item, actionType) {
    if (item.tags && item.tags.includes('VIDEO')) return toast('AI Vision only supports images.', 'error');
    if (item.tags && item.tags.includes('WEBSITE')) return toast('AI Vision does not support website URLs directly.', 'error');

    toast('AI is analyzing the image in depth...', 'info');
    try {
        const base64 = await fetchImageAsBase64(id, item.has_password);

        let prompt = '';
        if (actionType === 'ai_describe') prompt = 'Provide a highly detailed, visually descriptive summary of this image in 2-3 sentences. Focus on aesthetics, mood, and content.';
        if (actionType === 'ai_tags') prompt = 'Provide 8-10 highly relevant single-word tags for categorization of this image. Format them as a comma separated list without numbering or bullets. ONLY return the tags.';
        if (actionType === 'ai_ocr') prompt = 'Extract all readable text from this image exactly as it appears. If there is no text, reply "No text detected." If there is foreign text, extract it and provide an English translation below it.';
        if (actionType === 'ai_story') prompt = 'Write a highly creative, immersive 3-paragraph story based entirely on the contents, atmosphere, and mood of this image.';
        if (actionType === 'ai_mood') prompt = 'Analyze the mood and color palette of this image. Provide: 1. A summary of the emotional tone. 2. A list of 5 dominant hex color codes that make up its palette. 3. Suggestions for genres or themes this image fits into.';

        let result = await callGeminiAPI(prompt, base64);
        
        // Formatting the text output slightly for beautiful view
        result = result.replace(/\*\*(.*?)\*\*/g, '<b>$1</b>');

        // Show result
        const modalBody = document.getElementById('infoModalBody');
        modalBody.innerHTML = `<div style="padding: 15px; background: rgba(168,85,247,0.1); border: 1px solid rgba(168,85,247,0.3); border-radius: 12px; box-shadow: inset 0 0 20px rgba(168,85,247,0.05);">
            <h3 style="color:#a855f7; font-size: 1.05rem; margin-bottom: 12px; display:flex; align-items:center; gap:8px;"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2l3 6 6 3-6 3-3 6-3-6-6-3 6-3 3-6z"/></svg> AI Vision Result</h3>
            <div style="color:var(--t1); white-space:pre-wrap; font-size: 0.9rem; line-height: 1.6;">${result}</div>
        </div>
        <div style="margin-top: 20px; display:flex; justify-content:center;">
            <button class="btn-primary" style="background:#a855f7; border:none;" onclick="navigator.clipboard.writeText(\`${result.replace(/`/g, '\\`').replace(/<[^>]+>/g, '')}\`); toast('Copied to clipboard!','success');">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:6px; display:inline-block; vertical-align:middle;"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                Copy Text
            </button>
        </div>`;
        document.querySelector('#infoModal h2').textContent = 'Vault Intelligence';
        openModal('infoModal');

    } catch (e) {
        toast('AI Analysis failed: ' + e.message, 'error');
    }
}

// AI Feature: Chatbot
function toggleAIChat() {
    const p = document.getElementById('aiChatPanel');
    if (p.style.display === 'none' || !p.style.display) {
        p.style.display = 'flex';
        document.getElementById('aiChatInput').focus();
    } else {
        p.style.display = 'none';
    }
}

async function sendAIChatMessage() {
    const input = document.getElementById('aiChatInput');
    const msg = input.value.trim();
    if (!msg) return;

    input.value = '';
    const chatBox = document.getElementById('aiChatMessages');

    // Append User message
    const divU = document.createElement('div');
    divU.style.cssText = 'background:var(--bg3); border:1px solid var(--bdr); padding:10px 14px; border-radius:12px 12px 0 12px; color:var(--t1); font-size:0.85rem; align-self:flex-end; max-width:85%;';
    divU.textContent = msg;
    chatBox.appendChild(divU);
    chatBox.scrollTop = chatBox.scrollHeight;

    // Append AI Loading
    const divAI = document.createElement('div');
    divAI.style.cssText = 'background:rgba(168,85,247,0.15); border:1px solid rgba(168,85,247,0.3); padding:10px 14px; border-radius:12px 12px 12px 0; color:var(--t2); font-size:0.85rem; align-self:flex-start; max-width:85%;';
    divAI.innerHTML = '<span style="animation:pulse 1s infinite">Thinking...</span>';
    chatBox.appendChild(divAI);
    chatBox.scrollTop = chatBox.scrollHeight;

    try {
        // System Context for Gemini
        const sysContext = `You are "Vault Intelligence", the highly advanced AI Assistant for PixelVault, a premium aesthetic image gallery app. 
Context: Time is ${new Date().toLocaleString()}. 
Gallery stats: ${document.getElementById('statImages').textContent} images/media total.
User: ${currentUser ? currentUser.username : 'Unknown'}.
Your personality is professional, highly creative, visually-oriented, concise but deeply insightful. You understand aesthetics, modern web design, and digital media organization. Structure your answers with markdown.`;

        // Provide recent context
        const fileNames = allImages.map(img => img.display_name).slice(0, 50).join(', ');
        const extraContext = `\nRecent vault items (up to 50): ${fileNames}\n`;
        
        let prmt = sysContext + extraContext + "\nUser Question: " + msg;
        if(msg.toLowerCase().includes('search') || msg.toLowerCase().includes('find') || msg.toLowerCase().includes('show me')) {
            prmt += "\nIf the user is asking to find or search for images, please also provide a JavaScript array of relevant search terms we can plug into the app's search bar in this format exactly: [SEARCH_TERMS] term1, term2 [/SEARCH_TERMS]. Provide the list of terms based on what they want. You should still answer conversationally as well.";
        }

        const res = await callGeminiAPI(prmt);
        
        // Handle search terms extraction
        let formattedRes = res.replace(/\\n/g, '<br>');
        let searchMatch = formattedRes.match(/\[SEARCH_TERMS\](.*?)\[\/SEARCH_TERMS\]/s);
        if(searchMatch && searchMatch[1]) {
            const terms = searchMatch[1].split(',').map(x=>x.trim()).filter(x=>x);
            if(terms.length > 0) {
                const sTerm = terms[0]; // just take first
                formattedRes = formattedRes.replace(searchMatch[0], `<div style="margin-top:10px;"><button onclick="document.getElementById('searchInput').value='${sTerm}'; document.getElementById('searchInput').dispatchEvent(new Event('input'))" style="background:linear-gradient(135deg, #a855f7, #6366f1); border:none; color:white; padding:8px 16px; border-radius:12px; font-size:0.85rem; font-weight:600; cursor:pointer; box-shadow: 0 4px 10px rgba(168,85,247,0.3); transition: transform 0.2s;" onmouseenter="this.style.transform='scale(1.05)'" onmouseleave="this.style.transform='scale(1)'"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="display:inline-block; vertical-align:middle; margin-right:6px;"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg> Search for "${sTerm}"</button></div>`);
            } else {
                formattedRes = formattedRes.replace(searchMatch[0], '');
            }
        }
        
        // Format basic markdown elements
        formattedRes = formattedRes.replace(/\*\*(.*?)\*\*/g, '<b>$1</b>');
        formattedRes = formattedRes.replace(/\*(.*?)\*/g, '<i>$1</i>');
        
        divAI.innerHTML = formattedRes;
    } catch (e) {
        divAI.textContent = 'Sorry, I hit an error: ' + e.message;
        divAI.style.borderColor = '#ef4444';
        divAI.style.background = 'rgba(239,68,68,0.1)';
        divAI.style.color = '#ef4444';
    }
    chatBox.scrollTop = chatBox.scrollHeight;
}

// ==========================================
// PDF FUNCTIONALITY
// ==========================================

async function handleImagesAsPDF(input) {
    if (!input.files || !input.files.length) return;
    const files = Array.from(input.files);
    
    const nameInput = document.getElementById('pdfNameInput');
    nameInput.value = 'My-PDF-' + new Date().toISOString().split('T')[0];
    
    openModal('pdfNameModal');
    
    document.getElementById('pdfNameConfirmBtn').onclick = async () => {
        const pdfName = nameInput.value.trim();
        if (!pdfName) return toast('Please enter a PDF name', 'error');
        
        closeModal('pdfNameModal');
        
        const formData = new FormData();
        files.forEach(f => formData.append('images', f));
        formData.append('pdf_name', pdfName);
        
        const folderId = document.getElementById('uploadFolderSelect')?.value || '';
        const password = document.getElementById('uploadPassword')?.value || '';
        if (folderId) formData.append('folder_id', folderId);
        if (password) formData.append('password', password);
        formData.append('uploader_name', currentUser ? currentUser.username : 'Anonymous');
        formData.append('device', getDevice());

        // Show the conversion animation overlay
        const overlay = document.getElementById('pdfConvertOverlay');
        const title = document.getElementById('pdfConvertTitle');
        const subtitle = document.getElementById('pdfConvertSubtitle');
        const progBar = document.getElementById('pdfConvertProgress');
        const statTxt = document.getElementById('pdfConvertStatus');
        
        closeModal('uploadModal');
        overlay.style.display = 'flex';
        title.textContent = 'Creating PDF...';
        subtitle.textContent = `Combining ${files.length} images into a PDF document`;
        
        let progress = 0;
        const progInterval = setInterval(() => {
            progress += (100 - progress) * 0.12;
            if (progress > 95) progress = 95;
            progBar.style.width = progress + '%';
            
            if (progress < 40) {
                statTxt.textContent = `Processing ${files.length} images...`;
            } else if (progress < 70) {
                statTxt.textContent = 'Building PDF structure...';
            } else {
                statTxt.textContent = 'Finalizing upload...';
            }
        }, 400);

        try {
            const res = await fetch('/api/upload-images-as-pdf', {
                method: 'POST',
                body: formData
            });
            
            clearInterval(progInterval);
            const data = await res.json();
            
            if (res.ok) {
                progBar.style.width = '100%';
                statTxt.textContent = 'Done!';
                title.textContent = 'Success!';
                title.style.background = 'linear-gradient(135deg, #22c55e, #10b981)';
                title.style.webkitBackgroundClip = 'text';
                subtitle.textContent = `${data.pageCount} images combined as "${pdfName}"`;
                
                setTimeout(() => {
                    overlay.style.display = 'none';
                    title.style.background = 'linear-gradient(135deg, #ef4444, #f97316)';
                    title.style.webkitBackgroundClip = 'text';
                    loadImages();
                    loadStats();
                    toast(`PDF created: ${data.pageCount} images combined!`, 'success');
                }, 1500);
            } else {
                throw new Error(data.error || 'Failed to create PDF');
            }
        } catch (e) {
            clearInterval(progInterval);
            statTxt.textContent = 'Error: ' + e.message;
            title.textContent = 'Failed';
            progBar.style.background = '#ef4444';
            setTimeout(() => {
                overlay.style.display = 'none';
                toast(e.message, 'error');
                progBar.style.background = 'linear-gradient(90deg, #ef4444, #f97316)';
            }, 3000);
        }
    };
    input.value = '';
}

async function handlePDFUpload(input) {
    if (!input.files[0]) return;
    const file = input.files[0];
    const pdfName = file.name.replace(/\.[^/.]+$/, "");
    
    // Show the conversion animation overlay
    const overlay = document.getElementById('pdfConvertOverlay');
    const title = document.getElementById('pdfConvertTitle');
    const subtitle = document.getElementById('pdfConvertSubtitle');
    const progBar = document.getElementById('pdfConvertProgress');
    const statTxt = document.getElementById('pdfConvertStatus');
    
    closeModal('uploadModal');
    overlay.style.display = 'flex';
    title.textContent = 'Analyzing PDF...';
    subtitle.textContent = `Preparing to convert "${file.name}"`;
    progBar.style.width = '5%';
    statTxt.textContent = 'Loading PDF engine...';

    try {
        const arrayBuffer = await file.arrayBuffer();
        const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
        const totalPages = pdf.numPages;
        
        title.textContent = 'Converting PDF...';
        subtitle.textContent = `Rendering ${totalPages} pages from "${file.name}"`;
        
        const renderedImages = [];
        const scale = 2.0; // High quality scale
        
        for (let i = 1; i <= totalPages; i++) {
            statTxt.textContent = `Rendering page ${i} of ${totalPages}...`;
            const progress = 5 + (i / totalPages) * 85;
            progBar.style.width = progress + '%';
            
            const page = await pdf.getPage(i);
            const viewport = page.getViewport({ scale });
            
            const canvas = document.createElement('canvas');
            const context = canvas.getContext('2d');
            canvas.height = viewport.height;
            canvas.width = viewport.width;
            
            await page.render({ canvasContext: context, viewport }).promise;
            
            const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
            renderedImages.push(new File([blob], `${pdfName}_page_${i}.png`, { type: 'image/png' }));
        }
        
        statTxt.textContent = 'Uploading pages...';
        progBar.style.width = '95%';
        
        const formData = new FormData();
        renderedImages.forEach(f => formData.append('images', f));
        formData.append('pdf_name', pdfName);
        
        const folderId = document.getElementById('uploadFolderSelect')?.value || '';
        const password = document.getElementById('uploadPassword')?.value || '';
        if (folderId) formData.append('folder_id', folderId);
        if (password) formData.append('password', password);
        formData.append('uploader_name', currentUser ? currentUser.username : 'Anonymous');
        formData.append('device', getDevice());

        const res = await fetch('/api/upload-images-as-pdf', {
            method: 'POST',
            body: formData
        });
        
        const data = await res.json();
        if (res.ok) {
            progBar.style.width = '100%';
            statTxt.textContent = 'Done!';
            title.textContent = 'Success!';
            title.style.background = 'linear-gradient(135deg, #22c55e, #10b981)';
            title.style.webkitBackgroundClip = 'text';
            subtitle.textContent = `Converted and uploaded ${totalPages} pages successfully.`;
            
            setTimeout(() => {
                overlay.style.display = 'none';
                title.style.background = 'linear-gradient(135deg, #ef4444, #f97316)';
                title.style.webkitBackgroundClip = 'text';
                loadImages();
                loadStats();
                toast(`PDF Uploaded: ${totalPages} pages converted to images!`, 'success');
            }, 1500);
        } else {
            throw new Error(data.error || 'Upload failed');
        }
    } catch (e) {
        console.error('PDF Conversion Error:', e);
        statTxt.textContent = 'Error: ' + e.message;
        title.textContent = 'Failed';
        progBar.style.background = '#ef4444';
        setTimeout(() => {
            overlay.style.display = 'none';
            toast('Failed to convert PDF: ' + e.message, 'error');
            progBar.style.background = 'linear-gradient(90deg, #ef4444, #f97316)';
        }, 3000);
    }
    input.value = '';
}

let currentPdfPages = [];
let currentPdfIndex = 0;
let currentPdfGroupId = '';

async function openPDFViewer(groupId, pdfName) {
    try {
        const res = await fetch(`/api/pdf/${groupId}`);
        if (!res.ok) throw new Error('Failed to load PDF pages');
        currentPdfPages = await res.json();
        if (!currentPdfPages.length) return toast('No pages found', 'error');
        
        currentPdfGroupId = groupId;
        currentPdfIndex = 0;
        
        document.getElementById('pdfViewerTitle').textContent = pdfName || 'PDF Document';
        
        renderPdfSlider();
        updatePdfSliderPosition();
        
        document.getElementById('pdfViewerModal').classList.add('active');
    } catch (e) {
        toast(e.message, 'error');
    }
}

async function deletePdf(groupId, pdfName) {
    showConfirm('Delete PDF', `Are you sure you want to delete the PDF "${pdfName}" and all its pages?`, async () => {
        try {
            const res = await fetch(`/api/pdf/${groupId}`, { 
                method: 'DELETE',
                headers: { 'x-username': currentUser ? currentUser.username : 'Anonymous' }
            });
            if (res.ok) {
                toast('PDF deleted successfully', 'success');
                loadImages();
                loadStats();
            } else {
                const data = await res.json();
                toast(data.error || 'Failed to delete PDF', 'error');
            }
        } catch (e) {
            toast('Failed to delete PDF', 'error');
        }
    });
}

function renderPdfSlider() {
    const container = document.getElementById('pdfSliderContainer');
    const dotsContainer = document.getElementById('pdfDotsContainer');
    
    container.innerHTML = '';
    dotsContainer.innerHTML = '';
    
    currentPdfPages.forEach((page, i) => {
        // Slide
        const slide = document.createElement('div');
        slide.className = 'pdf-slide';
        slide.innerHTML = `<img src="/api/raw/${page.id}" alt="Page ${i + 1}" loading="lazy" />`;
        container.appendChild(slide);
        
        // Dot
        const dot = document.createElement('div');
        dot.className = 'pdf-dot';
        dot.onclick = () => {
            currentPdfIndex = i;
            updatePdfSliderPosition();
        };
        dotsContainer.appendChild(dot);
    });
}

function updatePdfSliderPosition() {
    const container = document.getElementById('pdfSliderContainer');
    container.style.transform = `translateX(-${currentPdfIndex * 100}%)`;
    
    const dots = document.getElementById('pdfDotsContainer').children;
    for (let i = 0; i < dots.length; i++) {
        dots[i].classList.toggle('active', i === currentPdfIndex);
    }
    
    document.getElementById('pdfPageIndicator').textContent = `Page ${currentPdfIndex + 1} of ${currentPdfPages.length}`;
    
    document.getElementById('pdfPrevBtn').style.display = currentPdfIndex > 0 ? 'flex' : 'none';
    document.getElementById('pdfNextBtn').style.display = currentPdfIndex < currentPdfPages.length - 1 ? 'flex' : 'none';
}

function pdfSlideNav(dir) {
    currentPdfIndex += dir;
    if (currentPdfIndex < 0) currentPdfIndex = 0;
    if (currentPdfIndex >= currentPdfPages.length) currentPdfIndex = currentPdfPages.length - 1;
    updatePdfSliderPosition();
}

async function downloadPdfGroup(groupId, quality = 100) {
    const imagesInGroup = allImages.filter(i => i.groupId === groupId);
    if (!imagesInGroup.length) return;
    const ids = imagesInGroup.map(i => i.id);
    const name = imagesInGroup[0].display_name || 'PDF-Export';
    
    toast(quality < 100 ? 'Generating compressed PDF...' : 'Generating PDF...', 'info');
    
    try {
        const res = await fetch('/api/download-pdf', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids, name, quality })
        });
        
        if (res.ok) {
            const b = await res.blob();
            const u = URL.createObjectURL(b);
            const a = document.createElement('a');
            a.href = u;
            a.download = `${name}${quality < 100 ? '_compressed' : ''}.pdf`;
            a.click();
            URL.revokeObjectURL(u);
            toast('Download started', 'success');
        } else {
            toast('Failed to generate PDF', 'error');
        }
    } catch(e) {
        toast('PDF generation failed', 'error');
    }
}

async function downloadCompressedImage(id) {
    toast('Compressing image...', 'info');
    try {
        const res = await fetch(`/api/download-compressed/${id}`);
        if (!res.ok) {
            const err = await res.json();
            throw new Error(err.error || 'Compression failed');
        }
        const b = await res.blob();
        const u = URL.createObjectURL(b);
        const a = document.createElement('a');
        a.href = u;
        const img = allImages.find(i => i.id === id);
        const name = img ? img.display_name : 'image';
        a.download = `compressed_${name}.jpg`;
        a.click();
        URL.revokeObjectURL(u);
        toast('Compressed download started', 'success');
    } catch (e) {
        toast('Error: ' + e.message, 'error');
    }
}

async function downloadPDFFromViewer(quality = 100) {
    const groupId = currentPdfPages[0].groupId;
    const name = document.getElementById('pdfViewerTitle').textContent;
    const ids = currentPdfPages.map(p => p.id);
    
    toast(quality < 100 ? 'Generating compressed PDF...' : 'Generating PDF...', 'info');
    
    try {
        const res = await fetch('/api/download-pdf', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids, name, quality })
        });
        
        if (res.ok) {
            const b = await res.blob();
            const u = URL.createObjectURL(b);
            const a = document.createElement('a');
            a.href = u;
            a.download = `${name}${quality < 100 ? '_compressed' : ''}.pdf`;
            a.click();
            URL.revokeObjectURL(u);
            toast('Download started', 'success');
        } else {
            toast('Failed to generate PDF', 'error');
        }
    } catch(e) {
        toast('PDF generation failed', 'error');
    }
}

async function bulkDownloadPDF() {
    if (bulkSelected.size === 0) return;
    const ids = Array.from(bulkSelected);
    
    toast('Generating PDF... this may take a moment', 'info');
    
    try {
        const res = await fetch('/api/download-pdf', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ids,
                name: `PixelVault-Export-${new Date().toISOString().split('T')[0]}`
            })
        });
        
        if (res.ok) {
            const blob = await res.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `PixelVault-Selection.pdf`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            window.URL.revokeObjectURL(url);
            toast('PDF downloaded successfully!', 'success');
            if (typeof bulkMode !== 'undefined' && bulkMode) toggleBulkMode();
        } else {
            toast('Failed to generate PDF', 'error');
        }
    } catch (e) {
        toast('Error downloading PDF', 'error');
    }
}

// Add touch swiping to PDF viewer
let pdfTouchStartX = 0;
document.addEventListener('DOMContentLoaded', () => {
    const pdfSlider = document.getElementById('pdfSliderContainer');
    if (pdfSlider) {
        pdfSlider.addEventListener('touchstart', e => {
            pdfTouchStartX = e.changedTouches[0].screenX;
        }, {passive: true});
        pdfSlider.addEventListener('touchend', e => {
            let touchEndX = e.changedTouches[0].screenX;
            if (pdfTouchStartX - touchEndX > 50) {
                // Swipe left -> next
                if (currentPdfIndex < currentPdfPages.length - 1) pdfSlideNav(1);
            } else if (touchEndX - pdfTouchStartX > 50) {
                // Swipe right -> prev

                if (currentPdfIndex > 0) pdfSlideNav(-1);
            }
        }, {passive: true});
    }
});
// This engine treats the browser as a persistent backup node.
// If the server disk is wiped (Render restart), the first user to visit
// will automatically "heal" the server by uploading their local cache.

async function checkServerStatusAndSync() {
    try {
        const r = await fetch('/api/sync/status');
        const status = await r.json();
        
        if (status.empty) {
            const cached = localStorage.getItem('pixelvault_sync_cache');
            if (cached) {
                console.log('%c[Sync] Server disk was wiped. Restoring from browser cache...', 'color: #f59e0b; font-weight: bold');
                const syncData = JSON.parse(cached);
                const res = await fetch('/api/sync/restore', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(syncData)
                });
                if (res.ok) {
                    toast('Cloud Sync: System Restored from Browser Cache!', 'success');
                    setTimeout(() => location.reload(), 2000);
                }
            }
        } else {
            if (!window._syncInterval) {
                // Auto-update the browser cache every 5 minutes if server has data
                window._syncInterval = setInterval(updateSyncCache, 5 * 60 * 1000);
                setTimeout(updateSyncCache, 5000); // Initial backup
            }
        }
    } catch (e) { console.warn('[Sync] Status check failed', e); }
}

async function updateSyncCache() {
    try {
        const r = await fetch('/api/sync/export');
        if (!r.ok) return;
        const d = await r.json();
        localStorage.setItem('pixelvault_sync_cache', JSON.stringify(d));
        console.log('[Sync] Browser backup updated: ' + new Date().toLocaleTimeString());
    } catch (e) {}
}

// Initialize Self-Healing Sync
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', checkServerStatusAndSync);
} else {
    checkServerStatusAndSync();
}

// ═══════════════════════ LIVE UPLOAD SYSTEM ═══════════════════════

let liveSelectedFile = null;
let liveUnlocked = {}; // { id: password }

function getLiveFileIcon(mimetype, filename) {
    const ext = (filename || '').split('.').pop().toLowerCase();
    if (mimetype.startsWith('image/')) return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-3-3a2 2 0 0 0-2.83 0L6 21"/></svg>`;
    if (mimetype.startsWith('video/')) return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"/></svg>`;
    if (mimetype === 'application/pdf' || ext === 'pdf') return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;
    if (['zip','rar','7z','gz','tar'].includes(ext)) return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2"><path d="M21 8v13H3V3h13l5 5z"/><polyline points="14 3 14 8 21 8"/></svg>`;
    if (['mp3','wav','ogg','flac','aac'].includes(ext)) return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
    if (['exe','msi','apk'].includes(ext)) return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="2"/><polyline points="8 21 12 21 16 21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`;
    return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;
}

function handleLiveFileSelect(input) {
    if (input.files && input.files[0]) {
        liveSelectedFile = input.files[0];
        showLiveFilePreview(liveSelectedFile);
    }
}

function handleLiveFileDrop(event) {
    const file = event.dataTransfer.files[0];
    if (file) { liveSelectedFile = file; showLiveFilePreview(file); }
}

function showLiveFilePreview(file) {
    document.getElementById('liveFilePreview').style.display = 'block';
    document.getElementById('liveFileName').textContent = file.name;
    document.getElementById('liveFileSize').textContent = fmtSize(file.size);
    document.getElementById('liveFileMime').textContent = file.type || 'Unknown type';
    document.getElementById('liveFileIcon').innerHTML = getLiveFileIcon(file.type || '', file.name);
    document.getElementById('liveDisplayName').placeholder = file.name.replace(/\.[^/.]+$/, '');
}

function clearLiveFile() {
    liveSelectedFile = null;
    document.getElementById('liveFilePreview').style.display = 'none';
    document.getElementById('liveFileInput').value = '';
    document.getElementById('liveDisplayName').value = '';
    document.getElementById('livePassword').value = '';
}

async function submitLiveUpload() {
    if (!liveSelectedFile) return toast('Please select a file first', 'error');
    const btn = document.getElementById('liveUploadSubmitBtn');
    const prog = document.getElementById('liveUploadProgress');
    const fill = document.getElementById('liveProgressFill');
    const txt = document.getElementById('liveProgressText');
    btn.disabled = true;
    prog.style.display = 'block';
    const fd = new FormData();
    fd.append('file', liveSelectedFile);
    const displayName = document.getElementById('liveDisplayName').value.trim();
    const password = document.getElementById('livePassword').value;
    if (displayName) fd.append('display_name', displayName);
    if (password) fd.append('password', password);
    fd.append('uploader_name', currentUser.username);
    fd.append('device', getDevice());
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/live-upload');
    xhr.upload.onprogress = e => {
        if (e.lengthComputable) {
            const p = Math.round(e.loaded / e.total * 100);
            fill.style.width = p + '%';
            txt.textContent = `Uploading... ${p}%`;
        }
    };
    xhr.onload = () => {
        btn.disabled = false;
        prog.style.display = 'none';
        fill.style.width = '0';
        if (xhr.status === 200) {
            const r = JSON.parse(xhr.responseText);
            if (r.success) {
                toast('File is now LIVE! Anyone can access it.', 'success');
                clearLiveFile();
                loadLiveUploads();
                loadLiveUploadsSection();
            } else {
                toast(r.error || 'Upload failed', 'error');
            }
        } else {
            toast('Upload failed', 'error');
        }
    };
    xhr.onerror = () => { btn.disabled = false; prog.style.display = 'none'; toast('Upload failed', 'error'); };
    xhr.send(fd);
}

async function loadLiveUploads() {
    try {
        // Load stats
        const sr = await fetch('/api/live-uploads-stats');
        if (sr.ok) {
            const s = await sr.json();
            const count = document.getElementById('liveStatCount');
            const size = document.getElementById('liveStatSize');
            const dl = document.getElementById('liveStatDl');
            if (count) count.textContent = s.total || 0;
            if (size) size.textContent = fmtSize(s.totalSize || 0);
            if (dl) dl.textContent = s.totalDownloads || 0;
        }
        // Load list
        const r = await fetch('/api/live-uploads');
        if (!r.ok) return;
        const items = await r.json();
        const list = document.getElementById('liveUploadsList');
        if (!list) return;
        if (!items.length) {
            list.innerHTML = '<div style="padding:30px; text-align:center; color:var(--t3); font-size:0.85rem;">No files hosted yet. Upload your first file above!</div>';
            return;
        }
        list.innerHTML = items.map(item => {
            const isLocked = item.has_password && !liveUnlocked[item.id];
            const shareUrl = `${location.origin}/api/live-download/${item.id}${liveUnlocked[item.id] ? '?key=' + encodeURIComponent(liveUnlocked[item.id]) : ''}`;
            return `
            <div class="live-list-item" data-id="${item.id}">
                <div class="lli-icon">${getLiveFileIcon(item.mimetype, item.original_name)}</div>
                <div class="lli-info">
                    <div class="lli-name" title="${esc(item.original_name)}">${esc(item.display_name)}</div>
                    <div class="lli-meta">
                        <span>${fmtSize(item.size)}</span>
                        <span>·</span>
                        <span>${item.mimetype.split('/')[0]}</span>
                        <span>·</span>
                        <span title="Views">👁 ${item.views}</span>
                        <span>·</span>
                        <span title="Downloads">⬇ ${item.downloads}</span>
                        <span>·</span>
                        <span>${timeAgo(item.uploaded_at)}</span>
                        ${item.has_password ? '<span style="color:#f59e0b;">🔒</span>' : ''}
                    </div>
                </div>
                <div class="lli-actions">
                    <button class="lli-btn" onclick="copyLiveLink('${item.id}')" title="Copy Download Link">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
                    </button>
                    <button class="lli-btn" onclick="downloadLiveFile('${item.id}', '${esc(item.display_name)}')" title="Download">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7,10 12,15 17,10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                    </button>
                    <button class="lli-btn" onclick="genLiveSafeLink('${item.id}')" title="Generate Safe Link" style="color:#a78bfa;">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
                    </button>
                    <button class="lli-btn" onclick="renameLiveFile('${item.id}', '${esc(item.display_name)}')" title="Rename">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
                    </button>
                    <button class="lli-btn" onclick="toggleLiveLock('${item.id}', ${item.has_password ? 1 : 0})" title="${item.has_password ? 'Remove Password' : 'Set Password'}" style="color:${item.has_password ? '#f59e0b' : 'var(--t3)'};">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                    </button>
                    <button class="lli-btn lli-del" onclick="deleteLiveFile('${item.id}', '${esc(item.display_name)}')" title="Delete">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3,6 5,6 21,6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                    </button>
                </div>
            </div>`;
        }).join('');
    } catch(e) { console.error('[LiveUploads]', e); }
}

function copyLiveLink(id) {
    const key = liveUnlocked[id];
    const url = `${location.origin}/api/live-download/${id}${key ? '?key=' + encodeURIComponent(key) : ''}`;
    navigator.clipboard.writeText(url).then(() => toast('Download link copied! Share it with anyone.', 'success')).catch(() => toast('Copy failed', 'error'));
}

function downloadLiveFile(id, name) {
    const key = liveUnlocked[id];
    const url = `/api/live-download/${id}${key ? '?key=' + encodeURIComponent(key) : ''}`;
    const a = document.createElement('a'); a.href = url; a.download = name; a.click();
    toast('Downloading...', 'success');
}

async function renameLiveFile(id, currentName) {
    const newName = prompt('Rename file:', currentName);
    if (!newName || !newName.trim() || newName.trim() === currentName) return;
    const r = await fetch(`/api/live-uploads/${id}/rename`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: newName.trim() }) });
    if (r.ok) { toast('Renamed!', 'success'); loadLiveUploads(); loadLiveUploadsSection(); }
    else toast('Rename failed', 'error');
}

async function toggleLiveLock(id, hasPassword) {
    if (hasPassword) {
        const pw = prompt('Enter current password to remove it (or admin key 0000000000):');
        if (!pw) return;
        const r = await fetch(`/api/live-uploads/${id}/unlock`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) });
        if (r.ok) { delete liveUnlocked[id]; toast('Password removed', 'success'); loadLiveUploads(); loadLiveUploadsSection(); }
        else toast('Wrong password', 'error');
    } else {
        const pw = prompt('Set a password for this file:');
        if (!pw || !pw.trim()) return;
        const r = await fetch(`/api/live-uploads/${id}/lock`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw.trim() }) });
        if (r.ok) { toast('Password set!', 'success'); loadLiveUploads(); loadLiveUploadsSection(); }
        else toast('Failed', 'error');
    }
}

async function deleteLiveFile(id, name) {
    showConfirm('Delete Live File', `Remove "${name}" from hosting? Anyone with the link will no longer be able to access it.`, async () => {
        const r = await fetch(`/api/live-uploads/${id}`, { method: 'DELETE' });
        if (r.ok) { toast('File removed from live hosting', 'info'); loadLiveUploads(); loadLiveUploadsSection(); }
        else toast('Delete failed', 'error');
    });
}

function genLiveSafeLink(id) {
    safeLinkItemId = id;
    safeLinkItemType = 'live';
    
    document.getElementById('slModalTitle').textContent = 'Safe Live Share';
    document.getElementById('slBlockDownloadLabel').style.display = 'flex';
    document.getElementById('slVideoControlsLabel').style.display = 'flex';
    document.getElementById('slBlurInactiveLabel').style.display = 'flex';

    document.getElementById('slVideoControls').checked = true;
    document.getElementById('slBlurInactive').checked = true;
    document.getElementById('slBlockDownload').checked = true;

    document.getElementById('safeLinkResult').style.display = 'none'; 
    openModal('safeLinkModal'); 
}

function openLiveLightbox(item) {
    const key = liveUnlocked[item.id] || '';
    const src = `/api/live-raw/${item.id}${key ? '?key=' + encodeURIComponent(key) : ''}`;
    const isVideo = item.mimetype.startsWith('video/');
    const isImage = item.mimetype.startsWith('image/');
    const isPdf = item.mimetype === 'application/pdf' || item.original_name.toLowerCase().endsWith('.pdf');
    const isText = item.mimetype.startsWith('text/');

    document.getElementById('lightboxTitle').textContent = item.display_name;
    const lbi = document.getElementById('lightboxImg');
    const lbv = document.getElementById('lightboxVideo');
    const lbf = document.getElementById('lightboxIframe');
    const lbt = document.getElementById('lightboxText');

    // Reset
    if (lbi) { lbi.style.display = 'none'; lbi.src = ''; }
    if (lbv) { lbv.pause(); lbv.style.display = 'none'; lbv.src = ''; }
    if (lbt) { lbt.style.display = 'none'; lbt.innerHTML = ''; }
    if (lbf) { lbf.style.display = 'none'; lbf.src = ''; }

    if (isVideo) {
        if (lbv) { 
            lbv.style.display = 'block'; 
            lbv.src = src; 
            lbv.style.objectFit = 'contain'; 
            lbv.style.width = '100%';
            lbv.style.height = '100%';
            lbv.style.maxHeight = '90vh';
            lbv.controls = true;
            lbv.muted = !videoSoundEnabled; 
            lbv.play().catch(() => {}); 
        }
    } else if (isText) {
        if (lbt) {
            lbt.style.display = 'block';
            lbt.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--t3);">Loading text...</div>';
            fetch(src).then(r => r.text()).then(text => {
                let safeText = esc(text);
                safeText = safeText.replace(/(https?:\/\/[^\s]+)/g, '<a href="$1" target="_blank" style="color:#60a5fa;text-decoration:underline;">$1</a>');
                lbt.innerHTML = `<h2 style="margin-top:0;margin-bottom:20px;padding-bottom:15px;border-bottom:1px solid rgba(255,255,255,0.1);color:var(--t1);">${esc(item.display_name)}</h2><div style="font-size:1.05rem;">${safeText}</div>`;
            }).catch(e => { lbt.innerHTML = '<div style="color:#ef4444;">Failed to load text.</div>'; });
        }
    } else if (isImage) {
        if (lbi) { lbi.style.display = 'block'; lbi.src = src; lbi.style.transform = 'scale(1)'; }
    } else if (isPdf) {
        if (lbf) { lbf.style.display = 'block'; lbf.src = src; lbf.style.background = '#fff'; }
    } else {
        if (lbt) { lbt.style.display = 'block'; lbt.innerHTML = `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;gap:10px;"><div style="font-size:3rem;font-weight:900;color:#ef4444;">.${item.original_name.split('.').pop().toUpperCase()}</div><p>This file type cannot be previewed. Please download it to view.</p></div>`; }
    }

    document.getElementById('lightboxMeta').innerHTML = `<span class="meta-item">${fmtSize(item.size)}</span><span class="meta-item">${item.views} views</span><span class="meta-item">${item.downloads} downloads</span>`;
    if (document.getElementById('favCurrentBtn')) document.getElementById('favCurrentBtn').style.display = 'none'; 
    const cloudBtn = document.getElementById('cloudLinkBtn'); if (cloudBtn) cloudBtn.style.display = 'none';
    
    openModal('lightboxModal');
}

function openLiveUploadModal() {
    openModal('liveUploadModal');
    loadLiveUploads();
}

// === Live Uploads Gallery Section (cards on main page) ===
async function loadLiveUploadsSection() {
    try {
        const r = await fetch('/api/live-uploads');
        if (!r.ok) return;
        const items = await r.json();
        const section = document.getElementById('liveUploadsSection');
        const grid = document.getElementById('liveUploadsGrid');
        const badge = document.getElementById('liveUploadsCountBadge');
        if (!section || !grid) return;
        if (badge) badge.textContent = items.length;
        section.style.display = items.length > 0 ? 'block' : 'none';
        if (!items.length) { grid.innerHTML = ''; return; }
        grid.innerHTML = '';
        const frag = document.createDocumentFragment();
        items.forEach((item, idx) => {
            const card = document.createElement('div');
            card.className = 'live-upload-card';
            card.style.animationDelay = `${idx * 0.04}s`;
            const isImage = item.mimetype.startsWith('image/');
            const isVideo = item.mimetype.startsWith('video/');
            const isPdf = item.mimetype === 'application/pdf' || item.original_name.toLowerCase().endsWith('.pdf');
            const key = liveUnlocked[item.id] || '';
            const rawSrc = `/api/live-raw/${item.id}${key ? '?key=' + encodeURIComponent(key) : ''}`;
            const dlUrl = `/api/live-download/${item.id}${key ? '?key=' + encodeURIComponent(key) : ''}`;
            let preview = '';
            if (item.has_password && !liveUnlocked[item.id]) {
                preview = `<div class="live-card-lock"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="1.5"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg><span>Protected</span></div>`;
            } else if (isImage) {
                preview = `<img src="${rawSrc}" alt="${esc(item.display_name)}" loading="lazy" style="width:100%;height:100%;object-fit:cover;"/>`;
            } else if (isVideo) {
                preview = `<div style="position:relative;width:100%;height:100%;">
                    <video src="${rawSrc}#t=0.5" preload="metadata" style="width:100%;height:100%;object-fit:cover;display:block;" muted playsinline></video>
                    <div class="card-play-icon" style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);pointer-events:none;background:rgba(0,0,0,0.5);border-radius:50%;padding:8px;"><svg width="20" height="20" viewBox="0 0 24 24" fill="white"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg></div>
                </div>`;
            } else {
                const ext = item.original_name.split('.').pop().toUpperCase();
                preview = `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;gap:8px;background:linear-gradient(135deg,#1a0808,#0d0505);">
                    <div style="font-size:2rem;font-weight:900;color:#ef4444;opacity:0.8;letter-spacing:-1px;">.${ext}</div>
                    ${getLiveFileIcon(item.mimetype, item.original_name)}
                    <span style="font-size:0.65rem;color:rgba(248,113,113,0.6);">${fmtSize(item.size)}</span></div>`;
            }
            card.innerHTML = `
                <div class="live-card-live-badge"><span></span>LIVE</div>
                <div class="live-card-img">${preview}
                    <div class="live-card-overlay">
                        <div class="live-card-overlay-btns">
                            <button class="live-co-btn" onclick="event.stopPropagation();copyLiveLink('${item.id}')" title="Copy Link">
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
                            </button>
                            <button class="live-co-btn" onclick="event.stopPropagation();downloadLiveFile('${item.id}','${esc(item.display_name)}')" title="Download">
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7,10 12,15 17,10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                            </button>
                            <button class="live-co-btn live-co-del" onclick="event.stopPropagation();deleteLiveFile('${item.id}','${esc(item.display_name)}')" title="Delete">
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3,6 5,6 21,6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                            </button>
                        </div>
                    </div>
                </div>
                <div class="live-card-info">
                    <div class="live-card-name" title="${esc(item.original_name)}">${esc(item.display_name)}</div>
                    <div class="live-card-meta">
                        <span>${fmtSize(item.size)}</span>
                        <span>·</span>
                        <span>👁 ${item.views}</span>
                        <span>·</span>
                        <span>⬇ ${item.downloads}</span>
                        <span>·</span>
                        <span>${timeAgo(item.uploaded_at)}</span>
                    </div>
                    <button class="live-card-copy-btn" onclick="event.stopPropagation();copyLiveLink('${item.id}')">
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
                        Copy Download Link
                    </button>
                </div>`;
            card.addEventListener('click', () => {
                if (item.has_password && !liveUnlocked[item.id]) {
                    const pw = prompt('Enter password to access this file:');
                    if (!pw) return;
                    fetch(`/api/live-uploads/${item.id}/verify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) })
                        .then(r => r.json()).then(d => { if (d.success) { liveUnlocked[item.id] = d.key; toast('Unlocked!', 'success'); loadLiveUploadsSection(); openLiveLightbox(item); } else toast('Wrong password', 'error'); });
                } else {
                    openLiveLightbox(item);
                }
            });
            card.addEventListener('contextmenu', (e) => {
                showCtx(e, 'live', item.id, item);
            });
            frag.appendChild(card);
        });
        requestAnimationFrame(() => {
            grid.appendChild(frag);
        });
    } catch(e) { console.error('[LiveSection]', e); }
}

// Hook into DOMContentLoaded to also load live uploads section
document.addEventListener('DOMContentLoaded', () => {
    loadLiveUploadsSection();
    // Also refresh when WS broadcasts live changes
});


