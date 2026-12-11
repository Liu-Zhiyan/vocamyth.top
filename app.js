/* ==========================================================
   VOCALOID-Myth · 前端逻辑（ESA 静态版）
   ----------------------------------------------------------
   本文件替代原先的 Python 后端，所有接口均改由浏览器直接读取
   同目录下的静态数据文件完成：

     data/Episode_time.json   期数与统计周期
     data/basedata.json       公告文案 / 主页主推视频
     data/Episode_N.json      第 N 期榜单

   原后端负责的"延时公布""派生排行数据""统计""搜索"
   全部在前端实现，数据文件随站点一同发布，
   更新仓库并重新部署后即可对网页端生效。
   ========================================================== */
(function () {
    'use strict';

    // ========== 配置 ==========
    const DATA_DIR = 'data';

    // 延时公布：某期以其统计周期结束日当天 PUBLISH_HOUR 点（北京时间）之后才对外公布
    const PUBLISH_HOUR = 11;
    const PUBLISH_TZ_OFFSET = 8;   // 北京时间 UTC+8

    const THEME_KEY = 'voc-myth-theme';

    const BILI_PLAYER = (bvid) =>
        `https://player.bilibili.com/player.html?isOutside=true&bvid=${bvid}&p=1&high_quality=1&danmaku=0&autoplay=0`;

    const METRIC_FIELDS = [
        { key: 'views',     label: '播放', icon: '▶' },
        { key: 'favorites', label: '收藏', icon: '⭐' },
        { key: 'coins',     label: '投币', icon: '🪙' },
        { key: 'likes',     label: '点赞', icon: '👍' },
        { key: 'danmaku',   label: '弹幕', icon: '💬' },
        { key: 'comments',  label: '评论', icon: '📝' },
        { key: 'shares',    label: '分享', icon: '🔗' },
    ];

    // ========== DOM ==========
    const $  = (s) => document.querySelector(s);
    const $$ = (s) => document.querySelectorAll(s);

    const switchGroup    = $('#switchGroup');
    const periodSelector = $('#periodSelector');
    const periodTrigger  = $('#periodTrigger');
    const periodDropdown = $('#periodDropdown');
    const periodList     = $('#periodList');
    const periodName     = $('#periodName');
    const periodDates    = $('#periodDates');
    const homePage       = $('#homePage');
    const announceBar    = $('#announceBar');
    const announceText   = $('#announceText');
    const heroVideoFrame = $('#heroVideoFrame');
    const heroEp         = $('#heroEp');
    const heroDates      = $('#heroDates');
    const statEpisodes   = $('#statEpisodes');
    const statSongs      = $('#statSongs');
    const statWriters    = $('#statWriters');
    const latestTop5     = $('#latestTop5');
    const championsScroll = $('#championsScroll');
    const videoGrid      = $('#videoGrid');
    const loadingState   = $('#loadingState');
    const loadingText    = $('#loadingText');
    const themeToggle    = $('#themeToggle');
    const themeIcon      = $('#themeIcon');
    const searchToggle   = $('#searchToggle');
    const searchExpand   = $('#searchExpand');
    const searchBox      = $('#searchBox');
    const searchInput    = $('#searchInput');
    const searchClear    = $('#searchClear');
    const suggestionsPanel = $('#suggestionsPanel');
    const searchDetail   = $('#searchDetail');

    // ========== 状态 ==========
    let currentView    = 'all';
    let currentEpisode = 1;
    let hasEnteredWeekly = false;
    const episodesCache = {};   // { 1: [...], 2: [...] }
    let timelineCache = null;   // { 1: [start, end], ... } 仅含已公布期数
    let visibleMax    = 0;      // 已公布的最大期数
    let homeStatsCache = null;
    let songIndexCache = null;
    let savedMainState = null;

    // ========== 工具函数 ==========
    function formatNumber(v) {
        if (v === undefined || v === null || v === '') return '—';
        const n = parseInt(v, 10);
        return isNaN(n) ? String(v) : n.toLocaleString('en-US');
    }

    function fmtDerived(v) {
        if (v === undefined || v === null) return '—';
        return String(v);
    }

    function escapeHtml(s) {
        if (s === undefined || s === null) return '';
        return String(s).replace(/[&<>"']/g, (c) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;',
            '"': '&quot;', "'": '&#39;',
        }[c]));
    }

    function extractBvid(url) {
        const m = (url || '').match(/\/video\/(BV[\w]+)/);
        return m ? m[1] : null;
    }

    function pad2(n) { return String(n).padStart(2, '0'); }

    // 以北京时间计算"当前时间"
    function nowBeijing() {
        const now = new Date();
        const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
        return new Date(utcMs + PUBLISH_TZ_OFFSET * 3600000);
    }

    // 拉取 JSON（绕过浏览器缓存，确保部署后能拿到最新数据）
    async function fetchJSON(url) {
        const res = await fetch(`${url}?_t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`${url} HTTP ${res.status}`);
        return res.json();
    }

    // ========== 延时公布 ==========
    /**
     * 依据 Episode_time.json 计算当前已公布的期数。
     * 某期以 [起始日, 结束日]，结束日当天 PUBLISH_HOUR:00（北京时间）
     * 作为公布时刻；未到公布时刻的期数不会对外可见。
     */
    function computeVisibleTimeline(rawTimeline) {
        const nowLocal = nowBeijing();
        const visible = {};

        const entries = [];
        (rawTimeline || []).forEach((item) => {
            if (!item || typeof item !== 'object') return;
            Object.keys(item).forEach((k) => {
                const m = k.match(/Episode_(\d+)/);
                if (!m) return;
                entries.push({ ep: parseInt(m[1], 10), dates: item[k] });
            });
        });

        entries.forEach(({ ep, dates }) => {
            if (!Array.isArray(dates) || dates.length < 2) return;
            const end = String(dates[1]);
            const parts = end.split('-').map(Number);
            if (parts.length !== 3 || parts.some((n) => isNaN(n))) return;

            const publishAt = new Date(
                parts[0], parts[1] - 1, parts[2], PUBLISH_HOUR, 0, 0, 0
            );
            if (nowLocal.getTime() >= publishAt.getTime()) {
                visible[ep] = [String(dates[0]), end];
            }
        });

        return visible;
    }

    async function loadTimeline() {
        if (timelineCache) return timelineCache;

        let raw = null;
        try {
            raw = await fetchJSON(`${DATA_DIR}/Episode_time.json`);
        } catch (e) {
            console.warn('[时间线] 加载失败，退化为按数据文件推导：', e);
            raw = [];
        }

        timelineCache = computeVisibleTimeline(raw);
        const keys = Object.keys(timelineCache).map(Number).filter((n) => !isNaN(n));
        visibleMax = keys.length ? Math.max(...keys) : 0;
        return timelineCache;
    }

    function getPeriodDates(ep) {
        if (!timelineCache || !timelineCache[ep]) {
            return { start: '—', end: '—' };
        }
        const [start, end] = timelineCache[ep];
        return {
            start: String(start).replace(/-/g, '/'),
            end:   String(end).replace(/-/g, '/'),
        };
    }

    // ========== 数据加载 ==========
    async function loadEpisode(ep) {
        if (episodesCache[ep]) return episodesCache[ep];
        const data = await fetchJSON(`${DATA_DIR}/Episode_${ep}.json`);
        if (!Array.isArray(data) || data.length === 0) {
            throw new Error('数据格式异常或为空');
        }
        episodesCache[ep] = data;
        return data;
    }

    // 读取全部已公布期数（统计、索引、派生数据都需要）
    async function loadAllPublished() {
        const eps = [];
        for (let i = 1; i <= visibleMax; i++) {
            try {
                eps.push({ ep: i, items: await loadEpisode(i) });
            } catch (e) {
                // 缺期不阻塞整体
            }
        }
        return eps;
    }

    // ========== 派生数据（排名变化 / 在榜周数 / 最高排名） ==========
    /**
     * 原后端在写库时注入 rank_change，静态站改为前端现算：
     *   rank_change: 2 = 新入榜 / 0 = 持平 / 正数 = 上升 / 负数 = 下降
     * 同时补齐：上周排名、在榜周数、最高排名。
     */
    function buildDerived(allEps) {
        const byBvid = {};   // { bvid: { ep: rank } }
        const byName = {};   // 同名兜底（无 BV 号的记录）

        allEps.forEach(({ ep, items }) => {
            items.forEach((item) => {
                const rank = Number(item.Ranking);
                if (!rank) return;
                const bvid = extractBvid(item.url);
                if (bvid) {
                    (byBvid[bvid] = byBvid[bvid] || {})[ep] = rank;
                } else if (item.name) {
                    (byName[item.name] = byName[item.name] || {})[ep] = rank;
                }
            });
        });

        return function deriveFor(ep, items) {
            return items.map((item) => {
                const bvid = extractBvid(item.url);
                const ranks = (bvid && byBvid[bvid]) || byName[item.name] || null;
                if (!ranks) {
                    return { ...item, rank_change: null, _derived: null };
                }

                const rankNow = Number(item.Ranking);
                const lastRank = ranks[ep - 1] !== undefined ? ranks[ep - 1] : null;
                const values = Object.values(ranks);

                let rankChange = null;
                if (lastRank === null) {
                    rankChange = 2;                      // 新入榜
                } else if (rankNow === lastRank) {
                    rankChange = 0;                      // 持平
                } else {
                    rankChange = lastRank - rankNow;     // 正数上升 / 负数下降
                }

                return {
                    ...item,
                    rank_change: rankChange,
                    _derived: {
                        last_rank: lastRank,
                        weeks_on_chart: values.length,
                        highest_rank: Math.min(...values),
                    },
                };
            });
        };
    }

    // ========== 主题 ==========
    function getPreferredTheme() {
        const saved = localStorage.getItem(THEME_KEY);
        if (saved === 'light' || saved === 'dark') return saved;
        return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
    function applyTheme(t) {
        document.documentElement.setAttribute('data-theme', t);
        if (themeIcon) themeIcon.textContent = t === 'dark' ? '🌙' : '☀️';
        localStorage.setItem(THEME_KEY, t);
    }
    if (themeToggle) {
        themeToggle.addEventListener('click', () => {
            const cur = document.documentElement.getAttribute('data-theme');
            applyTheme(cur === 'dark' ? 'light' : 'dark');
        });
    }
    applyTheme(getPreferredTheme());

    // ========== 排名变化渲染 ==========
    /**
     * rank_change:
     *   2  → NEW（新入榜，紫）
     *   0  → 持平（黄 ─）
     *   >0 → 上升（绿 ▲）
     *   <0 → 下降（红 ▼）
     * 1/-1 只是方向标识，不显示具体进退位数。
     */
    function renderRankChange(value) {
        if (value === undefined || value === null) return '';
        if (value === 2) {
            return `<span class="rank-change new" title="新入榜">NEW</span>`;
        }
        if (value === 0) {
            return `<span class="rank-change same" title="排名持平">─ 持平</span>`;
        }
        if (value > 0) {
            return `<span class="rank-change up" title="排名上升">▲ 上升</span>`;
        }
        return `<span class="rank-change down" title="排名下降">▼ 下降</span>`;
    }

    // ========== 期数下拉 ==========
    function buildPeriodList() {
        if (!periodList) return;
        periodList.innerHTML = '';
        for (let i = 1; i <= visibleMax; i++) {
            const { start, end } = getPeriodDates(i);
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'period-item' + (i === currentEpisode ? ' active' : '');
            item.dataset.episode = i;
            item.setAttribute('role', 'option');
            item.innerHTML = `
                <span class="period-item-name">第 ${i} 期</span>
                <span class="period-item-date">${start} - ${end}</span>
            `;
            item.addEventListener('click', () => selectEpisode(i));
            periodList.appendChild(item);
        }
        updatePeriodTrigger();
    }

    function updatePeriodTrigger() {
        const { start, end } = getPeriodDates(currentEpisode);
        if (periodName) periodName.textContent = `第 ${currentEpisode} 期`;
        if (periodDates) periodDates.textContent = `${start} - ${end}`;
    }

    function openPeriodDropdown() {
        periodDropdown.hidden = false;
        periodTrigger.classList.add('open');
        periodTrigger.setAttribute('aria-expanded', 'true');
        const active = periodList.querySelector('.period-item.active');
        if (active) active.scrollIntoView({ block: 'nearest' });
    }

    function closePeriodDropdown() {
        if (!periodDropdown) return;
        periodDropdown.hidden = true;
        periodTrigger.classList.remove('open');
        periodTrigger.setAttribute('aria-expanded', 'false');
    }

    function selectEpisode(ep) {
        closePeriodDropdown();
        currentEpisode = ep;
        updatePeriodTrigger();
        periodList.querySelectorAll('.period-item').forEach((it) => {
            it.classList.toggle('active', Number(it.dataset.episode) === ep);
        });
        renderEpisode(ep);
    }

    if (periodTrigger) {
        periodTrigger.addEventListener('click', (e) => {
            e.stopPropagation();
            if (periodDropdown.hidden) openPeriodDropdown();
            else closePeriodDropdown();
        });
        document.addEventListener('click', (e) => {
            if (!periodSelector.contains(e.target)) closePeriodDropdown();
        });
    }

    // ========== 榜单行（左视频 / 右数据两行） ==========
    /**
     * 布局说明：
     *   [名次] [左：视频] [右：数据]
     * 右侧数据分两行：
     *   第一行 —— 曲名 / P 主 / 排名变化 / 总分
     *   第二行 —— 派生数据（上周排名、在榜周数、最高排名） + 互动指标
     * 名次自左栏竖排显示，自上而下即 1、2、3…，排名层次一目了然。
     */
    function buildCard(item, index) {
        const rank = Number(item.Ranking) || index + 1;
        const bvid = extractBvid(item.url);
        const rankChangeHtml = renderRankChange(item.rank_change);

        const row = document.createElement('div');
        row.className = 'rank-row' + (rank <= 3 ? ' top3' : '');

        // ----- 名次 -----
        const no = document.createElement('div');
        no.className = 'rank-no';
        no.textContent = rank;
        row.appendChild(no);

        // ----- 左：B 站嵌入式播放器（不托管任何视频文件） -----
        const video = document.createElement('div');
        video.className = 'rank-video';

        if (bvid) {
            const iframe = document.createElement('iframe');
            iframe.src = BILI_PLAYER(bvid);
            iframe.title = item.name || `Video ${bvid}`;
            iframe.setAttribute('scrolling', 'no');
            iframe.setAttribute('frameborder', '0');
            iframe.setAttribute('allowfullscreen', 'true');
            iframe.setAttribute('referrerpolicy', 'no-referrer-when-downgrade');
            iframe.setAttribute('loading', 'lazy');
            video.appendChild(iframe);
        } else {
            const ph = document.createElement('div');
            ph.className = 'cover-placeholder';
            ph.textContent = '无有效视频链接';
            video.appendChild(ph);
        }
        row.appendChild(video);

        // ----- 右：数据 -----
        const data = document.createElement('div');
        data.className = 'rank-data';

        const metricsHtml = METRIC_FIELDS.map((f) => {
            const val = item.data ? item.data[f.key] : undefined;
            if (val === undefined || val === null) return '';
            return `
                <div class="metric-row">
                    <span class="metric-label"><span class="m-icon">${f.icon}</span>${f.label}</span>
                    <span class="metric-value">${formatNumber(val)}</span>
                </div>
            `;
        }).join('');

        data.innerHTML = `
            <div class="rank-line-1">
                <div class="rank-main">
                    <div class="rank-title" title="${escapeHtml(item.name || '')}">
                        ${escapeHtml(item.name || '未知曲目')}
                    </div>
                    <div class="rank-writer">
                        <span class="sw-label">P</span>
                        <span>${escapeHtml(item.songwriter || '未知')}</span>
                    </div>
                    ${rankChangeHtml ? `<div class="rank-change-row">${rankChangeHtml}</div>` : ''}
                </div>
                <div class="rank-side">
                    <div class="score-label">总分</div>
                    <div class="score-value">${formatNumber(item.data && item.data.total_score)}</div>
                </div>
            </div>
            <div class="rank-line-2">
                <div class="derived-group">
                    <div class="derived-item">
                        <div class="derived-label">上周排名</div>
                        <div class="derived-value">${fmtDerived(item._derived && item._derived.last_rank)}</div>
                    </div>
                    <div class="derived-item">
                        <div class="derived-label">在榜周数</div>
                        <div class="derived-value">${fmtDerived(item._derived && item._derived.weeks_on_chart)}</div>
                    </div>
                    <div class="derived-item">
                        <div class="derived-label">最高排名</div>
                        <div class="derived-value">${fmtDerived(item._derived && item._derived.highest_rank)}</div>
                    </div>
                </div>
                <div class="metrics-group">${metricsHtml}</div>
            </div>
        `;

        row.appendChild(data);
        return row;
    }

    function renderGrid(items) {
        videoGrid.innerHTML = '';
        videoGrid.classList.add('rank-list');

        if (!items || items.length === 0) {
            videoGrid.innerHTML = `
                <div class="panel-empty">
                    <div class="empty-icon">📭</div>
                    <p>暂无周榜数据</p>
                </div>
            `;
            return;
        }

        const sorted = [...items].sort((a, b) => (Number(a.Ranking) || 0) - (Number(b.Ranking) || 0));
        sorted.forEach((item, i) => videoGrid.appendChild(buildCard(item, i)));
    }

    // ========== 渲染一期 ==========
    async function renderEpisode(ep) {
        videoGrid.hidden = true;
        videoGrid.innerHTML = '';
        loadingState.hidden = false;
        loadingText.textContent = `正在加载第 ${ep} 期数据…`;

        try {
            const items = await loadEpisode(ep);
            const all = await loadAllPublished();
            const derive = buildDerived(all);
            loadingState.hidden = true;
            videoGrid.hidden = false;
            renderGrid(derive(ep, items));
        } catch (e) {
            loadingState.hidden = true;
            videoGrid.hidden = false;
            videoGrid.innerHTML = `
                <div class="panel-empty">
                    <div class="empty-icon">⚠️</div>
                    <p>第 ${ep} 期数据加载失败。<br>请确认 <code>data/Episode_${ep}.json</code> 存在。</p>
                </div>
            `;
            console.error('[周榜] 加载失败:', e);
        }
    }

    // ========== 主页 ==========
    let homeLoaded = false;

    async function loadHomePage() {
        if (homeLoaded) return;
        homeLoaded = true;

        const allEps = await loadAllPublished();

        // 公告
        let basedata = null;
        try { basedata = await fetchJSON(`${DATA_DIR}/basedata.json`); } catch (e) { /* 忽略 */ }
        if (Array.isArray(basedata)) {
            const noteItem = basedata.find((o) => o && o.note);
            if (noteItem) {
                announceText.textContent = noteItem.note;
                announceBar.hidden = false;
            }
        }

        const stats = computeHomeStats(allEps);

        // 主视觉视频
        const latestEp = stats.latest_episode;
        const upUrl = getUpnewUrl(basedata, latestEp);
        if (upUrl) {
            const bvid = extractBvid(upUrl);
            if (bvid) {
                heroVideoFrame.innerHTML = `
                    <iframe src="${BILI_PLAYER(bvid)}"
                            frameborder="0" scrolling="no"
                            allowfullscreen="true"
                            referrerpolicy="no-referrer-when-downgrade"></iframe>
                `;
            } else {
                heroVideoFrame.innerHTML = '<div class="cover-placeholder">视频链接无效</div>';
            }
            const d = getPeriodDates(latestEp);
            heroEp.textContent = `第 ${latestEp} 期`;
            heroDates.textContent = `${d.start} - ${d.end}`;
        } else {
            heroVideoFrame.innerHTML = '<div class="cover-placeholder">暂无最新期视频</div>';
        }

        // 统计卡片
        statEpisodes.textContent = stats.episodes ?? '—';
        statSongs.textContent    = stats.songs    ?? '—';
        statWriters.textContent  = stats.writers  ?? '—';

        renderLatestTop5(stats.latest_top5 || [], latestEp);
        renderChampions(stats.champions || []);

        homeStatsCache = stats;
        setupHomeReveal();
    }

    /**
     * basedata.json 格式：
     *   [ { "note": "..." }, { "upnew_url": "https://www.bilibili.com/video/BV.../" } ]
     * 其中 upnew 表示"最新期视频"；若往期另有 upnew_Episode_N 键则以它为准。
     */
    function getUpnewUrl(basedata, episode) {
        if (!Array.isArray(basedata)) return null;
        const keyed = basedata.find((o) => o && o[`upnew_Episode_${episode}`]);
        if (keyed) return keyed[`upnew_Episode_${episode}`];
        const def = basedata.find((o) => o && o.upnew_url);
        return def ? def.upnew_url : null;
    }

    function computeHomeStats(allEps) {
        const writersSet = new Set();
        const songIndex = buildSongIndex(allEps);
        Object.values(songIndex).forEach((d) => {
            const sw = (d.songwriter || '').trim();
            if (sw) writersSet.add(sw);
        });

        let episodesCount = 0;
        const champions = [];
        allEps.forEach(({ ep, items }) => {
            if (!items || !items.length) return;
            episodesCount++;
            let champ = items.find((it) => Number(it.Ranking) === 1);
            if (!champ) {
                champ = [...items].sort((a, b) => (Number(a.Ranking) || 999) - (Number(b.Ranking) || 999))[0];
            }
            if (champ) {
                champions.push({
                    ep,
                    name: champ.name || '',
                    songwriter: champ.songwriter || '',
                    bvid: extractBvid(champ.url),
                });
            }
        });

        const latestEp = champions.length ? champions[champions.length - 1].ep : 0;
        const latestTop5 = [];
        if (latestEp > 0) {
            const items = (allEps.find((e) => e.ep === latestEp) || {}).items || [];
            [...items]
                .sort((a, b) => (Number(a.Ranking) || 999) - (Number(b.Ranking) || 999))
                .slice(0, 5)
                .forEach((item) => {
                    latestTop5.push({
                        rank: item.Ranking,
                        name: item.name || '',
                        songwriter: item.songwriter || '',
                        bvid: extractBvid(item.url),
                        total_score: (item.data || {}).total_score || '',
                    });
                });
        }

        return {
            episodes: episodesCount,
            songs: Object.keys(songIndex).length,
            writers: writersSet.size,
            latest_episode: latestEp,
            latest_top5: latestTop5,
            champions,
        };
    }

    function renderLatestTop5(items, latestEp) {
        if (!items.length) {
            latestTop5.innerHTML = '<div class="home-empty">暂无数据</div>';
            return;
        }
        latestTop5.innerHTML = items.map((item) => `
            <div class="latest-item">
                <span class="latest-rank">#${item.rank ?? '—'}</span>
                <div class="latest-info">
                    <div class="latest-name">${escapeHtml(item.name || '未知曲目')}</div>
                    <div class="latest-writer">P主 ${escapeHtml(item.songwriter || '未知')}</div>
                </div>
                <span class="latest-score">${formatNumber(item.total_score)}</span>
            </div>
        `).join('');

        latestTop5.querySelectorAll('.latest-item').forEach((el) => {
            el.addEventListener('click', () => {
                if (latestEp) goToEpisode(latestEp);
            });
        });
    }

    function renderChampions(items) {
        if (!items.length) {
            championsScroll.innerHTML = '<div class="home-empty">暂无数据</div>';
            return;
        }
        championsScroll.innerHTML = items.map((c) => {
            const d = getPeriodDates(c.ep);
            return `
                <div class="champion-card" data-ep="${c.ep}">
                    <div class="champion-ep">第 ${c.ep} 期</div>
                    <div class="champion-name">${escapeHtml(c.name || '未知曲目')}</div>
                    <div class="champion-writer">${escapeHtml(c.songwriter || '未知')}</div>
                    <div class="champion-dates">${d.start}</div>
                </div>
            `;
        }).join('');

        championsScroll.querySelectorAll('.champion-card').forEach((el) => {
            el.addEventListener('click', () => {
                const ep = Number(el.dataset.ep);
                if (ep) goToEpisode(ep);
            });
        });
    }

    let homeRevealObserver = null;
    function setupHomeReveal() {
        if (homeRevealObserver) homeRevealObserver.disconnect();
        if (!('IntersectionObserver' in window)) return;
        homeRevealObserver = new IntersectionObserver((entries) => {
            entries.forEach((e) => {
                if (e.isIntersecting) {
                    e.target.classList.add('slide-in');
                    homeRevealObserver.unobserve(e.target);
                }
            });
        }, { threshold: 0.12, rootMargin: '0px 0px -60px 0px' });
        document.querySelectorAll('.home-page .reveal').forEach((el) => {
            homeRevealObserver.observe(el);
        });
    }

    // ========== 视图切换 ==========
    function switchView(view) {
        const wasInDetail = searchDetail && !searchDetail.hidden;
        if (wasInDetail) {
            searchDetail.hidden = true;
            searchDetail.innerHTML = '';
            savedMainState = null;
        }
        if (view === currentView && !wasInDetail) return;
        currentView = view;

        $$('.switch-btn').forEach((b) =>
            b.classList.toggle('active', b.dataset.view === view));

        if (view === 'weekly') {
            homePage.hidden = true;
            periodSelector.hidden = false;

            if (!hasEnteredWeekly) {
                hasEnteredWeekly = true;
                const latestEp = homeStatsCache && homeStatsCache.latest_episode;
                if (latestEp && latestEp !== currentEpisode) {
                    currentEpisode = latestEp;
                    updatePeriodTrigger();
                    periodList.querySelectorAll('.period-item').forEach((it) => {
                        it.classList.toggle('active', Number(it.dataset.episode) === latestEp);
                    });
                }
            }
            renderEpisode(currentEpisode);
        } else {
            homePage.hidden = false;
            periodSelector.hidden = true;
            closePeriodDropdown();
            videoGrid.hidden = true;
            videoGrid.innerHTML = '';
            loadingState.hidden = true;
        }
    }

    switchGroup.addEventListener('click', (e) => {
        const btn = e.target.closest('.switch-btn');
        if (btn && btn.dataset.view) switchView(btn.dataset.view);
    });

    function goToEpisode(ep) {
        searchDetail.hidden = true;
        searchDetail.innerHTML = '';

        currentEpisode = ep;
        updatePeriodTrigger();
        periodList.querySelectorAll('.period-item').forEach((it) => {
            it.classList.toggle('active', Number(it.dataset.episode) === ep);
        });

        if (currentView !== 'weekly') {
            $$('.switch-btn').forEach((b) =>
                b.classList.toggle('active', b.dataset.view === 'weekly'));
            currentView = 'weekly';
            periodSelector.hidden = false;
            homePage.hidden = true;
        }
        renderEpisode(ep);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    // ========== 搜索（前端本地索引） ==========
    function buildSongIndex(allEps) {
        if (songIndexCache) return songIndexCache;
        const index = {};
        allEps.forEach(({ ep, items }) => {
            items.forEach((item) => {
                const bvid = extractBvid(item.url);
                if (!bvid) return;
                if (!index[bvid]) {
                    index[bvid] = {
                        bvid,
                        name: item.name || '',
                        songwriter: item.songwriter || '',
                        ranks: {},
                    };
                }
                const rank = Number(item.Ranking);
                if (rank) index[bvid].ranks[ep] = rank;
            });
        });
        Object.values(index).forEach((d) => {
            const values = Object.values(d.ranks);
            const eps = Object.keys(d.ranks).map(Number);
            d.highest_rank = values.length ? Math.min(...values) : null;
            d.weeks_on_chart = values.length;
            d.first_ep = eps.length ? Math.min(...eps) : null;
            d.last_ep = eps.length ? Math.max(...eps) : null;
        });
        songIndexCache = index;
        return index;
    }

    function searchSuggestions(q, allEps, limit = 5) {
        q = (q || '').trim();
        if (!q) return [];

        const index = buildSongIndex(allEps);
        const qLower = q.toLowerCase();
        const results = [];
        const seen = new Set();

        const m = q.match(/^第?\s*(\d+)\s*期$/);
        if (m) {
            const ep = parseInt(m[1], 10);
            if (ep >= 1 && ep <= visibleMax) {
                results.push({ type: 'episode', ep });
            }
        }

        const pushSong = (d) => {
            results.push({
                type: 'song',
                bvid: d.bvid,
                name: d.name,
                songwriter: d.songwriter,
                highest_rank: d.highest_rank,
                weeks_on_chart: d.weeks_on_chart,
                episodes: Object.keys(d.ranks)
                    .map(Number)
                    .sort((a, b) => a - b)
                    .map((ep) => ({ ep, rank: d.ranks[ep] })),
            });
            seen.add(d.bvid);
        };

        Object.values(index).forEach((d) => {
            if (results.length >= limit || seen.has(d.bvid)) return;
            if (d.name.toLowerCase().includes(qLower)) pushSong(d);
        });
        if (results.length < limit) {
            Object.values(index).forEach((d) => {
                if (results.length >= limit || seen.has(d.bvid)) return;
                if (d.songwriter.toLowerCase().includes(qLower)) pushSong(d);
            });
        }
        return results.slice(0, limit);
    }

    // ---- 搜索框交互 ----
    let searchActive = false;
    let suggestions = [];
    let hoveringSearchBox = false;
    let hoveringSuggestions = false;
    let debounceTimer = null;

    /**
     * 展开层右缘对齐搜索按钮，向左延伸；宽度需扣除左侧留白，
     * 避免覆盖站点 LOGO。
     */
    function computeSearchWidth() {
        if (!searchToggle) return 320;
        const rect = searchToggle.getBoundingClientRect();
        const leftLimit = 12;                        // 距视口左缘留白
        const logo = document.querySelector('.nav-logo');
        const logoRight = logo ? logo.getBoundingClientRect().right + 16 : leftLimit;
        const maxByLeft = rect.right - Math.max(leftLimit, logoRight);
        const maxByViewport = rect.right - leftLimit;
        const cap = Math.max(maxByLeft, 0) ? Math.min(maxByLeft, maxByViewport) : maxByViewport;
        return Math.max(180, Math.min(400, Math.floor(cap)));
    }

    function updateSearchWidth() {
        if (!searchExpand) return;
        searchExpand.style.setProperty('--search-w', computeSearchWidth() + 'px');
    }

    function updateSuggestionsVisibility() {
        if (!suggestionsPanel) return;
        const show = searchActive && suggestions.length > 0
            && (hoveringSearchBox || hoveringSuggestions || document.activeElement === searchInput);
        suggestionsPanel.hidden = !show;
    }

    function activateSearch() {
        if (searchActive) {
            searchInput.focus();
            return;
        }
        searchActive = true;
        updateSearchWidth();
        searchExpand.hidden = false;
        searchToggle.hidden = true;
        searchInput.value = '';
        setTimeout(() => searchInput.focus(), 30);
    }

    function deactivateSearch() {
        searchActive = false;
        hoveringSearchBox = false;
        hoveringSuggestions = false;
        hideSuggestions();
        if (searchExpand) searchExpand.hidden = true;
        if (searchToggle) searchToggle.hidden = false;
    }

    function hideSuggestions() {
        suggestions = [];
        suggestionsPanel.innerHTML = '';
        suggestionsPanel.hidden = true;
    }

    function renderSuggestions() {
        if (!suggestions.length) {
            hideSuggestions();
            return;
        }
        suggestionsPanel.innerHTML = suggestions.map((s, i) => {
            if (s.type === 'episode') {
                const d = getPeriodDates(s.ep);
                return `
                    <div class="suggestion-item" data-index="${i}">
                        <span class="suggestion-icon">📅</span>
                        <div class="suggestion-content">
                            <div class="suggestion-title">第 ${s.ep} 期</div>
                            <div class="suggestion-meta">${d.start} - ${d.end}</div>
                        </div>
                    </div>
                `;
            }
            return `
                <div class="suggestion-item" data-index="${i}">
                    <span class="suggestion-icon">🎵</span>
                    <div class="suggestion-content">
                        <div class="suggestion-title">${escapeHtml(s.name)}</div>
                        <div class="suggestion-meta">P主 ${escapeHtml(s.songwriter)} · 最高 #${s.highest_rank ?? '—'} · 在榜 ${s.weeks_on_chart ?? '—'} 周</div>
                    </div>
                </div>
            `;
        }).join('');

        suggestionsPanel.querySelectorAll('.suggestion-item').forEach((el) => {
            el.addEventListener('click', () => {
                const s = suggestions[Number(el.dataset.index)];
                if (s) handleSuggestionClick(s);
            });
        });
        updateSuggestionsVisibility();
    }

    async function fetchSuggestions(q) {
        try {
            const all = await loadAllPublished();
            suggestions = searchSuggestions(q, all, 5);
            renderSuggestions();
        } catch (e) {
            console.error('[搜索] 建议加载失败:', e);
            hideSuggestions();
        }
    }

    searchToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        activateSearch();
    });

    searchClear.addEventListener('click', () => {
        searchInput.value = '';
        hideSuggestions();
        searchInput.focus();
    });

    searchInput.addEventListener('input', () => {
        const q = searchInput.value.trim();
        if (!q) {
            hideSuggestions();
            return;
        }
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => fetchSuggestions(q), 180);
    });

    searchInput.addEventListener('focus', () => {
        hoveringSearchBox = true;
        updateSuggestionsVisibility();
    });

    searchInput.addEventListener('blur', () => {
        setTimeout(() => {
            if (document.activeElement !== searchInput && !hoveringSuggestions) {
                hoveringSearchBox = false;
                updateSuggestionsVisibility();
            }
        }, 180);
    });

    searchBox.addEventListener('mouseenter', () => { hoveringSearchBox = true; });
    searchBox.addEventListener('mouseleave', () => { hoveringSearchBox = false; });
    suggestionsPanel.addEventListener('mouseenter', () => {
        hoveringSuggestions = true;
        updateSuggestionsVisibility();
    });
    suggestionsPanel.addEventListener('mouseleave', () => {
        hoveringSuggestions = false;
        updateSuggestionsVisibility();
    });

    document.addEventListener('click', (e) => {
        if (!searchActive) return;
        if (searchBox.contains(e.target)) return;
        if (suggestionsPanel.contains(e.target)) return;
        if (searchToggle.contains(e.target)) return;
        deactivateSearch();
    });

    window.addEventListener('resize', () => {
        if (searchActive) updateSearchWidth();
    });

    function handleSuggestionClick(s) {
        hideSuggestions();
        deactivateSearch();
        if (s.type === 'episode') {
            goToEpisode(s.ep);
        } else if (s.type === 'song') {
            showSongDetail(s);
        }
    }

    function showSongDetail(s) {
        savedMainState = { view: currentView, episode: currentEpisode };

        homePage.hidden = true;
        videoGrid.hidden = true;
        loadingState.hidden = true;
        periodSelector.hidden = true;
        searchDetail.hidden = false;

        const episodesList = (s.episodes || []).map((e) => {
            const d = getPeriodDates(e.ep);
            return `
                <div class="detail-episode-row">
                    <span class="detail-ep-name">第 ${e.ep} 期</span>
                    <span class="detail-ep-rank">#${e.rank}</span>
                    <span class="detail-ep-date">${d.start} - ${d.end}</span>
                </div>
            `;
        }).join('');

        const iframeSrc = s.bvid ? BILI_PLAYER(s.bvid) : '';

        searchDetail.innerHTML = `
            <div class="detail-header">
                <button class="detail-back" id="detailBack" type="button">← 返回</button>
            </div>
            <div class="detail-card">
                <div class="detail-cover">
                    ${iframeSrc
                        ? `<iframe src="${iframeSrc}" frameborder="0" scrolling="no"
                                   allowfullscreen="true"
                                   referrerpolicy="no-referrer-when-downgrade"></iframe>`
                        : '<div class="cover-placeholder">无视频</div>'}
                </div>
                <div class="detail-info">
                    <h2 class="detail-title">${escapeHtml(s.name)}</h2>
                    <div class="detail-writer">
                        <span class="sw-label">P</span>
                        <span>${escapeHtml(s.songwriter)}</span>
                    </div>
                    <div class="detail-stats">
                        <div class="detail-stat">
                            <div class="detail-stat-label">最高排名</div>
                            <div class="detail-stat-value">#${s.highest_rank ?? '—'}</div>
                        </div>
                        <div class="detail-stat">
                            <div class="detail-stat-label">在榜周数</div>
                            <div class="detail-stat-value">${s.weeks_on_chart ?? '—'}</div>
                        </div>
                    </div>
                    <h3 class="detail-section-title">上榜记录</h3>
                    <div class="detail-episodes">
                        ${episodesList || '<div class="detail-empty">暂无上榜记录</div>'}
                    </div>
                </div>
            </div>
        `;

        document.getElementById('detailBack').addEventListener('click', backFromDetail);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function backFromDetail() {
        searchDetail.hidden = true;
        searchDetail.innerHTML = '';
        if (!savedMainState) {
            switchView('all');
            return;
        }
        const { view, episode } = savedMainState;
        savedMainState = null;

        if (view === 'weekly') {
            currentView = 'weekly';
            $$('.switch-btn').forEach((b) =>
                b.classList.toggle('active', b.dataset.view === 'weekly'));
            homePage.hidden = true;
            periodSelector.hidden = false;
            goToEpisode(episode);
        } else {
            currentView = 'all';
            $$('.switch-btn').forEach((b) =>
                b.classList.toggle('active', b.dataset.view === 'all'));
            homePage.hidden = false;
            periodSelector.hidden = true;
            videoGrid.hidden = true;
            loadingState.hidden = true;
        }
    }

    // ========== 弹窗 ==========
    const teamModal = $('#teamModal');
    const feedbackModal = $('#feedbackModal');
    const docModal = $('#docModal');
    const docTitle = $('#docTitle');
    const docBody = $('#docBody');

    /*
     * 弹窗打开时锁定背景滚动。
     * 注意两点：
     *  1) 只改纵向滚动（overflow-y），横向的 overflow-x:hidden 始终保留，
     *     避免用 overflow 简写把样式表里的设置一并覆盖；
     *  2) 纵向滚动条消失会让整页内容向右跳一段，按滚动条宽度补 padding-right。
     */
    let openModalCount = 0;

    function lockScroll() {
        if (openModalCount++ > 0) return;
        const sbw = window.innerWidth - document.documentElement.clientWidth;
        document.body.style.overflowY = 'hidden';
        if (sbw > 0) document.body.style.paddingRight = sbw + 'px';
    }

    function unlockScroll() {
        if (openModalCount > 0) openModalCount--;
        if (openModalCount > 0) return;
        document.body.style.removeProperty('overflow-y');
        document.body.style.removeProperty('padding-right');
    }

    function openModal(m) {
        if (!m) return;
        m.hidden = false;
        lockScroll();
    }
    function closeModal(m) {
        if (!m) return;
        m.hidden = true;
        unlockScroll();
    }

    document.querySelectorAll('.modal').forEach((m) => {
        m.querySelectorAll('[data-close="1"]').forEach((el) => {
            el.addEventListener('click', () => closeModal(m));
        });
        const closeBtn = m.querySelector('.modal-close');
        if (closeBtn) closeBtn.addEventListener('click', () => closeModal(m));
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            document.querySelectorAll('.modal:not([hidden])').forEach((m) => closeModal(m));
        }
    });

    // ---- 简易 Markdown 渲染（移植自原后端 markdown_to_html） ----
    function markdownToHtml(md) {
        const lines = md.split('\n');
        const out = [];
        let inUl = false;
        let inOl = false;

        const closeLists = () => {
            if (inUl) { out.push('</ul>'); inUl = false; }
            if (inOl) { out.push('</ol>'); inOl = false; }
        };

        // 先处理行内代码与链接（用占位符保护内容），再做粗体，
        // 否则紧邻 CJK 文字的 **粗体** 中的下划线类字符易被干扰，且
        // 代码/链接里的 * 不应被当成粗体标记。
        const inline = (text) => {
            const slots = [];
            const stash = (html) => {
                slots.push(html);
                return `\u0000${slots.length - 1}\u0000`;
            };

            let t = escapeHtml(text);

            // 行内代码 `code`
            t = t.replace(/`([^`]+?)`/g, (m, code) => stash(`<code>${code}</code>`));
            // 链接 [text](url)
            t = t.replace(/\[([^\]]+)\]\(([^)]+)\)/g,
                (m, label, href) => stash(`<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`));
            // 粗体
            t = t.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

            // 还原占位符
            return t.replace(/\u0000(\d+)\u0000/g, (m, i) => slots[Number(i)]);
        };

        lines.forEach((raw) => {
            const line = raw.replace(/\s+$/, '');

            if (!line.trim()) { closeLists(); return; }

            if (/^-{3,}$/.test(line.trim())) {
                closeLists();
                out.push('<hr>');
                return;
            }

            let m = line.match(/^(#{1,6})\s+(.*)$/);
            if (m) {
                closeLists();
                const level = m[1].length;
                out.push(`<h${level}>${inline(m[2])}</h${level}>`);
                return;
            }

            if (line.startsWith('>')) {
                closeLists();
                out.push(`<blockquote>${inline(line.slice(1).trim())}</blockquote>`);
                return;
            }

            m = line.match(/^\s*[-*+]\s+(.*)$/);
            if (m) {
                if (!inUl) { closeLists(); out.push('<ul>'); inUl = true; }
                out.push(`<li>${inline(m[1])}</li>`);
                return;
            }

            m = line.match(/^\s*\d+\.\s+(.*)$/);
            if (m) {
                if (!inOl) { closeLists(); out.push('<ol>'); inOl = true; }
                out.push(`<li>${inline(m[1])}</li>`);
                return;
            }

            closeLists();
            out.push(`<p>${inline(line)}</p>`);
        });

        closeLists();
        return out.join('\n');
    }

    async function openDoc(file, title) {
        docTitle.textContent = title;
        docBody.innerHTML = `
            <div class="modal-loading">
                <div class="loading-spinner"></div>
                <p>正在加载${title}…</p>
            </div>
        `;
        openModal(docModal);
        try {
            const res = await fetch(`${file}?_t=${Date.now()}`, { cache: 'no-store' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const md = await res.text();
            docBody.innerHTML = markdownToHtml(md);
        } catch (e) {
            docBody.innerHTML = `<p>${title}加载失败，请稍后重试。</p>`;
            console.error('[文档] 加载失败:', e);
        }
    }

    const linkTeam = $('#linkTeam');
    const linkAgreement = $('#linkAgreement');
    const linkPrivacy = $('#linkPrivacy');
    const linkFeedback = $('#linkFeedback');

    if (linkTeam) {
        linkTeam.addEventListener('click', (e) => {
            e.preventDefault();
            openModal(teamModal);
        });
    }
    if (linkAgreement) {
        linkAgreement.addEventListener('click', (e) => {
            e.preventDefault();
            openDoc('User_Agreement.md', '用户协议');
        });
    }
    if (linkPrivacy) {
        linkPrivacy.addEventListener('click', (e) => {
            e.preventDefault();
            openDoc('Privacy_Policy.md', '隐私政策');
        });
    }
    if (linkFeedback) {
        linkFeedback.addEventListener('click', (e) => {
            e.preventDefault();
            openModal(feedbackModal);
        });
    }

    const feedbackCopy = $('#feedbackCopy');
    if (feedbackCopy) {
        feedbackCopy.addEventListener('click', async () => {
            const email = $('#feedbackEmail').textContent.trim();
            try {
                await navigator.clipboard.writeText(email);
                feedbackCopy.textContent = '已复制';
            } catch (err) {
                // 剪贴板不可用时退化为选中文本
                const range = document.createRange();
                range.selectNodeContents($('#feedbackEmail'));
                const sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(range);
                feedbackCopy.textContent = '请手动复制';
            }
            setTimeout(() => { feedbackCopy.textContent = '复制'; }, 1600);
        });
    }

    // ========== 启动 ==========
    async function init() {
        await loadTimeline();

        if (visibleMax < 1) {
            homePage.hidden = false;
            announceBar.hidden = true;
            announceText.textContent = '';
            loadingState.hidden = true;
            heroVideoFrame.innerHTML = '<div class="cover-placeholder">暂无已公布的数据</div>';
            statEpisodes.textContent = '0';
            statSongs.textContent = '0';
            statWriters.textContent = '0';
            latestTop5.innerHTML = '<div class="home-empty">暂无数据</div>';
            championsScroll.innerHTML = '<div class="home-empty">暂无数据</div>';
            return;
        }

        currentEpisode = visibleMax;
        buildPeriodList();
        await loadHomePage();

        // 预热歌曲索引，保证首次搜索即时响应
        try {
            const all = await loadAllPublished();
            buildSongIndex(all);
        } catch (e) { /* 忽略 */ }
    }

    init();
    // ========== AI 验证码集成 ==========
    // 在原有 init() 执行后，初始化验证码并自动弹出

    (function initCaptcha() {
        const overlay = document.getElementById('captcha-overlay');
        const captchaButton = document.getElementById('captcha-button');

        // 兜底：如果关键元素不存在，或 SDK 未加载，直接隐藏遮罩放行
        if (!overlay || !captchaButton) return;
        if (typeof window.initAliyunCaptcha !== 'function') {
            console.warn('[验证码] SDK 未加载，跳过初始化');
            overlay.style.display = 'none';
            return;
        }

        window.initAliyunCaptcha({
            SceneId: "1tvgp9it",           // 你的场景 ID
            mode: "popup",                 // 弹出式
            element: "#captcha-element",   // 验证码渲染容器
            button: "#captcha-button",     // 隐藏的触发按钮
            getInstance: function (instance) {
                // 通过官方推荐的回调获取验证码实例
                window.__captchaInstance = instance;
            },
            captchaVerifyCallback: function (captchaVerifyParam) {
                console.log("[验证码] 验证参数:", captchaVerifyParam);
                // 验证通过，隐藏遮罩层
                const overlay = document.getElementById('captcha-overlay');
                if (overlay) overlay.style.display = 'none';
                return { captchaResult: true };
            },
            onBizResultCallback: function (bizResult) {
                // 业务结果回调（无需处理）
            }
        });

        // 关键修正：不再调用 captcha.show()，而是触发隐藏按钮的点击事件
        // 延迟 500ms 等待 SDK 完成内部绑定，避免因 DOM 未就绪导致点击无效
        setTimeout(function () {
            if (typeof captchaButton.click === 'function') {
                captchaButton.click();
            }
        }, 500);

        // 可选：如果长时间未弹出，提供兜底隐藏（避免永久卡死）
        setTimeout(function () {
            const overlay = document.getElementById('captcha-overlay');
            // 如果验证码实例未创建，或者弹窗未出现，保守放行
            // 实际可根据控制台日志判断，此处仅作极端情况兜底
        }, 5000);
    })();
})();
