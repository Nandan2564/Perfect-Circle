window.dataLayer = window.dataLayer || [];
        function gtag(){dataLayer.push(arguments);}
        gtag('js', new Date());
        gtag('config', 'G-679XXG3353');

// ── Shape configuration ────────────────────────────────────────────────
    const SHAPES = {
        circle: { n: 0, name: 'Circle', emoji: '⭕', rotation: 0, titleSuffix: 'CIRCLE?' },
    };
    const SHAPE_KEYS = ['circle'];

    // SVG path data for header icon per shape
    const SHAPE_SVG = {
        circle: '<circle cx="50" cy="50" r="40"/>',
    };

    const PATH_SHAPE = 'circle';

    // ── Challenge link parsing ─────────────────────────────────────────────
    const urlParams = new URLSearchParams(window.location.search);
    const challengeScore = parseFloat(urlParams.get('c'));
    const challengeShape = SHAPE_KEYS.includes(urlParams.get('s')) ? urlParams.get('s') : null;
    const challengeName = (urlParams.get('n') || '').slice(0, 20);
    const hasChallenge = challengeScore > 0 && challengeScore < 100 && challengeShape;
    if (hasChallenge) {
        window.history.replaceState({}, '', window.location.pathname);
    }

    // ── State ──────────────────────────────────────────────────────────────
    let currentShape = 'circle';
    let currentScreen = 'start';
    let points = [];
    let isDrawing = false;
    let soundEnabled = true;
    let audioCtx = null;
    let center = { x: 0, y: 0 };
    let lastScore = 0;
    let sessionBest = 0;
    let currentRadius = 0;
    let wrongWayShown = false;
    let startAngle = null;
    let totalAngleTraversed = 0;
    let lastAngle = null;
    let lastMoveTime = 0;
    let currentLineWidth = 0;
    let drawingBBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };

    // Persistent state
    let bestShapeGhosts = {}; // { circle: { points, center } }
    const showGhost = true;
    let totalAttempts = 0;
    let currentStreak = 0;
    let bestStreak = 0;
    let shapeBests = {}; // { circle: 0 }

    // ── localStorage ──────────────────────────────────────────────────────
    function loadState() {
        try {
            const saved = localStorage.getItem('dtpc_state');
            if (saved) {
                const s = JSON.parse(saved);
                bestShapeGhosts = s.bestShapeGhosts || {};
                // Migrate old single ghost to per-shape if needed
                if (s.bestCirclePoints && !bestShapeGhosts.circle) {
                    bestShapeGhosts.circle = { points: s.bestCirclePoints, center: s.bestCircleCenter };
                }
                // showGhost is always true now (toggle removed)
                // totalAttempts resets to 0 each session
                bestStreak = s.bestStreak || 0;
                shapeBests = s.shapeBests || {};
                sessionBest = shapeBests[currentShape] || 0;
            }
        } catch (e) {}
    }
    function saveState() {
        try {
            localStorage.setItem('dtpc_state', JSON.stringify({
                bestShapeGhosts,
                totalAttempts, bestStreak, shapeBests
            }));
        } catch (e) {}
    }

    // ── Supabase config (global leaderboard) ─────────────────────────────
    // To enable global leaderboard visible to ALL visitors:
    // 1. Go to supabase.com → create free project
    // 2. SQL Editor → run:
    //    CREATE TABLE scores (
    //      id BIGSERIAL PRIMARY KEY,
    //      name TEXT NOT NULL DEFAULT 'Anonymous',
    //      score NUMERIC(4,1) NOT NULL,
    //      shape TEXT NOT NULL DEFAULT 'circle',
    //      created_at TIMESTAMPTZ DEFAULT NOW()
    //    );
    //    ALTER TABLE scores ENABLE ROW LEVEL SECURITY;
    //    CREATE POLICY "Anyone can read" ON scores FOR SELECT USING (true);
    //    CREATE POLICY "Anyone can insert" ON scores FOR INSERT WITH CHECK (true);
    // 3. Settings → API → copy URL and anon key below:
    const SUPABASE_URL = 'https://fqpgawovmhbimwauectr.supabase.co';
    const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZxcGdhd292bWhiaW13YXVlY3RyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzQwOTYzMTUsImV4cCI6MjA4OTY3MjMxNX0.ZR1JC_LMk8xQV36RfkgQFxNnxFph8w1NbDn4AAu6-rk';
    const useSupabase = SUPABASE_URL && SUPABASE_ANON_KEY;

    // ── Leaderboard ────────────────────────────────────────────────────────
    let supabaseCache = {};   // keyed by period: { day: [...], week: [...], month: [...], all: [...] }
    let supabaseCacheTime = {}; // timestamps per period
    const CACHE_TTL = 30000; // 30 seconds
    let playerName = sessionStorage.getItem('dtpc_name') || '';

    function getLocalLeaderboard() {
        try { return JSON.parse(localStorage.getItem('dtpc_leaderboard') || '[]'); } catch { return []; }
    }

    function addToLeaderboard(score, shape, name) {
        if (score <= 0 || score >= 99.5) return; // skip cheaters
        const entry = {
            score: parseFloat(score.toFixed(1)),
            shape,
            name: name || playerName || 'Anonymous',
            ts: Date.now(),
            date: new Date().toLocaleDateString('en-GB', { day:'2-digit', month:'short' })
        };
        // Local storage
        const board = getLocalLeaderboard();
        board.push(entry);
        board.sort((a, b) => b.score - a.score);
        board.splice(200);
        localStorage.setItem('dtpc_leaderboard', JSON.stringify(board));
        // Invalidate Supabase caches
        supabaseCacheTime = {};
        // Supabase insert, then re-fetch current period
        if (useSupabase) {
            fetch(`${SUPABASE_URL}/rest/v1/scores`, {
                method: 'POST',
                headers: {
                    'apikey': SUPABASE_ANON_KEY,
                    'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
                    'Content-Type': 'application/json',
                    'Prefer': 'return=minimal'
                },
                body: JSON.stringify({ name: entry.name, score: entry.score, shape })
            }).then(() => fetchSupabaseScores(currentRecordsPeriod, currentShape))
              .catch(err => console.warn('Supabase insert failed:', err));
        }
        renderRecordsPanel();
    }

    async function fetchSupabaseScores(period = 'all', shape = 'all') {
        if (!useSupabase) return;
        const cacheKey = period + ':' + shape;
        const now = Date.now();
        if (supabaseCache[cacheKey] && now - (supabaseCacheTime[cacheKey] || 0) < CACHE_TTL) {
            renderRecordsPanel();
            return;
        }
        try {
            let url = `${SUPABASE_URL}/rest/v1/scores?score=lt.99.5&order=score.desc`;
            // Scale limits by period — longer periods accumulate more high scores
            const limByPeriod = period === 'day' ? 50 : period === 'week' ? 200 : 500;
            if (shape !== 'all') url += `&shape=eq.${encodeURIComponent(shape)}&limit=${limByPeriod}`;
            else url += `&limit=${Math.min(limByPeriod * 2, 1000)}`;
            const DAY = 86400000, WEEK = 7 * DAY, MONTH = 30 * DAY;
            if (period === 'day') url += `&created_at=gte.${new Date(now - DAY).toISOString()}`;
            else if (period === 'week') url += `&created_at=gte.${new Date(now - WEEK).toISOString()}`;
            else if (period === 'month') url += `&created_at=gte.${new Date(now - MONTH).toISOString()}`;
            const res = await fetch(url, {
                headers: { 'apikey': SUPABASE_ANON_KEY, 'Authorization': `Bearer ${SUPABASE_ANON_KEY}` }
            });
            if (res.ok) {
                const data = await res.json();
                supabaseCache[cacheKey] = data.map(e => ({
                    score: parseFloat(e.score), shape: e.shape, name: e.name || 'Anonymous',
                    ts: new Date(e.created_at).getTime(),
                    date: new Date(e.created_at).toLocaleDateString('en-GB', { day:'2-digit', month:'short' })
                }));
                supabaseCacheTime[cacheKey] = now;
                document.getElementById('records-note').textContent = 'Global scores';
                renderRecordsPanel();
                // Also update leaderboard overlay if it's open
                if (leaderboardPanel && leaderboardPanel.classList.contains('show')) {
                    renderLeaderboard(lbFilter);
                }
            }
        } catch (err) {
            console.warn('Supabase fetch failed:', err);
        }
    }

    function getLeaderboardForPeriod(period, shape = 'all') {
        const cacheKey = period + ':' + shape;
        const supaEntries = supabaseCache[cacheKey] || [];
        const local = filterByPeriod(getLocalLeaderboard(), period);
        const filteredLocal = shape === 'all' ? local : local.filter(e => e.shape === shape);
        const merged = [...supaEntries, ...filteredLocal];
        merged.sort((a, b) => b.score - a.score);
        return merged;
    }

    function filterByPeriod(entries, period) {
        const now = Date.now();
        const DAY = 86400000, WEEK = 7 * DAY, MONTH = 30 * DAY;
        if (period === 'day') return entries.filter(e => now - (e.ts || 0) < DAY);
        if (period === 'week') return entries.filter(e => now - (e.ts || 0) < WEEK);
        if (period === 'month') return entries.filter(e => now - (e.ts || 0) < MONTH);
        return entries;
    }

    let currentRecordsPeriod = 'day';

    function esc(str) { const d = document.createElement('div'); d.textContent = str; return d.innerHTML; }

    function renderRecordsPanel() {
        const board = getLeaderboardForPeriod(currentRecordsPeriod, currentShape);
        // Deduplicate: best score per named player (Anonymous entries are kept as separate people)
        const seen = new Map();
        let anonIdx = 0;
        for (const e of board) {
            const rawName = (e.name || 'Anonymous').toLowerCase();
            const key = rawName === 'anonymous' ? `_anon_${anonIdx++}` : rawName;
            if (!seen.has(key)) seen.set(key, e);
        }
        const deduped = [...seen.values()];
        const list = document.getElementById('records-list');
        if (!list) return;
        if (deduped.length === 0) {
            list.innerHTML = `<li class="records-empty">No ${currentRecordsPeriod === 'all' ? '' : currentRecordsPeriod + ' '}records yet</li>`;
            return;
        }
        list.innerHTML = deduped.slice(0, 10).map((e, i) => {
            const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i+1}`;
            const rc = i === 0 ? 'r1' : i === 1 ? 'r2' : i === 2 ? 'r3' : '';
            return `<li class="records-entry">
                <span class="records-rank ${rc}">${medal}</span>
                <span class="records-name">${esc(e.name || 'Anonymous')}</span>
                <span class="records-score">${e.score.toFixed(1)}%</span>
            </li>`;
        }).join('');
    }

    function renderLeaderboard(filter = 'all') {
        const board = getLeaderboardForPeriod(lbPeriod, filter);
        // Deduplicate: best score per named player per shape (Anonymous kept as separate people)
        const seen = new Map();
        let anonIdx = 0;
        for (const e of [...board].sort((a, b) => b.score - a.score)) {
            const rawName = (e.name || 'Anonymous').toLowerCase();
            const key = rawName === 'anonymous' ? `_anon_${anonIdx++}` : rawName + '_' + (e.shape || '');
            if (!seen.has(key)) seen.set(key, e);
        }
        const sorted = [...seen.values()].sort((a, b) => b.score - a.score);
        const list = document.getElementById('lb-list');
        if (sorted.length === 0) {
            list.innerHTML = `<li class="lb-empty">No scores yet for this period.<br>Play a round to get on the board!</li>`;
            return;
        }
        list.innerHTML = sorted.slice(0, 10).map((e, i) => {
            const rankClass = i === 0 ? 'top1' : i < 3 ? 'top3' : i < 5 ? 'top5' : '';
            const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i+1}`;
            const cfg = SHAPES[e.shape] || SHAPES.circle;
            return `<li class="lb-entry">
                <span class="lb-rank ${rankClass}">${medal}</span>
                <span class="lb-shape-emoji">${cfg.emoji}</span>
                <span class="lb-name">${esc(e.name || 'Anonymous')}</span>
                <span class="lb-score-val">${e.date || ''}</span>
                <span class="lb-score">${e.score.toFixed(1)}%</span>
            </li>`;
        }).join('');
    }

    loadState();
    fetchSupabaseScores(currentRecordsPeriod, currentShape); // async, updates when ready

    // ── DOM references ─────────────────────────────────────────────────────
    const bestScoreDisplay = document.getElementById('best-score-display');
    const startScreen = document.getElementById('start-screen');
    const gameScreen = document.getElementById('game-screen');
    const resultScreen = document.getElementById('result-screen');
    const copyButton = document.getElementById('copy-button');
    const shareButton = document.getElementById('share-button');
    const shareImageButton = document.getElementById('share-image-button');
    const shareXButton = document.getElementById('share-x-button');
    const tryAgainButton = document.getElementById('try-again-button');
    const soundToggle = document.getElementById('sound-toggle');
    const canvas = document.getElementById('game-canvas');
    const resultCanvas = document.getElementById('result-canvas');
    const livePercentage = document.getElementById('live-percentage');
    const wrongWayEl = document.getElementById('wrong-way');
    const recordBadge = document.getElementById('record-badge');
    const percentileRankEl = document.getElementById('percentile-rank');

    const leaderboardPanel = document.getElementById('leaderboard-panel');
    const nameModal = document.getElementById('name-modal');
    const nameInput = document.getElementById('name-input');
    const ctx = canvas.getContext('2d');
    const resultCtx = resultCanvas.getContext('2d');

    function updateBestScoreDisplay() {
        bestScoreDisplay.textContent = (shapeBests[currentShape] || 0).toFixed(1) + '%';
    }
    updateBestScoreDisplay();

    // ── Circle mode ────────────────────────────────────────────────────────
    function selectShape(shape) {
        currentShape = 'circle';
        const cfg = SHAPES.circle;
        document.getElementById('start-title').textContent = `PERFECT ${cfg.titleSuffix}`;
        sessionBest = shapeBests.circle || 0;
        updateBestScoreDisplay();
        renderRecordsPanel();
        fetchSupabaseScores(currentRecordsPeriod, currentShape);
        // Update header
        document.querySelector('.header-title').textContent = `Draw the Perfect ${cfg.name}`;
        document.querySelector('.header-logo').innerHTML = SHAPE_SVG[shape] || SHAPE_SVG.circle;
        // Update game instruction
        const instrText = document.querySelector('.instruction-text');
        if (instrText) instrText.innerHTML = `Draw a ${cfg.name.toLowerCase()} <span class="instruction-highlight">around this dot</span>`;
        // Update page title
        document.title = 'Draw a Perfect Circle — Free Circle Drawing Game Online ⭕';
        // Restart intro animation for current shape
        if (currentScreen !== 'start' && !isDrawing) {
            showScreen('start'); // goes to start screen and auto-starts intro animation
        } else if (currentScreen === 'start' && window._introReady) {
            stopIntroAnimation(); startIntroAnimation();
        }
    }

    selectShape(PATH_SHAPE || (hasChallenge ? challengeShape : 'circle'));

    // ── Challenge banner init ──────────────────────────────────────────────
    if (hasChallenge) {
        const cb = document.getElementById('challenge-banner');
        const cCfg = SHAPES[challengeShape];
        const displayName = challengeName ? esc(challengeName) : 'Someone';
        cb.innerHTML = `<div class="challenge-banner-title">⚔️ Challenge</div>
            <div class="challenge-banner-score">${displayName} scored ${challengeScore.toFixed(1)}%</div>
            <div class="challenge-banner-name">${cCfg.emoji} ${cCfg.name} · Can you beat it?</div>`;
        cb.style.display = '';
    }

    // ── Records panel tabs ──────────────────────────────────────────────────
    document.querySelectorAll('.records-tab').forEach(btn => {
        btn.addEventListener('click', e => {
            e.stopPropagation();
            currentRecordsPeriod = btn.dataset.period;
            document.querySelectorAll('.records-tab').forEach(b => b.classList.toggle('active', b.dataset.period === currentRecordsPeriod));
            renderRecordsPanel();
            fetchSupabaseScores(currentRecordsPeriod, currentShape);
        });
    });
    // Click records panel to open full leaderboard
    document.getElementById('records-panel').addEventListener('click', e => {
        if (e.target.closest('.records-tab')) return;
        openLeaderboard();
    });
    document.getElementById('records-panel').style.cursor = 'pointer';
    document.getElementById('records-panel').addEventListener('pointerdown', e => e.stopPropagation());
    document.getElementById('records-panel').addEventListener('touchstart', e => e.stopPropagation(), { passive: false });

    renderRecordsPanel();

    // ── Leaderboard overlay toggle ──────────────────────────────────────────
    let lbFilter = 'circle';
    let lbPeriod = 'all';
    function openLeaderboard() {
        renderLeaderboard(lbFilter);
        leaderboardPanel.classList.add('show');
        fetchSupabaseScores(lbPeriod, lbFilter);
    }
    function closeLeaderboard() { leaderboardPanel.classList.remove('show'); }

    document.getElementById('lb-close').addEventListener('click', closeLeaderboard);
    leaderboardPanel.addEventListener('click', e => { if (e.target === leaderboardPanel) closeLeaderboard(); });

    document.querySelectorAll('.lb-filter:not(.lb-time-filter)').forEach(btn => {
        btn.addEventListener('click', e => {
            e.stopPropagation();
            lbFilter = btn.dataset.filter;
            document.querySelectorAll('.lb-filter:not(.lb-time-filter)').forEach(b => b.classList.toggle('active', b.dataset.filter === lbFilter));
            renderLeaderboard(lbFilter);
            fetchSupabaseScores(lbPeriod, lbFilter);
        });
    });
    document.querySelectorAll('.lb-time-filter').forEach(btn => {
        btn.addEventListener('click', e => {
            e.stopPropagation();
            lbPeriod = btn.dataset.period;
            document.querySelectorAll('.lb-time-filter').forEach(b => b.classList.toggle('active', b.dataset.period === lbPeriod));
            renderLeaderboard(lbFilter);
            fetchSupabaseScores(lbPeriod, lbFilter);
        });
    });

    // ── Percentile ranking ─────────────────────────────────────────────────
    function getPercentileRank(score) {
        if (score <= 0) return null;
        if (score >= 94) return { label: 'Top 1%', cssClass: 'rank-top1' };
        if (score >= 90) return { label: 'Top 3%', cssClass: 'rank-top3' };
        if (score >= 86) return { label: 'Top 5%', cssClass: 'rank-top5' };
        if (score >= 81) return { label: 'Top 10%', cssClass: 'rank-top10' };
        if (score >= 72) return { label: 'Top 25%', cssClass: 'rank-top25' };
        if (score >= 56) return { label: 'Top 50%', cssClass: 'rank-top50' };
        return { label: 'Keep practicing!', cssClass: 'rank-other' };
    }

    // ── Canvas setup ───────────────────────────────────────────────────────
    function setupCanvas(c) {
        const dpr = window.devicePixelRatio || 1;
        const rect = c.getBoundingClientRect();
        c.width = rect.width * dpr;
        c.height = rect.height * dpr;
        c.getContext('2d').scale(dpr, dpr);
    }
    function clearCanvas(c, context) { context.clearRect(0, 0, c.width, c.height); }

    // ── Sound ──────────────────────────────────────────────────────────────
    function playSound(freq, dur) {
        if (!soundEnabled) return;
        try {
            if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.connect(gain); gain.connect(audioCtx.destination);
            osc.frequency.value = freq; osc.type = 'sine';
            gain.gain.value = 0.06;
            gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
            osc.start(); osc.stop(audioCtx.currentTime + dur);
        } catch (e) {}
    }

    // ── Color helpers ──────────────────────────────────────────────────────
    function getColor(accuracy) { return `hsl(${(accuracy / 100) * 120}, 75%, 50%)`; }

    // ── Polygon scoring ────────────────────────────────────────────────────
    // Correction factor: average point distance → circumradius for regular n-gon
    // Derived from integral of boundary distance over uniform angle distribution
    let bestFitRotation = 0; // updated by calculatePolygonAccuracy

    // Distance from center to regular n-gon boundary at given angle
    function polygonBoundaryDist(angle, n, circumRadius, rotation) {
        const segAngle = (2 * Math.PI) / n;
        let a = ((angle - rotation) % segAngle + segAngle) % segAngle;
        const halfSeg = segAngle / 2;
        const apothem = circumRadius * Math.cos(Math.PI / n);
        return apothem / Math.cos(a - halfSeg);
    }

    // Try multiple rotations and return best score for a polygon
    function calculatePolygonAccuracy(pts, ctr, n, baseRotation) {
        if (pts.length < 10) return 0;
        // Precompute per-point angle and distance from center
        const ptData = pts.map(p => {
            const dx = p.x - ctr.x, dy = p.y - ctr.y;
            return { dist: Math.sqrt(dx * dx + dy * dy), angle: Math.atan2(dy, dx) };
        });
        const avgDist = ptData.reduce((s, p) => s + p.dist, 0) / pts.length;
        if (avgDist < 30) return 0;

        let bestScore = 0;
        const steps = 36;
        for (let r = 0; r < steps; r++) {
            const rot = baseRotation + (r / steps) * (2 * Math.PI / n);
            // Compute circumRadius from per-point implied circumRadii
            let totalCircumR = 0;
            const unitBounds = [];
            for (const pd of ptData) {
                const ub = polygonBoundaryDist(pd.angle, n, 1, rot);
                totalCircumR += pd.dist / ub;
                unitBounds.push(ub);
            }
            const circumR = totalCircumR / pts.length;
            let variance = 0;
            for (let i = 0; i < ptData.length; i++) {
                variance += Math.abs(ptData[i].dist - unitBounds[i] * circumR);
            }
            const score = Math.min(100, Math.max(0, 100 - (variance / pts.length / circumR * 100)));
            if (score > bestScore) { bestScore = score; bestFitRotation = rot; }
        }
        return bestScore;
    }

    function calculateGlobalAccuracy(pts) {
        if (pts.length < 10) return 0;
        let totalDist = 0;
        for (const p of pts) totalDist += Math.sqrt((p.x - center.x) ** 2 + (p.y - center.y) ** 2);
        const avgRadius = totalDist / pts.length;
        if (avgRadius < 30) return 0;
        let variance = 0;
        for (const p of pts) {
            const dx = p.x - center.x, dy = p.y - center.y;
            variance += Math.abs(Math.sqrt(dx * dx + dy * dy) - avgRadius);
        }
        return Math.min(100, Math.max(0, 100 - (variance / pts.length / avgRadius * 100)));
    }

    function calculateAccuracy(pts) {
        const cfg = SHAPES[currentShape];
        let raw;
        if (cfg.n === 0) raw = calculateGlobalAccuracy(pts);
        else raw = calculatePolygonAccuracy(pts, center, cfg.n, cfg.rotation);
        // Non-linear curve: penalizes bad shapes much more, preserves great scores
        return Math.pow(raw / 100, 2) * 100;
    }

    function getLocalAccuracy(pt, expectedRadius) {
        const dx = pt.x - center.x, dy = pt.y - center.y;
        const actualRadius = Math.sqrt(dx * dx + dy * dy);
        if (expectedRadius < 30) return 100;
        const cfg = SHAPES[currentShape];
        let idealDist;
        if (cfg.n === 0) {
            idealDist = expectedRadius;
        } else {
            // expectedRadius is already the circumRadius (converted in onMove)
            const angle = Math.atan2(dy, dx);
            idealDist = polygonBoundaryDist(angle, cfg.n, expectedRadius, bestFitRotation || cfg.rotation);
        }
        const deviation = Math.abs(actualRadius - idealDist) / (idealDist || 1);
        return Math.min(100, Math.max(0, 100 - deviation * 400));
    }

    function isClosed(pts, tolerance = 80) {
        if (pts.length < 20) return false;
        const s = pts[0], e = pts[pts.length - 1];
        return Math.sqrt((e.x - s.x) ** 2 + (e.y - s.y) ** 2) < tolerance;
    }

    function getMessage(score, closed, wentAround, tooSmall, isScribble) {
        const shape = SHAPES[currentShape].name;
        if (tooSmall) return `Draw a bigger ${shape.toLowerCase()}!`;
        if (isScribble) return `That's not a ${shape.toLowerCase()}!`;
        if (!wentAround) return 'Go around the dot!';
        if (!closed) return 'Close your shape!';
        if (score >= 99.5) return 'nah bruh you cheated 💀';
        if (score >= 94) return 'Perfect!';
        if (score >= 90) return 'Incredible!';
        if (score >= 81) return 'Amazing!';
        if (score >= 72) return 'Great!';
        if (score >= 64) return 'Nice!';
        if (score >= 49) return 'Good';
        if (score >= 36) return 'Not bad';
        return 'Keep trying';
    }

    // ── Drawing utilities ──────────────────────────────────────────────────
    function getBaseLineWidth() {
        return Math.max(8, Math.min(14, Math.min(window.innerWidth, window.innerHeight) / 55));
    }
    function getSpeedLineWidth(speed) {
        const base = getBaseLineWidth();
        const target = base * 1.2 - Math.min(1, speed / 2.5) * (base * 1.2 - base * 0.45);
        currentLineWidth = currentLineWidth * 0.65 + target * 0.35;
        return currentLineWidth;
    }

    function drawTaper(context, pts) {
        if (pts.length < 2) return;
        const taperLen = Math.min(12, pts.length);
        const baseW = (pts[0].w || getBaseLineWidth()) * 1.1;
        context.fillStyle = pts[0].color || '#4ade80';
        const leftPts = [], rightPts = [];
        for (let i = 0; i < taperLen; i++) {
            const p = pts[i], next = pts[Math.min(i + 1, taperLen - 1)];
            const dx = next.x - p.x, dy = next.y - p.y;
            const len = Math.sqrt(dx * dx + dy * dy) || 1;
            const nx = -dy / len, ny = dx / len;
            const w = baseW * (1 - (i / (taperLen - 1)) * 0.6);
            leftPts.push({ x: p.x + nx * w / 2, y: p.y + ny * w / 2 });
            rightPts.push({ x: p.x - nx * w / 2, y: p.y - ny * w / 2 });
        }
        context.beginPath();
        context.moveTo(leftPts[0].x, leftPts[0].y);
        for (let i = 1; i < leftPts.length; i++) context.lineTo(leftPts[i].x, leftPts[i].y);
        for (let i = rightPts.length - 1; i >= 0; i--) context.lineTo(rightPts[i].x, rightPts[i].y);
        context.closePath(); context.fill();
    }

    function drawStroke(context, pts) {
        if (pts.length < 2) return;
        context.lineCap = 'round'; context.lineJoin = 'round';
        for (let i = 1; i < pts.length; i++) {
            context.strokeStyle = pts[i].color || '#4ade80';
            context.lineWidth = pts[i].w || getBaseLineWidth();
            context.beginPath();
            context.moveTo(pts[i-1].x, pts[i-1].y);
            context.lineTo(pts[i].x, pts[i].y);
            context.stroke();
        }
        drawTaper(context, pts);
    }

    // Draw dotted outline for the current circle
    function drawShapeGuide(context) {
        const cfg = SHAPES[currentShape];
        // currentRadius is already circumRadius for polygons, raw radius for circles
        const circumR = points.length > 0 ? currentRadius : Math.min(window.innerWidth, window.innerHeight) * 0.3;
        const rot = cfg.n > 0 ? (bestFitRotation || cfg.rotation) : 0;

        context.strokeStyle = 'rgba(255,255,255,0.10)';
        context.lineWidth = 2;
        context.setLineDash([5, 6]);
        context.beginPath();
        if (cfg.n === 0) {
            context.arc(center.x, center.y, circumR, 0, Math.PI * 2);
        } else {
            for (let i = 0; i <= cfg.n; i++) {
                const angle = (i / cfg.n) * Math.PI * 2 + rot;
                const x = center.x + circumR * Math.cos(angle);
                const y = center.y + circumR * Math.sin(angle);
                if (i === 0) context.moveTo(x, y); else context.lineTo(x, y);
            }
        }
        context.stroke(); context.setLineDash([]);
    }

    function drawIdealShape(context, ctr, circumR) {
        const cfg = SHAPES[currentShape];
        const rot = cfg.n > 0 ? (bestFitRotation || cfg.rotation) : 0;
        context.strokeStyle = 'rgba(255,255,255,0.12)';
        context.lineWidth = 2;
        context.setLineDash([5, 5]);
        context.beginPath();
        if (cfg.n === 0) {
            context.arc(ctr.x, ctr.y, circumR, 0, Math.PI * 2);
        } else {
            for (let i = 0; i <= cfg.n; i++) {
                const angle = (i / cfg.n) * Math.PI * 2 + rot;
                context.lineTo(ctr.x + circumR * Math.cos(angle), ctr.y + circumR * Math.sin(angle));
            }
        }
        context.stroke(); context.setLineDash([]);
    }

    function getShapeGhost() {
        return bestShapeGhosts[currentShape] || null;
    }

    function drawGhostCircle(context, ghost) {
        if (!ghost) return;
        const ghostPts = ghost.points || ghost;
        if (!ghostPts || ghostPts.length < 2 || !showGhost) return;
        const ghostCenter = ghost.center || center;
        const offsetX = center.x - ghostCenter.x;
        const offsetY = center.y - ghostCenter.y;
        context.save();
        context.globalAlpha = 0.12;
        context.strokeStyle = 'rgba(255,255,255,0.5)';
        context.setLineDash([4, 6]);
        context.lineWidth = 2;
        context.lineCap = 'round';
        context.beginPath();
        context.moveTo(ghostPts[0].x + offsetX, ghostPts[0].y + offsetY);
        for (let i = 1; i < ghostPts.length; i++) context.lineTo(ghostPts[i].x + offsetX, ghostPts[i].y + offsetY);
        context.stroke();
        context.setLineDash([]);
        context.restore();
    }

    function spawnConfetti(count = 50) {
        const colors = ['#fbbf24', '#4ade80', '#60a5fa', '#f472b6', '#a78bfa', '#fb923c'];
        for (let i = 0; i < count; i++) {
            const el = document.createElement('div');
            el.className = 'confetti';
            el.style.left = Math.random() * 100 + '%';
            el.style.background = colors[Math.floor(Math.random() * colors.length)];
            el.style.animationDelay = Math.random() * 0.5 + 's';
            el.style.animationDuration = (2 + Math.random() * 2) + 's';
            document.body.appendChild(el);
            setTimeout(() => el.remove(), 4000);
        }
    }

    // ── Screen management ──────────────────────────────────────────────────
    function showScreen(name) {
        currentScreen = name;
        startScreen.classList.remove('active');
        gameScreen.classList.remove('active');
        resultScreen.classList.remove('active');
        wrongWayEl.style.opacity = '0';
        recordBadge.classList.remove('show');
        percentileRankEl.classList.remove('show');
        percentileRankEl.className = 'percentile-rank';
        const cr = document.getElementById('challenge-result');
        if (cr) { cr.style.display = 'none'; cr.className = 'challenge-result'; }

        if (name === 'start') {
            startScreen.classList.add('active');
        } else if (name === 'game') {
            gameScreen.classList.add('active');
            setupCanvas(canvas);
            clearCanvas(canvas, ctx);
            { const gp = getShapeGhost(); if (gp && showGhost) drawGhostCircle(ctx, gp); }
            points = [];
            center = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
            currentRadius = 0;
            wrongWayShown = false;
            startAngle = null;
            totalAngleTraversed = 0;
            lastAngle = null;
            livePercentage.style.opacity = '0';
            const instrEl = document.getElementById('game-instruction');
            if (instrEl) instrEl.style.opacity = '1';
        } else if (name === 'result') {
            resultScreen.classList.add('active');
            setupCanvas(resultCanvas);
        }
    }

    // ── Show result ────────────────────────────────────────────────────────
    function showResult() {
        if (points.length < 30) { showScreen('game'); return; }

        const bboxW = drawingBBox.maxX - drawingBBox.minX;
        const bboxH = drawingBBox.maxY - drawingBBox.minY;
        const minSize = Math.min(window.innerWidth, window.innerHeight) * 0.1;
        const tooSmall = bboxW < minSize || bboxH < minSize;

        let totalPathLength = 0;
        for (let i = 1; i < points.length; i++) {
            totalPathLength += Math.sqrt((points[i].x - points[i-1].x) ** 2 + (points[i].y - points[i-1].y) ** 2);
        }

        const closed = isClosed(points);
        const wentAround = Math.abs(totalAngleTraversed) >= Math.PI * 1.7;

        let totalDist2 = 0;
        for (const p of points) totalDist2 += Math.sqrt((p.x - center.x) ** 2 + (p.y - center.y) ** 2);
        const avgRadius2 = totalDist2 / points.length;

        const pathRatio = totalPathLength / (2 * Math.PI * avgRadius2);
        const isScribble = pathRatio > 2.5;

        let score = 0;
        let idealCircumR = avgRadius2;
        if (wentAround && closed && !tooSmall && !isScribble && avgRadius2 > 30) {
            score = calculateAccuracy(points);
            // After scoring, bestFitRotation is set; compute circumR for ideal overlay
            const resCfg = SHAPES[currentShape];
            if (resCfg.n > 0) {
                let totalCR = 0;
                for (const p of points) {
                    const ddx = p.x - center.x, ddy = p.y - center.y;
                    const d = Math.sqrt(ddx * ddx + ddy * ddy);
                    totalCR += d / polygonBoundaryDist(Math.atan2(ddy, ddx), resCfg.n, 1, bestFitRotation);
                }
                idealCircumR = totalCR / points.length;
            }
        }

        lastScore = score;
        totalAttempts++;

        if (score >= 64) {
            currentStreak++;
            if (currentStreak > bestStreak) bestStreak = currentStreak;
        } else {
            currentStreak = 0;
        }

        const isCheater = score >= 99.5;

        let isNewBest = false;
        if (score > (shapeBests[currentShape] || 0) && score > 0 && !isCheater) {
            shapeBests[currentShape] = score;
            sessionBest = score;
            isNewBest = true;
            updateBestScoreDisplay();
        }
        // Save per-shape ghost for the current shape
        if (isNewBest && score > 0 && !isCheater) {
            bestShapeGhosts[currentShape] = {
                points: points.map(p => ({ x: p.x, y: p.y })),
                center: { ...center }
            };
        }

        // Name entry for new records, then add to leaderboard
        let pendingScore = null;
        if (score > 0 && !isCheater) {
            if (isNewBest) {
                pendingScore = { score, shape: currentShape };
            } else {
                addToLeaderboard(score, currentShape);
            }
        }
        saveState();

        const message = getMessage(score, closed, wentAround, tooSmall, isScribble);
        const cfg = SHAPES[currentShape];

        showScreen('result');

        // Challenge result badge
        const challengeResultEl = document.getElementById('challenge-result');
        if (hasChallenge && currentShape === challengeShape && score > 0 && !isCheater) {
            const won = score > challengeScore;
            const name = challengeName || 'Challenger';
            challengeResultEl.textContent = won
                ? `🎉 You beat ${name}! (${challengeScore.toFixed(1)}%)`
                : `😤 ${name} wins with ${challengeScore.toFixed(1)}%`;
            challengeResultEl.className = 'challenge-result ' + (won ? 'won' : 'lost');
            challengeResultEl.style.display = 'block';
        } else {
            challengeResultEl.style.display = 'none';
        }

        clearCanvas(resultCanvas, resultCtx);

        { const gp = getShapeGhost(); if (gp && showGhost && !isNewBest) drawGhostCircle(resultCtx, gp); }
        if (closed && wentAround) drawIdealShape(resultCtx, center, idealCircumR);
        drawStroke(resultCtx, points);

        resultCtx.fillStyle = '#fff';
        resultCtx.beginPath();
        resultCtx.arc(center.x, center.y, 7, 0, Math.PI * 2);
        resultCtx.fill();

        // Update shape badge
        const shapeBadge = document.getElementById('shape-mode-badge');
        shapeBadge.textContent = `${cfg.emoji} ${cfg.name}`;

        const resultPercentage = document.getElementById('result-percentage');
        const resultMessage = document.getElementById('result-message');
        const sessionBestValue = document.getElementById('session-best-value');
        let current = 0;
        sessionBestValue.textContent = (shapeBests[currentShape] || 0).toFixed(1) + '%';

        function animate() {
            if (current < score) {
                current += Math.max(0.5, score / 35);
                if (current > score) current = score;
                resultPercentage.textContent = current.toFixed(1) + '%';
                resultPercentage.style.color = isCheater ? '#ef4444' : getColor(current);
                requestAnimationFrame(animate);
            } else {
                resultPercentage.textContent = score.toFixed(1) + '%';
                resultPercentage.style.color = isCheater ? '#ef4444' : getColor(score);
                resultMessage.textContent = message;
                if (isCheater) resultMessage.classList.add('cheat-msg');
                else resultMessage.classList.remove('cheat-msg');

                const rank = getPercentileRank(score);
                if (rank && !isCheater) {
                    percentileRankEl.innerHTML = `<span class="rank-badge">${rank.label}</span>`;
                    percentileRankEl.className = `percentile-rank ${rank.cssClass}`;
                    percentileRankEl.classList.add('show');
                }

                if (isCheater) {
                    playSound(220, 0.2);
                    setTimeout(() => playSound(180, 0.2), 150);
                } else if (isNewBest) {
                    recordBadge.textContent = `🏆 NEW BEST!`;
                    recordBadge.classList.add('show');
                    resultPercentage.classList.add('new-record');
                    spawnConfetti(60);
                    playSound(784, 0.1);
                    setTimeout(() => playSound(988, 0.1), 100);
                    setTimeout(() => playSound(1175, 0.15), 200);
                    // Show name entry modal after celebration
                    setTimeout(() => showNameModal(pendingScore), 600);
                } else if (score >= 64) {
                    playSound(523, 0.08);
                    setTimeout(() => playSound(659, 0.08), 80);
                    setTimeout(() => playSound(784, 0.12), 160);
                } else if (score > 0) {
                    playSound(392, 0.12);
                } else {
                    playSound(220, 0.15);
                }

                // If new best but not cheater, leaderboard entry waits for name modal
                // If not new best, already added to leaderboard above
            }
        }

        resultMessage.textContent = '';
        resultMessage.classList.remove('cheat-msg');
        resultPercentage.classList.remove('new-record');
        resultPercentage.style.color = getColor(0);
        resultPercentage.textContent = '0.0%';
        requestAnimationFrame(animate);

        if (typeof gtag === 'function') {
            gtag('event', 'game_complete', {
                score: score.toFixed(1), shape: currentShape,
                is_new_best: isNewBest, attempt_number: totalAttempts
            });
            if (score >= 90) gtag('event', 'high_score', { score: score.toFixed(1), shape: currentShape });
        }
    }

    // ── Name entry modal ────────────────────────────────────────────────────
    function showNameModal(pending) {
        if (!pending) return;
        // If name already known, skip the modal entirely
        if (playerName) {
            addToLeaderboard(pending.score, pending.shape, playerName);
            return;
        }
        nameInput.value = '';
        nameModal.classList.add('show');
        setTimeout(() => nameInput.focus(), 100);

        function submitName() {
            const name = nameInput.value.trim() || 'Anonymous';
            playerName = name;
            sessionStorage.setItem('dtpc_name', name);
            addToLeaderboard(pending.score, pending.shape, name);
            nameModal.classList.remove('show');
            cleanup();
        }
        function skipName() {
            addToLeaderboard(pending.score, pending.shape, playerName || 'Anonymous');
            nameModal.classList.remove('show');
            cleanup();
        }
        function onKey(e) { if (e.code === 'Enter') submitName(); if (e.code === 'Escape') skipName(); }
        function cleanup() {
            document.getElementById('name-submit').removeEventListener('click', submitName);
            document.getElementById('name-skip').removeEventListener('click', skipName);
            nameInput.removeEventListener('keydown', onKey);
        }
        document.getElementById('name-submit').addEventListener('click', submitName);
        document.getElementById('name-skip').addEventListener('click', skipName);
        nameInput.addEventListener('keydown', onKey);
    }

    // Prevent name modal clicks from triggering drawing
    nameModal.addEventListener('pointerdown', e => e.stopPropagation());
    nameModal.addEventListener('touchstart', e => e.stopPropagation(), { passive: false });
    nameModal.addEventListener('touchend', e => e.stopPropagation(), { passive: false });

    let lastUpdate = 0;

    // ── GO button ──────────────────────────────────────────────────────────
    const goButton = document.getElementById('go-button');
    goButton.addEventListener('pointerdown', e => e.stopPropagation());
    goButton.addEventListener('touchstart', e => { e.stopPropagation(); }, { passive: false });
    goButton.addEventListener('touchend', e => {
        e.preventDefault(); e.stopPropagation();
        if (audioCtx?.state === 'suspended') audioCtx.resume();
        showScreen('game');
    }, { passive: false });
    goButton.addEventListener('click', e => {
        e.stopPropagation();
        if (audioCtx?.state === 'suspended') audioCtx.resume();
        showScreen('game');
    });

    // ── Drawing events ─────────────────────────────────────────────────────
    function startDrawing(e) {
        const x = e.clientX, y = e.clientY;
        if (x == null || y == null) return;
        if (currentScreen !== 'game') showScreen('game');

        isDrawing = true;
        points = [];
        currentRadius = 0;
        bestFitRotation = SHAPES[currentShape].rotation;
        wrongWayShown = false;
        startAngle = null;
        totalAngleTraversed = 0;
        lastAngle = null;
        drawingBBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
        clearCanvas(canvas, ctx);
        { const gp = getShapeGhost(); if (gp && showGhost) drawGhostCircle(ctx, gp); }

        const instrEl = document.getElementById('game-instruction');
        if (instrEl) instrEl.style.opacity = '0';

        const dx = x - center.x, dy = y - center.y;
        const rawDist = Math.sqrt(dx * dx + dy * dy);
        const shapeCfg = SHAPES[currentShape];
        if (shapeCfg.n > 0) {
            const unitB = polygonBoundaryDist(Math.atan2(dy, dx), shapeCfg.n, 1, bestFitRotation || shapeCfg.rotation);
            currentRadius = rawDist / unitB;
        } else {
            currentRadius = rawDist;
        }
        startAngle = Math.atan2(dy, dx);
        lastAngle = startAngle;
        drawingBBox.minX = Math.min(drawingBBox.minX, x);
        drawingBBox.minY = Math.min(drawingBBox.minY, y);
        drawingBBox.maxX = Math.max(drawingBBox.maxX, x);
        drawingBBox.maxY = Math.max(drawingBBox.maxY, y);
        currentLineWidth = getBaseLineWidth() * 1.2;
        lastMoveTime = Date.now();
        points.push({ x, y, color: getColor(100), w: currentLineWidth });
        livePercentage.style.opacity = '0.25';
        livePercentage.textContent = '0.0%';
        livePercentage.style.color = getColor(0);
        wrongWayEl.style.opacity = '0';
        playSound(440, 0.02);
    }

    function onDown(e) {
        if (nameModal.classList.contains('show')) return; // don't draw while entering name
        e.preventDefault();
        if (audioCtx?.state === 'suspended') audioCtx.resume();
        startDrawing(e);
    }

    function onMove(e) {
        if (!isDrawing) return;
        e.preventDefault();
        const x = e.clientX, y = e.clientY;
        if (x == null || y == null) return;
        const prev = points[points.length - 1];
        const dx = x - center.x, dy = y - center.y;
        const angle = Math.atan2(dy, dx);

        if (lastAngle !== null) {
            let delta = angle - lastAngle;
            while (delta > Math.PI) delta -= Math.PI * 2;
            while (delta < -Math.PI) delta += Math.PI * 2;
            totalAngleTraversed += delta;
        }
        lastAngle = angle;

        drawingBBox.minX = Math.min(drawingBBox.minX, x);
        drawingBBox.minY = Math.min(drawingBBox.minY, y);
        drawingBBox.maxX = Math.max(drawingBBox.maxX, x);
        drawingBBox.maxY = Math.max(drawingBBox.maxY, y);

        if (points.length > 30 && Math.abs(totalAngleTraversed) < Math.PI * 0.3) {
            if (!wrongWayShown) { wrongWayEl.style.opacity = '1'; wrongWayShown = true; playSound(220, 0.1); }
        } else { wrongWayEl.style.opacity = '0'; }

        const localAccuracy = getLocalAccuracy({ x, y }, currentRadius);
        const color = getColor(localAccuracy);
        const now2 = Date.now();
        const dt = Math.max(1, now2 - lastMoveTime);
        const dist = Math.sqrt((x - prev.x) ** 2 + (y - prev.y) ** 2);
        lastMoveTime = now2;
        const w = getSpeedLineWidth(dist / dt);
        points.push({ x, y, color, w });

        const thisRawDist = Math.sqrt(dx * dx + dy * dy);
        const moveCfg = SHAPES[currentShape];
        let thisCircumR = thisRawDist;
        if (moveCfg.n > 0) {
            const unitB = polygonBoundaryDist(angle, moveCfg.n, 1, bestFitRotation || moveCfg.rotation);
            thisCircumR = thisRawDist / unitB;
        }
        currentRadius = (currentRadius * (points.length - 1) + thisCircumR) / points.length;

        ctx.strokeStyle = color; ctx.lineWidth = w;
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        ctx.beginPath(); ctx.moveTo(prev.x, prev.y); ctx.lineTo(x, y); ctx.stroke();

        const now = Date.now();
        if (now - lastUpdate > 50) {
            const s = calculateAccuracy(points);
            livePercentage.textContent = s.toFixed(1) + '%';
            livePercentage.style.color = getColor(s);
            lastUpdate = now;
        }
    }

    function onUp() {
        if (!isDrawing) return;
        isDrawing = false;
        if (points.length > 15) showResult();
    }

    // ── Share / Copy ───────────────────────────────────────────────────────
    function getChallengeUrl() {
        const name = playerName || 'Anonymous';
        return `https://drawtheperfectcircle.com/?c=${lastScore.toFixed(1)}&s=${encodeURIComponent(currentShape)}&n=${encodeURIComponent(name)}`;
    }

    function copyURL() {
        const emoji = lastScore >= 90 ? '🏆' : lastScore >= 72 ? '🔥' : lastScore >= 49 ? '✨' : '⭕';
        const cfg = SHAPES[currentShape];
        const rank = getPercentileRank(lastScore);
        const rankText = rank && lastScore >= 72 ? ` (${rank.label})` : '';
        const url = getChallengeUrl();
        const text = `${emoji} I scored ${lastScore.toFixed(1)}%${rankText} in Draw the Perfect ${cfg.name}! Can you beat me?\n\n${url}`;
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(() => showCopySuccess()).catch(() => iosFallbackCopy(text));
        } else { iosFallbackCopy(text); }
        if (typeof gtag === 'function') gtag('event', 'share', { method: 'copy', content_type: 'score', content_id: lastScore.toFixed(1) });
    }

    function iosFallbackCopy(text) {
        const el = document.createElement('textarea');
        el.value = text; el.setAttribute('readonly', '');
        el.style.cssText = 'position:fixed;top:50%;left:50%;width:2px;height:2px;padding:0;border:0;outline:0;opacity:0;';
        document.body.appendChild(el);
        if (/ipad|iphone/i.test(navigator.userAgent)) {
            const range = document.createRange();
            range.selectNodeContents(el);
            const sel = window.getSelection();
            if (sel) { sel.removeAllRanges(); sel.addRange(range); }
            el.setSelectionRange(0, 999999);
        } else { el.select(); }
        try { const ok = document.execCommand('copy'); if (ok) showCopySuccess(); else prompt('Long press and copy:', text); }
        catch (e) { prompt('Long press and copy:', text); }
        document.body.removeChild(el);
    }

    function showCopySuccess() {
        copyButton.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 6L9 17l-5-5"/></svg> Copied!`;
        setTimeout(() => {
            copyButton.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Copy`;
        }, 2000);
    }

    function shareURL() {
        const emoji = lastScore >= 90 ? '🏆' : lastScore >= 72 ? '🔥' : lastScore >= 49 ? '✨' : '⭕';
        const cfg = SHAPES[currentShape];
        const rank = getPercentileRank(lastScore);
        const rankText = rank && lastScore >= 72 ? ` (${rank.label})` : '';
        const url = getChallengeUrl();
        const shareData = {
            title: `Draw the Perfect ${cfg.name} ⭕💯`,
            text: `${emoji} I scored ${lastScore.toFixed(1)}%${rankText} in Draw the Perfect ${cfg.name}! Can you beat me?`,
            url: url
        };
        if (navigator.share) {
            navigator.share(shareData).catch(err => { if (err?.name !== 'AbortError') copyURL(); });
        } else { copyURL(); }
        if (typeof gtag === 'function') gtag('event', 'share', { method: 'native_share', content_id: lastScore.toFixed(1) });
    }

    function shareToX() {
        const emoji = lastScore >= 90 ? '🏆' : lastScore >= 72 ? '🔥' : lastScore >= 49 ? '✨' : '⭕';
        const cfg = SHAPES[currentShape];
        const rank = getPercentileRank(lastScore);
        const rankText = rank && lastScore >= 72 ? ` (${rank.label})` : '';
        const url = getChallengeUrl();
        const text = `${emoji} I scored ${lastScore.toFixed(1)}%${rankText} in Draw the Perfect ${cfg.name}! Can you beat me?`;
        const tweetUrl = `https://x.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
        window.open(tweetUrl, '_blank', 'noopener,width=550,height=420');
        if (typeof gtag === 'function') gtag('event', 'share', { method: 'twitter', content_id: lastScore.toFixed(1) });
    }

    function tryAgain() { showScreen('game'); }

    // ── Screenshot share ─────────────────────────────────────────────────
    async function shareImage() {
        const cfg = SHAPES[currentShape];
        const size = 600;
        const sc = document.createElement('canvas');
        sc.width = size; sc.height = size;
        const sctx = sc.getContext('2d');

        // Background
        sctx.fillStyle = '#0a0a0a';
        sctx.fillRect(0, 0, size, size);

        // Subtle radial gradient behind shape
        const grad = sctx.createRadialGradient(size/2, size/2 + 10, 0, size/2, size/2 + 10, size * 0.4);
        grad.addColorStop(0, 'rgba(255,255,255,0.03)');
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        sctx.fillStyle = grad;
        sctx.fillRect(0, 0, size, size);

        // Draw the shape centered
        if (points.length > 1) {
            const ctr = center;
            const scale = (size * 0.32) / Math.max(100, currentRadius);
            const ox = size / 2, oy = size / 2 + 10;

            // Draw ideal shape outline
            const rot = cfg.n > 0 ? (bestFitRotation || cfg.rotation) : 0;
            sctx.strokeStyle = 'rgba(255,255,255,0.08)';
            sctx.lineWidth = 1.5;
            sctx.setLineDash([4, 4]);
            sctx.beginPath();
            if (cfg.n === 0) {
                sctx.arc(ox, oy, currentRadius * scale, 0, Math.PI * 2);
            } else {
                for (let i = 0; i <= cfg.n; i++) {
                    const a = (i / cfg.n) * Math.PI * 2 + rot;
                    const px = ox + currentRadius * scale * Math.cos(a);
                    const py = oy + currentRadius * scale * Math.sin(a);
                    if (i === 0) sctx.moveTo(px, py); else sctx.lineTo(px, py);
                }
            }
            sctx.stroke(); sctx.setLineDash([]);

            // Draw user's drawn shape
            sctx.lineCap = 'round'; sctx.lineJoin = 'round';
            for (let i = 1; i < points.length; i++) {
                const px = (points[i-1].x - ctr.x) * scale + ox;
                const py = (points[i-1].y - ctr.y) * scale + oy;
                const nx = (points[i].x - ctr.x) * scale + ox;
                const ny = (points[i].y - ctr.y) * scale + oy;
                sctx.strokeStyle = points[i].color || '#4ade80';
                sctx.lineWidth = Math.max(2, (points[i].w || 4) * scale * 0.6);
                sctx.beginPath(); sctx.moveTo(px, py); sctx.lineTo(nx, ny); sctx.stroke();
            }
            // Center dot
            sctx.fillStyle = 'rgba(255,255,255,0.6)';
            sctx.beginPath(); sctx.arc(ox, oy, 4, 0, Math.PI * 2); sctx.fill();
        }

        // Score text - big and bold at top
        sctx.textAlign = 'center';
        sctx.fillStyle = getColor(lastScore);
        sctx.font = '900 72px Inter, sans-serif';
        sctx.fillText(`${lastScore.toFixed(1)}%`, size / 2, 75);

        // Shape name
        sctx.fillStyle = 'rgba(255,255,255,0.45)';
        sctx.font = '600 18px Inter, sans-serif';
        sctx.fillText(`Draw the Perfect ${cfg.name}`, size / 2, 105);

        // Percentile rank
        const rank = getPercentileRank(lastScore);
        if (rank && lastScore >= 49) {
            const rankColors = { 'rank-top1': '#fbbf24', 'rank-top3': '#f472b6', 'rank-top5': '#a78bfa', 'rank-top10': '#4ade80', 'rank-top25': '#60a5fa', 'rank-top50': '#94a3b8' };
            sctx.fillStyle = rankColors[rank.cssClass] || 'rgba(255,255,255,0.4)';
            sctx.font = '700 16px Inter, sans-serif';
            sctx.fillText(rank.label, size / 2, 130);
        }

        // Domain - prominent at bottom
        sctx.fillStyle = '#fff';
        sctx.font = '800 22px Inter, sans-serif';
        sctx.fillText('drawtheperfectcircle.com', size / 2, size - 30);

        // "Can you beat me?" tagline
        sctx.fillStyle = 'rgba(255,255,255,0.35)';
        sctx.font = '500 14px Inter, sans-serif';
        sctx.fillText('Can you beat my score? Try it free!', size / 2, size - 55);

        try {
            const blob = await new Promise(r => sc.toBlob(r, 'image/png'));
            const file = new File([blob], `perfect-${currentShape}.png`, { type: 'image/png' });
            if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
                const rankText = rank && lastScore >= 72 ? ` (${rank.label})` : '';
                await navigator.share({
                    files: [file],
                    title: `Draw the Perfect ${cfg.name}`,
                    text: `I scored ${lastScore.toFixed(1)}%${rankText} in Draw the Perfect ${cfg.name}! Can you beat me?\n${getChallengeUrl()}`
                });
            } else {
                // Download fallback
                const a = document.createElement('a');
                a.href = URL.createObjectURL(blob);
                a.download = `perfect-${currentShape}.png`;
                a.click();
                URL.revokeObjectURL(a.href);
            }
        } catch (e) { if (e?.name !== 'AbortError') console.warn('Share failed:', e); }
    }

    // ── Event listeners ────────────────────────────────────────────────────
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);

    document.addEventListener('keydown', e => {
        if (nameModal.classList.contains('show')) return; // let name modal handle keys
        if (leaderboardPanel.classList.contains('show')) { if (e.code === 'Escape') closeLeaderboard(); return; }
        if (currentScreen === 'result') {
            if (e.code === 'Space' || e.code === 'KeyR' || e.code === 'Enter') { e.preventDefault(); tryAgain(); }
        } else if (currentScreen === 'start') {
            if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); showScreen('game'); }
        }
    });

    document.addEventListener('touchstart', e => e.preventDefault(), { passive: false });
    document.addEventListener('touchmove', e => e.preventDefault(), { passive: false });

    const interactiveEls = [
        copyButton, shareButton, shareImageButton, shareXButton, soundToggle, goButton, tryAgainButton,
        nameModal,
        document.getElementById('lb-close'), document.querySelector('.header'),
        document.getElementById('records-panel'),
        leaderboardPanel
    ];
    interactiveEls.forEach(el => {
        if (!el) return;
        el.addEventListener('pointerdown', e => e.stopPropagation());
        el.addEventListener('touchstart', e => e.stopPropagation(), { passive: false });
        el.addEventListener('touchend', e => e.stopPropagation(), { passive: false });
    });

    function addTapListener(btn, handler) {
        let didTouch = false;
        btn.addEventListener('touchend', function(e) {
            e.preventDefault(); e.stopPropagation();
            didTouch = true; handler();
            setTimeout(() => { didTouch = false; }, 600);
        }, { passive: false });
        btn.addEventListener('click', function(e) { e.stopPropagation(); if (!didTouch) handler(); });
    }

    addTapListener(copyButton, copyURL);
    addTapListener(shareButton, shareURL);
    addTapListener(shareImageButton, shareImage);
    addTapListener(shareXButton, shareToX);
    addTapListener(tryAgainButton, tryAgain);

    soundToggle.addEventListener('click', () => {
        if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        soundEnabled = !soundEnabled;
        document.getElementById('sound-on').classList.toggle('hidden', !soundEnabled);
        document.getElementById('sound-off').classList.toggle('hidden', soundEnabled);
    });

    document.addEventListener('contextmenu', e => e.preventDefault());
    document.body.style.touchAction = 'none';

    window.addEventListener('resize', () => {
        center = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
        if (currentScreen === 'game') setupCanvas(canvas);
        else if (currentScreen === 'result') setupCanvas(resultCanvas);
    });

    // ---- Intro circle-drawing animation (neal.fun style) ----
    const introCanvas = document.getElementById('intro-canvas');
    const introCtx = introCanvas.getContext('2d');
    let introAnimId = null;

    function setupIntroCanvas() {
        const dpr = window.devicePixelRatio || 1;
        const rect = introCanvas.getBoundingClientRect();
        introCanvas.width = rect.width * dpr;
        introCanvas.height = rect.height * dpr;
        introCtx.setTransform(1, 0, 0, 1, 0, 0);
        introCtx.scale(dpr, dpr);
    }

    function startIntroAnimation() {
        setupIntroCanvas();
        const w = introCanvas.getBoundingClientRect().width;
        const h = introCanvas.getBoundingClientRect().height;
        const cx = w / 2;
        const cy = h / 2;
        const baseRadius = Math.min(w, h) * 0.285;
        const baseLineW = Math.max(3, Math.min(6, Math.min(w, h) / 120));

        const TWO_PI = Math.PI * 2;
        const clamp01 = v => Math.max(0, Math.min(1, v));
        const lerp = (a, b, t) => a + (b - a) * t;

        function smoothTrailAlpha(t) {
            // tail -> head: ease in
            t = clamp01(t);
            return t * t;
        }

        function makeNoisyCircle() {
            const r = baseRadius + (Math.random() - 0.5) * baseRadius * 0.06;
            const offX = (Math.random() - 0.5) * baseRadius * 0.05;
            const offY = (Math.random() - 0.5) * baseRadius * 0.05;

            // Coherent radial wobble (no per-point randomness)
            const phases = [Math.random() * TWO_PI, Math.random() * TWO_PI, Math.random() * TWO_PI];
            const freqs = [3, 7, 11];
            const amps = [r * 0.016, r * 0.009, r * 0.006];
            const rot = Math.random() * TWO_PI;

            return { r, offX, offY, phases, freqs, amps, rot };
        }

        let circle = makeNoisyCircle();
        let theta = Math.random() * TWO_PI;
        let lastTime = null;
        let prevTheta = theta;

        const speed = 1.35; // radians/sec
        const trailAngle = Math.PI * 1.35; // how much of the circle is visible as a trail
        const trailSteps = 160;
        const outlineSteps = 360;

        function radiusAt(t) {
            const a = t + circle.rot;
            const w1 = Math.sin(a * circle.freqs[0] + circle.phases[0]) * circle.amps[0];
            const w2 = Math.sin(a * circle.freqs[1] + circle.phases[1]) * circle.amps[1];
            const w3 = Math.sin(a * circle.freqs[2] + circle.phases[2]) * circle.amps[2];
            return circle.r + w1 + w2 + w3;
        }

        function pointAt(t) {
            const a = ((t % TWO_PI) + TWO_PI) % TWO_PI;
            const shapeCfg = SHAPES[currentShape];
            let rr;
            if (shapeCfg.n > 0) {
                // Polygon: follow boundary with wobble
                const baseR = polygonBoundaryDist(a, shapeCfg.n, circle.r, shapeCfg.rotation);
                const w1 = Math.sin((a + circle.rot) * circle.freqs[0] + circle.phases[0]) * circle.amps[0];
                const w2 = Math.sin((a + circle.rot) * circle.freqs[1] + circle.phases[1]) * circle.amps[1];
                const w3 = Math.sin((a + circle.rot) * circle.freqs[2] + circle.phases[2]) * circle.amps[2];
                rr = baseR + w1 + w2 + w3;
            } else {
                rr = radiusAt(a);
            }
            return {
                x: cx + circle.offX + Math.cos(a) * rr,
                y: cy + circle.offY + Math.sin(a) * rr,
            };
        }

        function strokeSmooth(points) {
            if (points.length < 2) return;

            introCtx.beginPath();
            introCtx.moveTo(points[0].x, points[0].y);
            for (let i = 1; i < points.length - 2; i++) {
                const p = points[i];
                const n = points[i + 1];
                const mx = (p.x + n.x) / 2;
                const my = (p.y + n.y) / 2;
                introCtx.quadraticCurveTo(p.x, p.y, mx, my);
            }
            const penult = points[points.length - 2];
            const last = points[points.length - 1];
            introCtx.quadraticCurveTo(penult.x, penult.y, last.x, last.y);
            introCtx.stroke();
        }

        function drawFrame(timestamp) {
            if (lastTime == null) lastTime = timestamp;
            const dt = Math.min(0.05, (timestamp - lastTime) / 1000);
            lastTime = timestamp;

            prevTheta = theta;
            theta = (theta + speed * dt) % TWO_PI;

            // Regenerate wobble each full loop for variety
            if (theta < prevTheta) {
                circle = makeNoisyCircle();
            }

            introCtx.clearRect(0, 0, w, h);
            introCtx.save();
            introCtx.lineCap = 'round';
            introCtx.lineJoin = 'round';

            // Faint full-circle outline
            const outlinePts = [];
            for (let i = 0; i <= outlineSteps; i++) {
                const a = (i / outlineSteps) * TWO_PI;
                outlinePts.push(pointAt(a));
            }
            introCtx.globalAlpha = 0.12;
            introCtx.lineWidth = baseLineW * 0.75;
            introCtx.strokeStyle = 'rgba(255,255,255,0.6)';
            strokeSmooth(outlinePts);

            // Main animated trail
            const startA = theta - trailAngle;
            const trailPts = [];
            for (let i = 0; i <= trailSteps; i++) {
                const a = startA + (i / trailSteps) * trailAngle;
                trailPts.push(pointAt(a));
            }

            // Draw in small segments to get a color + width gradient along the trail
            introCtx.shadowBlur = 0;
            for (let i = 1; i < trailPts.length; i++) {
                const t = i / (trailPts.length - 1); // 0..1
                const alpha = smoothTrailAlpha(t) * 0.95;
                const width = lerp(baseLineW * 0.55, baseLineW * 1.25, t);
                const hue = lerp(120, 35, t); // green -> orange/yellow

                const p0 = trailPts[i - 1];
                const p1 = trailPts[i];

                introCtx.globalAlpha = alpha;
                introCtx.lineWidth = width;
                introCtx.strokeStyle = `hsl(${hue}, 95%, 55%)`;

                introCtx.beginPath();
                introCtx.moveTo(p0.x, p0.y);
                introCtx.lineTo(p1.x, p1.y);
                introCtx.stroke();
            }

            // Glowing head
            const head = trailPts[trailPts.length - 1];
            introCtx.globalAlpha = 0.95;
            introCtx.shadowColor = 'rgba(255,255,255,0.35)';
            introCtx.shadowBlur = baseLineW * 7;
            introCtx.beginPath();
            introCtx.arc(head.x, head.y, baseLineW * 0.9, 0, TWO_PI);
            introCtx.fillStyle = '#fff';
            introCtx.fill();
            introCtx.shadowBlur = 0;

            introCtx.restore();
            introCtx.globalAlpha = 1;
            introAnimId = requestAnimationFrame(drawFrame);
        }

        introAnimId = requestAnimationFrame(drawFrame);
    }

    function stopIntroAnimation() {
        if (introAnimId) {
            cancelAnimationFrame(introAnimId);
            introAnimId = null;
        }
    }

    // Hook into screen transitions
    const _origShowScreen = showScreen;
    showScreen = function(name) {
        if (name !== 'start') stopIntroAnimation();
        _origShowScreen(name);
        if (name === 'start') startIntroAnimation();
    };

    let introResizeTimer;
    window.addEventListener('resize', () => {
        if (currentScreen === 'start') {
            stopIntroAnimation();
            clearTimeout(introResizeTimer);
            introResizeTimer = setTimeout(() => {
                if (currentScreen === 'start') startIntroAnimation();
            }, 150);
        }
    });

    window._introReady = true;
    showScreen('start');

